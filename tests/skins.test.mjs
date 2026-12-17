/**
 * Every skin has to be usable, not just pretty.
 *
 * A skin is one block of custom properties in assets/css/skins.css plus one
 * entry in the SKINS array. Two things go wrong silently when a skin is added
 * carelessly: a token is missing (the chrome falls back to another skin's
 * colour), or the muted caption colour is too dim to read (invisible at
 * 10.5px on the status bar). Both are checked here for every skin, so adding
 * one — as the Nikkomander set did — cannot ship an unreadable palette.
 *
 * Run: node tests/skins.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(resolve(ROOT, 'assets/css/skins.css'), 'utf8');
const app = readFileSync(resolve(ROOT, 'assets/js/app.js'), 'utf8');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ── colour maths (WCAG relative luminance) ───────────────────────── */
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** CIE L*a*b*, for perceptual distance between two colours. */
function lab(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s > 0.04045 ? ((s + 0.055) / 1.055) ** 2.4 : s / 12.92;
  });
  const X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
function deltaE(a, b) {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/* ── parse the stylesheet ─────────────────────────────────────────── */
const blocks = new Map();
for (const m of css.matchAll(/\[data-skin="([a-z0-9-]+)"\]\s*\{([^}]*)\}/g)) {
  const [, id, body] = m;
  const vars = {};
  // Later declarations win, as in CSS.
  for (const d of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) vars[d[1]] = d[2].trim();
  if (!blocks.has(id)) blocks.set(id, {});
  Object.assign(blocks.get(id), vars);
}

/* The Nikkoid pair is written as `:root, [data-skin="nikkoid"]`; :root alone
   also carries the default palette. */
const rootBlock = /:root,\s*\[data-skin="nikkoid"\]\s*\{([^}]*)\}/.exec(css);
check('the default skin block is present', Boolean(rootBlock));
const rootVars = {};
if (rootBlock) for (const d of rootBlock[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) rootVars[d[1]] = d[2].trim();
if (!blocks.has('nikkoid')) blocks.set('nikkoid', {});
for (const [k, v] of Object.entries(rootVars)) if (!(k in blocks.get('nikkoid'))) blocks.get('nikkoid')[k] = v;

/* ── the SKINS array ──────────────────────────────────────────────── */
const skinArray = /const SKINS = \[([\s\S]*?)\n\];/.exec(app);
check('the SKINS array is found', Boolean(skinArray));
const declared = skinArray
  ? [...skinArray[1].matchAll(/\{\s*id:\s*'([a-z0-9-]+)'\s*,\s*name:\s*'([^']+)'\s*,\s*theme:\s*'(dark|light)'\s*,\s*swatch:\s*\['(#[0-9a-fA-F]{6})'\s*,\s*'(#[0-9a-fA-F]{6})'\]/g)].map((m) => ({
      id: m[1],
      name: m[2],
      theme: m[3],
      swatch: [m[4], m[5]],
    }))
  : [];
check('every SKINS entry parses', declared.length > 0 && declared.length === (skinArray[1].match(/\bid:/g) || []).length, `${declared.length} entries`);

/* ── every declared skin has a complete, readable block ───────────── */
const REQUIRED = [
  '--bg', '--bg-deep', '--elev', '--elev-2', '--line', '--line-soft',
  '--text', '--text-dim', '--muted', '--accent', '--accent-soft', '--accent-fg',
  '--accent-fill', '--link', '--faint', '--scrim', '--glow', '--glow-soft',
  '--up', '--down', '--warn', '--header', '--app-bg', '--sunken', '--wall',
  '--face', '--theme',
];

const missing = [];
const dim = [];
const wrongTheme = [];
for (const skin of declared) {
  const vars = blocks.get(skin.id);
  if (!vars) {
    missing.push(`${skin.id}: no CSS block`);
    continue;
  }
  const gone = REQUIRED.filter((k) => !(k in vars));
  if (gone.length) missing.push(`${skin.id}: ${gone.join(' ')}`);
  if ((vars['--theme'] || '').trim() !== skin.theme) wrongTheme.push(`${skin.id} (${vars['--theme']} vs ${skin.theme})`);

  const bg = vars['--bg'];
  const deep = vars['--bg-deep'];
  if (!/^#[0-9a-fA-F]{6}$/.test(bg) || !/^#[0-9a-fA-F]{6}$/.test(deep) || !/^#[0-9a-fA-F]{6}$/.test(vars['--muted'])) continue;
  const mBg = contrast(vars['--muted'], bg);
  const mDeep = contrast(vars['--muted'], deep);
  // 4.5:1 is the README's promise for the 10.5px captions.
  if (mBg < 4.5 || mDeep < 4.5) dim.push(`${skin.id} ${mBg.toFixed(2)}/${mDeep.toFixed(2)}`);
}
check('every skin declares every token', missing.length === 0, missing.join(' | '));
check('every skin’s muted text clears 4.5:1 on page and deepest surface', dim.length === 0, dim.join(' | '));
check('every skin’s --theme matches its SKINS entry', wrongTheme.length === 0, wrongTheme.join(' | '));

/* The pressed-button face: --accent-fg is the ink on --accent-fill. White on
   the bright accent is only 2.9:1, which is why the fill exists at all; a skin
   that picks a pretty accent but forgets the fill ships unreadable buttons. */
const buttonDim = [];
/* Candles: up and down are hues, not light and dark, so a contrast ratio says
   nothing useful (Nikkoid's own pair is 1.56). Perceptual distance does. */
const candleClose = [];
for (const skin of declared) {
  const v = blocks.get(skin.id);
  if (!v) continue;
  const fg = v['--accent-fg'];
  const fill = v['--accent-fill'];
  if (/^#[0-9a-fA-F]{6}$/.test(fg) && /^#[0-9a-fA-F]{6}$/.test(fill)) {
    const ratio = contrast(fg, fill);
    if (ratio < 4.5) buttonDim.push(`${skin.id} ${ratio.toFixed(2)}`);
  }
  const up = v['--up'];
  const down = v['--down'];
  if (/^#[0-9a-fA-F]{6}$/.test(up) && /^#[0-9a-fA-F]{6}$/.test(down)) {
    const d = deltaE(up, down);
    if (d < 45) candleClose.push(`${skin.id} ΔE ${d.toFixed(0)}`);
  }
}
check('every skin’s button ink clears 4.5:1 on its pressed face', buttonDim.length === 0, buttonDim.join(' | '));
check('every skin’s up and down candles are visually distinct', candleClose.length === 0, candleClose.join(' | '));

/* ── and the reverse: no orphan CSS block ─────────────────────────── */
const ids = new Set(declared.map((s) => s.id));
const orphans = [...blocks.keys()].filter((id) => !ids.has(id));
check('no CSS block is missing from the picker', orphans.length === 0, orphans.join(' '));

/* ── the curated Nikkomander set ──────────────────────────────────── */
const NM = ['tcblack', 'terminal', 'highvis', 'harbor', 'classic', 'solarized', 'aquamarine', 'mars', 'tropical', 'purplerain', 'iceland', 'moon', '8bit'];
const absent = NM.filter((id) => !ids.has(id));
check('all thirteen Nikkomander skins are offered', absent.length === 0, absent.join(' '));

/* Retro skins take the monospace stack, at a specificity that beats :root.
   Read each rule as a whole: a loose cross-selector regex would "find" the
   font anywhere later in the file and pass even if no skin set it. */
const retroIds = [];
for (const rule of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
  const [, selectors, body] = rule;
  if (!/--font-ui\s*:/.test(body)) continue;
  for (const s of selectors.matchAll(/html\[data-skin="([a-z0-9-]+)"\]/g)) retroIds.push(s[1]);
}
check(
  'the retro skins switch to a monospace font',
  ['terminal', 'classic', '8bit'].every((id) => retroIds.includes(id)),
  retroIds.join(','),
);
check('and only the retro ones do', retroIds.length === 3, `${retroIds.length} skins`);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'skin palettes verified'}`);
process.exit(failures ? 1 : 0);
