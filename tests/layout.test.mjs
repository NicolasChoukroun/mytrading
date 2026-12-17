/**
 * Unit tests for the panel-layout maths.
 * Run: node tests/layout.test.mjs
 */
import {
  DEFAULT_LAYOUT,
  MIN_PANE_PX,
  PANE_IDS,
  clampRail,
  neighbourPane,
  normalizeLayout,
  paneAreaPx,
  parseSplit,
  resizePair,
  rowTemplate,
  toggleFold,
} from '../assets/js/layout.js';

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ── defaults & sanitation ─────────────────────────────────────── */

const base = normalizeLayout(null);
check('four panes in order', PANE_IDS.join(',') === 'price,macd,regime,div');
check('default weights survive normalisation', base.rows.price === 1.5 && base.rows.div === 0.95);
check('nothing folded by default', !base.folded.macd && !base.folded.regime && !base.folded.div);
check('rail defaults to the CSS width', base.rail === DEFAULT_LAYOUT.rail);

const junk = normalizeLayout({ rows: { price: 'x', macd: -4, regime: 3, div: null }, rail: 'wide', folded: { macd: 'yes', regime: true } });
check('junk weights fall back to defaults', junk.rows.price === DEFAULT_LAYOUT.rows.price && junk.rows.macd === DEFAULT_LAYOUT.rows.macd, JSON.stringify(junk.rows));
check('a valid saved weight is kept', junk.rows.regime === 3);
check('junk rail falls back', junk.rail === DEFAULT_LAYOUT.rail);
check('only boolean folds are honoured', junk.folded.macd === false && junk.folded.regime === true);

/* A layout saved while the source-viewer pane (a retired fifth row) existed
   must still load: its extra pane keys are simply ignored. */
const legacy = normalizeLayout({ rows: { price: 1.5, macd: 1, regime: 1, div: 0.95, scripts: 1.35 }, folded: { macd: false, scripts: true } });
check('a layout saved with the retired pane still loads', legacy.rows.price === 1.5 && legacy.folded.macd === false && legacy.rows.scripts === undefined);

/* A layout saved while panel 3 was the momentum box range keys it as `mom`;
   the Regime radar inherits its weight and fold state. */
const legacyMom = normalizeLayout({ rows: { price: 1.5, macd: 1, mom: 1.4, div: 0.95 }, folded: { mom: true } });
check('a layout saved with the old momentum panel migrates to regime', legacyMom.rows.regime === 1.4 && legacyMom.folded.regime === true, JSON.stringify(legacyMom));

/* ── grid template ─────────────────────────────────────────────── */

const tpl = rowTemplate(base);
const rows = tpl.match(/minmax\(0, [^)]+\)|var\(--[a-z-]+\)/g) || [];
check('template has four panes and three splitter tracks', rows.length === 7, tpl);
check('panes are fr-weighted', rows[0] === 'minmax(0, 1.5fr)', rows[0]);
check('splitters are the CSS variable', rows[1] === 'var(--split-h)');

const folded = rowTemplate({ ...base, folded: { ...base.folded, macd: true } });
check('a folded pane gets the header height row', folded.includes('var(--pane-head-h)'), folded);
check('folding leaves three weights', (folded.match(/fr\)/g) || []).length === 3);

const priceFold = toggleFold(base, 'price');
check('the price pane cannot be folded', priceFold === base);
const toggled = toggleFold(base, 'regime');
check('toggle folds an indicator pane', toggled.folded.regime === true);
check('toggle does not mutate the input', base.folded.regime === false);
const disabledPane = toggleFold(base, 'scripts');
check('the retired pane is not foldable', disabledPane === base);

/* ── drag arithmetic ───────────────────────────────────────────── */

const available = paneAreaPx(800, base);
check('pane area excludes the three splitter tracks', available === 800 - 3 * 7, String(available));
check('pane area never goes negative', paneAreaPx(5, base) === 0);

const weights = { price: 1.5, macd: 1 };
const sum = weights.price + weights.macd;

const down = resizePair(weights, 'price', 'macd', 60, 400, MIN_PANE_PX);
check('dragging down grows the upper pane', down.price > weights.price && down.macd < weights.macd, JSON.stringify(down));
check('a resize preserves the pair total', Math.abs(down.price + down.macd - sum) < 1e-9);

const up = resizePair(weights, 'price', 'macd', -60, 400, MIN_PANE_PX);
check('dragging up shrinks the upper pane', up.price < weights.price);

const pxPerFr = 400 / sum;
const slammedUp = resizePair(weights, 'price', 'macd', -100000, 400, MIN_PANE_PX);
check('dragging up stops the upper pane at its minimum height', Math.abs(slammedUp.price * pxPerFr - MIN_PANE_PX) < 0.001, `${(slammedUp.price * pxPerFr).toFixed(2)}px`);
check('clamping still preserves the total', Math.abs(slammedUp.price + slammedUp.macd - sum) < 1e-9);

const slammedDown = resizePair(weights, 'price', 'macd', 100000, 400, MIN_PANE_PX);
check('dragging down stops the lower pane at its minimum height', Math.abs(slammedDown.macd * pxPerFr - MIN_PANE_PX) < 0.001, `${(slammedDown.macd * pxPerFr).toFixed(2)}px`);

check('bad input returns null', resizePair(weights, 'price', 'macd', 10, 0) === null);
check('missing weight returns null', resizePair({ price: 1 }, 'price', 'macd', 10, 100) === null);

const tiny = resizePair({ price: 1, macd: 1 }, 'price', 'macd', 0, 40, MIN_PANE_PX);
check('two panes shorter than the minimum split what there is', tiny && tiny.price > 0 && tiny.macd > 0);

/* ── neighbours, rail, split hints ─────────────────────────────── */

const f = { ...base, folded: { macd: false, regime: true, div: false } };
check('a folded neighbour is skipped upwards', neighbourPane(f, PANE_IDS.indexOf('regime'), -1) === 'macd');
check('a folded neighbour is skipped downwards', neighbourPane(f, PANE_IDS.indexOf('regime'), 1) === 'div');
check('no pane past the end', neighbourPane(f, PANE_IDS.length - 1, 1) === null);

check('rail clamps low', clampRail(10, 1440) === 190);
check('rail clamps to 45% of a narrow window', clampRail(900, 1000) === 450);
check('rail keeps a sane value on a wide screen', clampRail(320, 1920) === 320);

check('split hint parses a pane boundary', JSON.stringify(parseSplit('price|macd')) === '{"above":"price","below":"macd","rail":false}');
check('split hint parses the rail', parseSplit('rail').rail === true);
check('an unknown split hint is ignored', parseSplit('foo|bar') === null);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'layout tests passed'}`);
process.exit(failures ? 1 : 0);
