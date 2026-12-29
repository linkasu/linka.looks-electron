import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanupE2EContext,
  createE2EContext,
  devServerUrl,
  firstTestWindow,
  launchTestElectron,
  standardConfig,
  writeLinkaSet,
  type E2EContext
} from "./helpers";

async function withMotionApp(run: (page: Page, context: E2EContext) => Promise<void>) {
  const context = createE2EContext();
  let app: ElectronApplication | undefined;
  try {
    writeLinkaSet(
      context.homeDir,
      "motion.linka",
      standardConfig([{ id: "motion-one", title: "Тест движения", cardType: 0 }])
    );
    app = await launchTestElectron(context);
    await run(await firstTestWindow(app), context);
  } finally {
    try {
      await app?.close();
    } finally {
      cleanupE2EContext(context);
    }
  }
}

async function prepareMotion(page: Page, animation = true) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${devServerUrl}/#/settings`);
  await page.locator("summary").filter({ hasText: "Звук щелчка и анимация" }).click();
  const setting = page.getByRole("checkbox", { name: "Анимация изображений", exact: true });
  await setting.setChecked(animation);
  await expect(setting).toBeChecked({ checked: animation });
  await page.evaluate(() => document.fonts.ready);
}

async function freezeMotionClock(page: Page) {
  const time = Date.now();
  await page.clock.install({ time });
  await page.clock.pauseAt(time + 60000);
  // Keep public event timestamps newer than Vue's already-mounted handlers.
  await page.clock.runFor(16);
}

async function captureAssistantTransition(page: Page, sampleTimes = [0, 60, 120]) {
  return page.evaluateHandle(async (sampleTimes) => {
    const departing = document.querySelector(".app-main .root");
    const startedAt = Date.now();
    return new Promise<{
      present: boolean;
      startedAt: number;
      capturedAt: number;
      nativeStartTime: number | null;
      root: Element | null;
      animation: CSSTransition | null;
      duration: number | string | null;
      properties: string[];
      samples: Array<{
        opacity: number;
        bounds: { x: number; y: number; width: number; height: number };
      }>;
      departingConnected: boolean;
      departingFaded: boolean;
      overlapping: boolean;
    }>((resolve) => {
      let frame = 0;
      let departedWithFade = false;
      let overlapping = false;
      let finished = false;
      const finish = (animation: CSSTransition | null, root: Element | null) => {
        if (finished) return;
        finished = true;
        cancelAnimationFrame(frame);
        clearTimeout(guard);
        observer.disconnect();
        document.removeEventListener("transitionrun", inspect, true);
        const samples = [];
        const nativeStartTime = animation?.startTime;
        if (animation && root) {
          animation.pause();
          for (const time of sampleTimes) {
            animation.currentTime = time;
            const { x, y, width, height } = root.getBoundingClientRect();
            samples.push({
              opacity: Number(getComputedStyle(root).opacity),
              bounds: { x, y, width, height }
            });
          }
          animation.currentTime = 60;
        }
        resolve({
          present: animation !== null,
          startedAt,
          capturedAt: Date.now(),
          nativeStartTime: nativeStartTime == null ? null : Number(nativeStartTime),
          animation,
          root,
          duration: animation?.effect?.getTiming().duration ?? null,
          properties:
            root
              ?.getAnimations()
              .map((effect) =>
                effect instanceof CSSTransition ? effect.transitionProperty : "animation"
              ) ?? [],
          samples,
          departingConnected: departing?.isConnected ?? false,
          departingFaded: departedWithFade,
          overlapping
        });
      };
      function inspect() {
        if (departing?.isConnected && Number(getComputedStyle(departing).opacity) !== 1) {
          departedWithFade = true;
        }
        const root = document.querySelector(".app-main .settings-view");
        if (root && departing?.isConnected) {
          const style = getComputedStyle(departing);
          if (style.display !== "none" && !["absolute", "fixed"].includes(style.position)) {
            overlapping = true;
          }
        }
        const animation = root
          ?.getAnimations()
          .find(
            (candidate): candidate is CSSTransition =>
              candidate instanceof CSSTransition && candidate.transitionProperty === "opacity"
          );
        if (animation && root) finish(animation, root);
      }
      const observer = new MutationObserver(inspect);
      const guard = window.setTimeout(
        () => finish(null, document.querySelector(".app-main .settings-view")),
        2000
      );
      observer.observe(document.querySelector(".app-main")!, { childList: true, subtree: true });
      document.addEventListener("transitionrun", inspect, true);
      const tick = () => {
        inspect();
        if (!finished) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      location.hash = "#/settings";
    });
  }, sampleTimes);
}

async function stationaryRoute(
  page: Page,
  hash: string,
  rootSelector: string,
  targetSelector: string
) {
  const { diagnostic, ...evidence } = await page.evaluate(
    async ({ hash, rootSelector, targetSelector }) =>
      new Promise<{
        mounted: boolean;
        stable: boolean;
        animated: string[];
        frames: number;
        diagnostic: unknown;
      }>((resolve) => {
        let frame = 0;
        let frames = 0;
        let root: Element | null = null;
        let targets: Element[] = [];
        let initial: string | undefined;
        let stable = true;
        const animated = new Set<string>();
        type Bounds = { x: number; y: number; width: number; height: number };
        const snapshot = (
          incoming: Element,
          incomingTargets: Element[],
          phase: string,
          bounds: Bounds[] | null
        ) => {
          const performanceTime = performance.now();
          const dateTime = Date.now();
          const main = document.querySelector(".app-main");
          const box = main?.getBoundingClientRect();
          const style = main && getComputedStyle(main);
          return {
            performanceTime,
            dateTime,
            phase,
            frame: frames,
            rootSame: root === incoming,
            rootConnected: root?.isConnected,
            incomingConnected: incoming.isConnected,
            targetCount: targets.length,
            incomingTargetCount: incomingTargets.length,
            targets: targets.slice(0, 32).map((target, index) => ({
              same: target === incomingTargets[index],
              connected: target.isConnected,
              incomingConnected: incomingTargets[index]?.isConnected ?? false
            })),
            bounds: bounds?.slice(0, 33) ?? null,
            boundsCount: bounds?.length ?? null,
            viewport: {
              innerWidth,
              innerHeight,
              clientWidth: document.documentElement.clientWidth,
              clientHeight: document.documentElement.clientHeight,
              windowScrollX: scrollX,
              windowScrollY: scrollY,
              documentScrollTop: document.documentElement.scrollTop,
              documentScrollLeft: document.documentElement.scrollLeft
            },
            main:
              main && box && style
                ? {
                    bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
                    scrollTop: main.scrollTop,
                    scrollLeft: main.scrollLeft,
                    clientWidth: main.clientWidth,
                    clientHeight: main.clientHeight,
                    scrollWidth: main.scrollWidth,
                    scrollHeight: main.scrollHeight,
                    padding: [
                      style.paddingTop,
                      style.paddingRight,
                      style.paddingBottom,
                      style.paddingLeft
                    ],
                    overflowX: style.overflowX,
                    overflowY: style.overflowY,
                    display: style.display,
                    position: style.position
                  }
                : null
          };
        };
        let initialSnapshot: ReturnType<typeof snapshot> | null = null;
        let firstMismatch: {
          check: "identity" | "bounds";
          snapshot: ReturnType<typeof snapshot>;
        } | null = null;
        const inspect = (observation?: Event | MutationRecord[]) => {
          const phase = Array.isArray(observation) ? "mutation" : (observation?.type ?? "RAF");
          const incoming = document.querySelector(rootSelector);
          const incomingTargets = [...document.querySelectorAll(targetSelector)];
          if (!incoming || !incomingTargets.length) return;
          if (!root) {
            root = incoming;
            targets = incomingTargets;
          }
          const stableBeforeIdentity = stable;
          stable &&=
            root === incoming &&
            targets.length === incomingTargets.length &&
            targets.every(
              (target, index) => target === incomingTargets[index] && target.isConnected
            );
          if (stableBeforeIdentity && !stable) {
            firstMismatch = {
              check: "identity",
              snapshot: snapshot(incoming, incomingTargets, phase, null)
            };
          }
          const elements = [...new Set([incoming, ...incomingTargets])];
          for (const element of [...elements]) {
            let parent = element.parentElement;
            while (parent?.closest(".app-main")) {
              if (!elements.includes(parent)) elements.push(parent);
              parent = parent.parentElement;
            }
          }
          for (const element of elements) {
            for (const animation of element.getAnimations()) {
              if (Number(animation.effect?.getTiming().duration) > 0) {
                animated.add(
                  animation instanceof CSSTransition
                    ? animation.transitionProperty
                    : animation instanceof CSSAnimation
                      ? animation.animationName
                      : "web-animation"
                );
              }
            }
            if (Number(getComputedStyle(element).opacity) !== 1) animated.add("opacity");
          }
          const rectangles = [incoming, ...targets].map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, y, width, height };
          });
          const bounds = JSON.stringify(rectangles);
          if (firstMismatch?.snapshot.bounds === null) {
            firstMismatch.snapshot.bounds = rectangles.slice(0, 33);
            firstMismatch.snapshot.boundsCount = rectangles.length;
          }
          if (initial === undefined) {
            initialSnapshot = snapshot(incoming, incomingTargets, phase, rectangles);
          }
          initial ??= bounds;
          const stableBeforeBounds = stable;
          stable &&= bounds === initial;
          if (stableBeforeBounds && !stable) {
            firstMismatch = {
              check: "bounds",
              snapshot: snapshot(incoming, incomingTargets, phase, rectangles)
            };
          }
        };
        const finish = () => {
          cancelAnimationFrame(frame);
          clearTimeout(guard);
          observer.disconnect();
          document.removeEventListener("transitionrun", inspect, true);
          document.removeEventListener("animationstart", inspect, true);
          resolve({
            mounted: root !== null,
            stable,
            animated: [...animated],
            frames,
            diagnostic: stable
              ? null
              : {
                  hash,
                  rootSelector,
                  targetSelector,
                  initial: initialSnapshot,
                  firstMismatch
                }
          });
        };
        const observer = new MutationObserver(inspect);
        const guard = window.setTimeout(finish, 2000);
        observer.observe(document.querySelector(".app-main")!, { childList: true, subtree: true });
        document.addEventListener("transitionrun", inspect, true);
        document.addEventListener("animationstart", inspect, true);
        const tick = () => {
          inspect();
          if (root) frames++;
          if (frames === 12) finish();
          else frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        location.hash = hash;
      }),
    { hash, rootSelector, targetSelector }
  );
  if (!evidence.stable) console.log("[MOTION86-GEOMETRY-6AC]", JSON.stringify(diagnostic));
  return evidence;
}

test("assistant routes fade in with an opacity-only 120ms transition", async () => {
  await withMotionApp(async (page) => {
    await prepareMotion(page);
    await page.evaluate(() => {
      location.hash = "#/§";
    });
    await expect(page.getByRole("button", { name: "motion", exact: true })).toBeVisible();
    const captured = await captureAssistantTransition(page);
    try {
      const evidence = await captured.evaluate((capture) => ({
        present: capture.present,
        duration: capture.duration,
        properties: capture.properties,
        samples: capture.samples,
        departingConnected: capture.departingConnected,
        departingFaded: capture.departingFaded,
        overlapping: capture.overlapping
      }));
      expect(evidence.present, "incoming assistant root has no real opacity CSSTransition").toBe(
        true
      );
      expect(evidence.duration).toBe(120);
      expect(evidence.properties).toEqual(["opacity"]);
      expect(evidence.departingConnected, "departing gaze must not remain in flow").toBe(false);
      expect(evidence.departingFaded).toBe(false);
      expect(evidence.overlapping, "incoming assistant must not overlap an in-flow gaze view").toBe(
        false
      );
      expect(evidence.samples).toHaveLength(3);
      expect(evidence.samples[0].opacity).toBe(0);
      expect(evidence.samples[1].opacity).toBeGreaterThan(evidence.samples[0].opacity);
      expect(evidence.samples[1].opacity).toBeLessThan(evidence.samples[2].opacity);
      expect(evidence.samples[2].opacity).toBe(1);
      for (const sample of evidence.samples) {
        expect(sample.bounds).toEqual(evidence.samples[0].bounds);
      }
      await page.evaluate(() => {
        location.hash = "#/§";
      });
      await expect(page.getByRole("button", { name: "motion", exact: true })).toBeVisible();
      await freezeMotionClock(page);
      // Fresh effect: endpoint sampling above must not supply a queued natural transitionend.
      const capturing = captureAssistantTransition(page, [0, 60]);
      await page.waitForURL("**/#/settings");
      await page.clock.runFor(64);
      const paused = await page
        .locator(".settings-view")
        .evaluate((root) =>
          root
            .getAnimations()
            .some(
              (animation) =>
                animation instanceof CSSTransition &&
                animation.transitionProperty === "opacity" &&
                animation.playState === "paused"
            )
        );
      // Only the missing-effect path advances to the existing observation guard.
      if (!paused) await page.clock.runFor(2000);
      const dynamic = await capturing;
      try {
        const beforeSwitch = await dynamic.evaluate((capture) => ({
          present: capture.present,
          startedAt: capture.startedAt,
          capturedAt: capture.capturedAt,
          nativeStartTime: capture.nativeStartTime,
          now: Date.now(),
          connected: capture.root?.isConnected,
          current:
            !!capture.animation && !!capture.root?.getAnimations().includes(capture.animation),
          state: capture.animation?.playState
        }));
        expect(beforeSwitch.present).toBe(true);
        expect(beforeSwitch.connected).toBe(true);
        expect(beforeSwitch.current).toBe(true);
        expect(beforeSwitch.state).toBe("paused");
        expect(beforeSwitch.capturedAt).toBeGreaterThanOrEqual(beforeSwitch.startedAt);
        // Route request precedes effect creation, so even the earliest cleanup is still pending.
        expect(beforeSwitch.now - beforeSwitch.startedAt).toBeLessThan(120);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.clock.runFor(16);
        await expect
          .poll(() =>
            dynamic.evaluate((capture) => ({
              state: capture.animation?.playState,
              opacity: capture.root && getComputedStyle(capture.root).opacity
            }))
          )
          .toEqual({ state: "idle", opacity: "1" });
        expect((await page.evaluate(() => Date.now())) - beforeSwitch.startedAt).toBeLessThan(120);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.clock.runFor(16);
        expect(
          await dynamic.evaluate((capture) => ({
            state: capture.animation?.playState,
            animations: capture.root?.getAnimations().length,
            opacity: capture.root && getComputedStyle(capture.root).opacity
          }))
        ).toEqual({ state: "idle", animations: 0, opacity: "1" });
        expect((await page.evaluate(() => Date.now())) - beforeSwitch.startedAt).toBeLessThan(120);
      } finally {
        await dynamic.evaluate((capture) => capture.animation?.cancel());
        await dynamic.dispose();
        await page.clock.runFor(120);
      }
    } finally {
      await captured.evaluate((capture) => capture.animation?.cancel());
      await captured.dispose();
    }
  });
});

test("gaze navigation never animates target geometry", async () => {
  await withMotionApp(async (page) => {
    await prepareMotion(page);
    for (const [hash, root, target] of [
      ["#/§", ".app-main .root", ".folder-item .eyebtn"],
      ["#/set/§motion.linka", ".app-main .root", ".grid > .cards > .eyebtn"]
    ]) {
      const evidence = await stationaryRoute(page, hash, root, target);
      expect(evidence).toEqual({ mounted: true, stable: true, animated: [], frames: 12 });
      await page.evaluate(() => {
        location.hash = "#/settings";
      });
      await expect(page.locator(".settings-view")).toBeVisible();
    }
  });
});

for (const preference of ["OS reduced motion", "user animation off"] as const) {
  test(`${preference} disables decoration but preserves dwell and keyboard focus`, async () => {
    await withMotionApp(async (page) => {
      await prepareMotion(page, preference !== "user animation off");
      if (preference === "OS reduced motion") {
        await page.emulateMedia({ reducedMotion: "reduce" });
      }
      await page.evaluate(() => {
        location.hash = "#/§";
      });
      await expect(page.getByRole("button", { name: "motion", exact: true })).toBeVisible();
      expect(await stationaryRoute(page, "#/settings", ".settings-view", ".settings-view")).toEqual(
        { mounted: true, stable: true, animated: [], frames: 12 }
      );
      const trial = page.getByTestId("settings-trial-button");
      await trial.scrollIntoViewIfNeeded();
      await page.keyboard.press("Tab");
      await trial.focus();
      await expect(trial).toBeFocused();
      const focus = await trial.evaluate((element) => ({
        visible: element.matches(":focus-visible"),
        outline: parseFloat(getComputedStyle(element).outlineWidth)
      }));
      expect(focus.visible).toBe(true);
      expect(focus.outline).toBeGreaterThanOrEqual(2);
      const dwell = await trial.evaluate(async (element) => {
        element.dispatchEvent(new CustomEvent("eye-enter", { detail: { eye: true } }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const progress = element.querySelector(".progress-bar");
        const indicator = progress?.querySelector(".dwell-fill, .dwell-circle");
        const animation = indicator?.getAnimations().find((item) => item instanceof CSSAnimation);
        if (!progress || !animation?.effect) return { present: false };
        animation.pause();
        const duration = Number(animation.effect.getTiming().duration);
        const samples = [0.25, 0.75].map((fraction) => {
          animation.currentTime = duration * fraction;
          return animation.effect!.getComputedTiming().progress;
        });
        return {
          present: true,
          duration,
          samples,
          opacity: getComputedStyle(progress).opacity,
          decorations: progress.getAnimations().length
        };
      });
      expect(dwell.present).toBe(true);
      expect(dwell.duration).toBeGreaterThan(0);
      expect(dwell.samples).toEqual([0.25, 0.75]);
      expect(dwell.opacity).toBe("1");
      expect(dwell.decorations).toBe(0);
      await expect(trial.locator(".progress-bar")).toBeVisible();
      const feedback = await trial.evaluate(async (element) => {
        element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        return element.querySelectorAll(".activation-feedback").length;
      });
      expect(feedback).toBe(0);
      await expect(trial.locator(".progress-bar")).toHaveCount(0);
      await expect(page.getByTestId("settings-trial-status")).toHaveText("Сработало: 1");
      await expect(trial).toBeFocused();
      expect(await trial.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    });
  });
}

test("changing reduced motion cancels current feedback without replay", async () => {
  await withMotionApp(async (page) => {
    await prepareMotion(page);
    const trial = page.getByTestId("settings-trial-button");
    await trial.scrollIntoViewIfNeeded();
    await freezeMotionClock(page);
    const captured = await trial.evaluateHandle(async (element) => {
      const startedAt = Date.now();
      element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
      await Promise.resolve();
      const overlay = element.querySelector(".activation-feedback");
      const animation = overlay?.getAnimations().find((item) => item instanceof CSSAnimation);
      animation?.pause();
      return { overlay, animation, startedAt };
    });
    try {
      expect(await captured.evaluate((capture) => !!capture.animation)).toBe(true);
      await page.clock.runFor(16);
      const beforeSwitch = await captured.evaluate((capture) => ({
        startedAt: capture.startedAt,
        now: Date.now(),
        connected: capture.overlay?.isConnected,
        current:
          !!capture.animation && !!capture.overlay?.getAnimations().includes(capture.animation),
        state: capture.animation?.playState,
        duration: capture.animation?.effect?.getTiming().duration
      }));
      expect(beforeSwitch.connected).toBe(true);
      expect(beforeSwitch.current).toBe(true);
      expect(beforeSwitch.state).toBe("paused");
      expect(beforeSwitch.duration).toBe(240);
      expect(beforeSwitch.now - beforeSwitch.startedAt).toBeLessThan(240);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.runFor(16);
      await expect(trial.locator(".activation-feedback")).toHaveCount(0);
      await expect
        .poll(() =>
          captured.evaluate((capture) => ({
            connected: capture.overlay?.isConnected,
            state: capture.animation?.playState
          }))
        )
        .toEqual({ connected: false, state: "idle" });
      expect((await page.evaluate(() => Date.now())) - beforeSwitch.startedAt).toBeLessThan(240);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.clock.runFor(16);
      await expect(trial.locator(".activation-feedback")).toHaveCount(0);
      expect(await captured.evaluate((capture) => capture.animation?.playState)).toBe("idle");
      expect((await page.evaluate(() => Date.now())) - beforeSwitch.startedAt).toBeLessThan(240);
      await expect(page.getByTestId("settings-trial-status")).toHaveText("Сработало: 1");
    } finally {
      await captured.evaluate((capture) => capture.animation?.cancel());
      await captured.dispose();
      await page.clock.runFor(240);
    }
  });
});

test("cancelling editor exit preserves route, editor identity and unsaved content", async () => {
  await withMotionApp(async (page, context) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      location.hash = "#/edit/§motion.linka";
    });
    await page.locator(".editor .cards .eyebtn").first().click();
    const title = page.getByLabel("Название карточки", { exact: true });
    await expect(title).toHaveValue("Тест движения");
    const editor = await page.locator(".editor").elementHandle();
    expect(editor).not.toBeNull();
    const url = page.url();
    const libraryPath = join(context.homeDir, "motion.linka");
    const saved = readFileSync(libraryPath);
    try {
      await title.fill("Не сохранять — motion");
      await page.getByRole("button", { name: "Выйти из редактора", exact: true }).click();
      await page.getByRole("button", { name: "Продолжить редактирование", exact: true }).click();
      expect(page.url()).toBe(url);
      expect(
        await editor!.evaluate(
          (element) => element.isConnected && element === document.querySelector(".editor")
        )
      ).toBe(true);
      await expect(title).toHaveValue("Не сохранять — motion");
      expect(readFileSync(libraryPath)).toEqual(saved);
    } finally {
      await editor?.dispose();
    }
  });
});
