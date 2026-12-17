/**
 * Panel layout maths for the resizable workspace.
 *
 * The panes are sized in *weights*, not pixels: the grid template
 * is `minmax(0, Wfr)` per pane, so a drag that trades space between two panes
 * keeps its proportion when the window is resized, and the terminal never ends
 * up with a pane shorter than a few pixels after a resize.
 *
 * Everything in this module is pure — no DOM, no globals — so the drag rules
 * can be tested without a browser. app.js owns the elements and the pointer
 * gestures; this file owns the arithmetic.
 */

/**
 * Panes, top to bottom. Also the order of the rows in the grid.
 *
 * A saved layout from an older build may still carry keys for panes that no
 * longer exist (a former source-viewer row, or "mom" before the Regime radar
 * replaced it); `normalizeLayout` simply ignores what is not in PANE_IDS.
 *
 * Panel 3 keyed as "mom" (the momentum box range) until the Regime radar
 * replaced it; `LEGACY_PANE_KEYS` lets a saved layout keep its weight and
 * fold state for the new pane.
 */
export const PANE_IDS = ['price', 'macd', 'regime', 'div'];

/** Panes that can be folded down to their header. The price pane cannot. */
export const FOLDABLE = ['macd', 'regime', 'div'];

export const DEFAULT_LAYOUT = {
  rows: { price: 1.5, macd: 1, regime: 1, div: 0.95 },
  rail: 302,
  folded: { macd: false, regime: false, div: false },
};

/** Former pane ids whose saved layout keys now belong to another pane. */
const LEGACY_PANE_KEYS = { regime: ['mom'] };

/** Thickness of a splitter track, in CSS pixels. Mirrors --split-h/--split-w. */
export const SPLIT_PX = 7;

/** A pane may not be dragged smaller than this (its header plus a sliver). */
export const MIN_PANE_PX = 54;

export const MIN_RAIL_PX = 190;
export const MAX_RAIL_PX = 720;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Coerce whatever was in localStorage into a usable layout. A saved blob from
 * an older build (or a hand-edited one) must never produce a broken grid, so
 * every field is validated and falls back to the default.
 */
export function normalizeLayout(saved) {
  const out = {
    rows: { ...DEFAULT_LAYOUT.rows },
    rail: DEFAULT_LAYOUT.rail,
    folded: { ...DEFAULT_LAYOUT.folded },
  };
  if (!saved || typeof saved !== 'object') return out;

  if (saved.rows && typeof saved.rows === 'object') {
    for (const id of PANE_IDS) {
      const keys = [id, ...(LEGACY_PANE_KEYS[id] || [])];
      const raw = keys.find((k) => saved.rows[k] !== undefined);
      const v = Number(raw ? saved.rows[raw] : NaN);
      if (Number.isFinite(v) && v >= 0.05 && v <= 40) out.rows[id] = v;
    }
  }
  const rail = Number(saved.rail);
  if (Number.isFinite(rail)) out.rail = clamp(rail, MIN_RAIL_PX, MAX_RAIL_PX);

  if (saved.folded && typeof saved.folded === 'object') {
    for (const id of FOLDABLE) {
      const keys = [id, ...(LEGACY_PANE_KEYS[id] || [])];
      const raw = keys.find((k) => saved.folded[k] !== undefined);
      out.folded[id] = raw ? saved.folded[raw] === true : false;
    }
  }
  return out;
}

const fmt = (n) => String(Math.round(n * 10000) / 10000);

/**
 * The CSS `grid-template-rows` for the charts column: pane, splitter, pane,
 * splitter… A folded pane gets a fixed header-height row instead of a weight.
 */
export function rowTemplate(layout) {
  const rows = [];
  PANE_IDS.forEach((id, i) => {
    if (i > 0) rows.push('var(--split-h)');
    rows.push(layout.folded[id] ? 'var(--pane-head-h)' : `minmax(0, ${fmt(layout.rows[id])}fr)`);
  });
  return rows.join(' ');
}

/** Height available to the panes themselves, once the splitter tracks are out. */
export function paneAreaPx(containerPx, layout) {
  const tracks = SPLIT_PX * (PANE_IDS.length - 1);
  return Math.max(0, containerPx - tracks);
}

/**
 * Trade height between two panes.
 *
 * `deltaPx` is how far the splitter moved (positive = down); the pane above
 * the splitter grows by that much in pixels. The pair's combined weight is
 * preserved, so dragging one boundary never changes the total, and the pane
 * below the splitter can never be squeezed under `minPx`.
 *
 * Returns `{ [a]: weight, [b]: weight }`, or null when there is nothing to do.
 */
export function resizePair(weights, a, b, deltaPx, availablePx, minPx = MIN_PANE_PX) {
  const wa = Number(weights[a]);
  const wb = Number(weights[b]);
  if (!Number.isFinite(wa) || !Number.isFinite(wb) || wa <= 0 || wb <= 0) return null;
  if (!(availablePx > 0) || !Number.isFinite(deltaPx)) return null;

  const sum = wa + wb;
  // Two panes at the minimum may not both fit; then halve what there is.
  const limitPx = Math.min(minPx, availablePx / 2);
  const frPerPx = sum / availablePx;
  const minFr = limitPx * frPerPx;
  const grown = clamp(wa + deltaPx * frPerPx, minFr, sum - minFr);
  return { [a]: grown, [b]: sum - grown };
}

/**
 * The pane nearest `from` in direction `dir` (−1 = up, +1 = down) that is
 * actually showing. A splitter next to a folded pane therefore resizes the
 * next open pane instead of doing nothing.
 */
export function neighbourPane(layout, from, dir) {
  for (let i = from + dir; i >= 0 && i < PANE_IDS.length; i += dir) {
    const id = PANE_IDS[i];
    if (!layout.folded[id]) return id;
  }
  return null;
}

/** Fold or unfold a pane. The price pane is never foldable. */
export function toggleFold(layout, id) {
  if (!FOLDABLE.includes(id)) return layout;
  return { ...layout, folded: { ...layout.folded, [id]: !layout.folded[id] } };
}

/** Keep the watchlist rail wide enough to read but never wider than the view. */
export function clampRail(px, viewportW) {
  const max = Math.min(MAX_RAIL_PX, Math.max(MIN_RAIL_PX, viewportW * 0.45));
  return Math.round(clamp(Number(px) || DEFAULT_LAYOUT.rail, MIN_RAIL_PX, max));
}

/**
 * A splitter's split hint ("price|macd") to the two panes it sits between,
 * or the rail's own handle.
 */
export function parseSplit(value) {
  if (value === 'rail') return { rail: true };
  const [above, below] = String(value).split('|');
  if (!PANE_IDS.includes(above) || !PANE_IDS.includes(below)) return null;
  return { above, below, rail: false };
}
