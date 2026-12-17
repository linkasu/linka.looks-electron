// Target task of the test page (ТЗ ФТ-13): 30 targets of 5 sizes, highlighted one by one in an
// order that depends only on the task number (?task=N), so sessions and selection patterns are
// compared on the same layout. Plain script (the page is opened from a file, where modules are
// blocked); the pure part is exported for the lab's tests.
(function (root) {
  "use strict";

  const SIZES = [16, 24, 32, 48, 64];
  const PER_SIZE = 6;
  const COLUMNS = 6;
  const ROWS = 5;

  /** Linear congruential generator (Numerical Recipes): the same seed, the same sequence. */
  function generator(seed) {
    let state = seed >>> 0 || 1;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  function shuffle(items, random) {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  /**
   * Layout of task `task`: a 6 × 5 grid of cells, one target per cell; `x`/`y` are the target
   * centre in % of the area (shifted inside its cell), `order` is the highlight sequence.
   */
  function layout(task) {
    const random = generator(task * 2654435761);
    const sizes = shuffle(
      SIZES.flatMap((size) => Array(PER_SIZE).fill(size)),
      random
    );
    const targets = sizes.map((size, cell) => {
      const column = cell % COLUMNS;
      const row = Math.floor(cell / COLUMNS);
      // Up to a quarter of the cell away from its centre: not a perfect grid.
      const dx = (random() - 0.5) * 0.5;
      const dy = (random() - 0.5) * 0.5;
      return {
        id: cell,
        size,
        x: ((column + 0.5 + dx) / COLUMNS) * 100,
        y: ((row + 0.5 + dy) / ROWS) * 100
      };
    });
    const order = shuffle(
      targets.map((target) => target.id),
      random
    );
    return { task, targets, order };
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  /** Results by size of the highlighted target: hits, misses, median time (ms). */
  function summary(results) {
    return SIZES.map((size) => {
      const own = results.filter((result) => result.size === size);
      return {
        size,
        hits: own.filter((result) => result.hit).length,
        misses: own.filter((result) => !result.hit).length,
        medianMs: median(own.map((result) => result.ms))
      };
    });
  }

  /** Task number from the page address: ?task=N, a whole number from 1; otherwise 1. */
  function taskNumber(search) {
    const value = Number(new URLSearchParams(search).get("task"));
    return Number.isInteger(value) && value >= 1 && value <= 1000000 ? value : 1;
  }

  const api = { SIZES, PER_SIZE, layout, summary, taskNumber, generator };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.LabTargetTask = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
