// Bayesian "magnet" (ТЗ ФТ-04, ML-02): which visible target the person is looking at.
//
//   P(target | gaze) ∝ P(gaze | target) · P(target)
//
// P(gaze | target) is a Gaussian around the element with the person's own tracker error σ.
// P(target) is a prior by element kind, boosted by habits from the usage model. The boost is
// clamped and candidates far from the gaze are excluded, so habits can break a near tie but
// can never pull the selection to a button the person is not looking at. An optional
// "background" hypothesis (looking at nothing clickable) competes with every candidate.

import { distanceToRect, rectCenter, type Point, type Rect, type TargetKind } from "./target";

export type MagnetCandidate = {
  rect: Rect;
  kind: TargetKind;
  /** Probability from `UsageModel.predict`, aligned with the candidate list. */
  usage?: number;
};

export type MagnetOptions = {
  /** Tracker error of this person on this tracker, in pixels (ML-06, ML-08). */
  sigmaPx: number;
  /** Candidates further than this many σ from the gaze are not considered. */
  cutoffSigma: number;
  /** 0 ignores habits, 1 applies them fully (still clamped). */
  usageWeight: number;
  /** Upper bound for how many times a habit may raise or lower a prior. */
  maxUsageBoost: number;
  /**
   * Score of "the person looks at nothing clickable". A candidate must beat it on gaze and kind
   * alone (habits cannot lift it over), otherwise a lone button 50 px away would get 100 %
   * confidence just because nothing else was found. 0 turns the hypothesis off.
   */
  background: number;
};

export const DEFAULT_MAGNET_OPTIONS: MagnetOptions = {
  sigmaPx: 40,
  cutoffSigma: 3,
  usageWeight: 0.5,
  maxUsageBoost: 3,
  background: 0
};

export const KIND_PRIOR: Record<TargetKind, number> = {
  button: 1,
  link: 1,
  menuItem: 1,
  tab: 0.9,
  checkBox: 0.9,
  comboBox: 0.9,
  edit: 0.8,
  listItem: 0.7,
  treeItem: 0.7,
  other: 0.4
};

export type MagnetRanking = {
  /** Candidate indices with posterior probability, best first. */
  ranked: { index: number; posterior: number }[];
  best: number | null;
  /** Posterior of the best candidate. */
  confidence: number;
  /** Difference between the best and the second-best posterior. */
  margin: number;
};

export function rankTargets(
  gaze: Point,
  candidates: readonly MagnetCandidate[],
  options: Partial<MagnetOptions> = {}
): MagnetRanking {
  const { sigmaPx, cutoffSigma, usageWeight, maxUsageBoost, background } = {
    ...DEFAULT_MAGNET_OPTIONS,
    ...options
  };
  const sigma2 = sigmaPx * sigmaPx;
  const scored: { index: number; score: number }[] = [];
  candidates.forEach((candidate, index) => {
    const edge = distanceToRect(gaze, candidate.rect);
    if (edge > cutoffSigma * sigmaPx) return;
    const center = rectCenter(candidate.rect);
    const centerDistance = Math.hypot(gaze.x - center.x, gaze.y - center.y);
    const halfDiagonal2 = (candidate.rect.width ** 2 + candidate.rect.height ** 2) / 4;
    // Edge term: how far the gaze is from the element. Centre term: among overlapping
    // elements (a button inside a list row), the smaller one centred on the gaze wins.
    const likelihood =
      Math.exp(-(edge * edge) / (2 * sigma2)) *
      Math.exp(-(centerDistance * centerDistance) / (2 * (sigma2 + halfDiagonal2)));
    const evidence = likelihood * KIND_PRIOR[candidate.kind];
    if (evidence <= 0 || evidence < background) return;
    scored.push({ index, score: evidence * usageBoost(candidate, candidates) });
  });

  function usageBoost(candidate: MagnetCandidate, all: readonly MagnetCandidate[]): number {
    if (candidate.usage === undefined || usageWeight <= 0) return 1;
    // Relative to a uniform guess: a target as likely as average keeps its prior.
    const relative = Math.max(candidate.usage, 1e-9) * all.length;
    const boost = Math.pow(relative, usageWeight);
    return Math.min(maxUsageBoost, Math.max(1 / maxUsageBoost, boost));
  }

  const total = scored.reduce((sum, item) => sum + item.score, background);
  const ranked = scored
    .map((item) => ({ index: item.index, posterior: total > 0 ? item.score / total : 0 }))
    .sort((a, b) => b.posterior - a.posterior);
  const confidence = ranked[0]?.posterior ?? 0;
  return {
    ranked,
    best: ranked[0]?.index ?? null,
    confidence,
    margin: confidence - (ranked[1]?.posterior ?? 0)
  };
}
