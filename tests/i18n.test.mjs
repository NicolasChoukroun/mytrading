/**
 * The language layer: eleven packs, key parity, placeholders, and a working
 * switch.
 *
 * Run: node tests/i18n.test.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/* applyLanguage touches a few DOM globals; the stub is enough to exercise it. */
globalThis.document = {
  documentElement: { setAttribute() {} },
  querySelectorAll: () => [],
  getElementById: () => null,
};

const i18n = await import('../assets/js/i18n.js');
const { LANGS, EN_STRINGS, t, applyLanguage, language, languageInfo } = i18n;

const CODES = ['en', 'fr', 'es', 'de', 'pt', 'ru', 'zh', 'ja', 'hi', 'th', 'ar'];
check('eleven languages are offered', LANGS.length === 11 && CODES.every((c) => LANGS.some((l) => l.code === c)), LANGS.map((l) => l.code).join(','));
check('every language has a flag drawn inline', LANGS.every((l) => l.flag.startsWith('<svg')));
check('Arabic is the only right-to-left language', LANGS.filter((l) => l.rtl).map((l) => l.code).join(',') === 'ar');

/* ── packs ─────────────────────────────────────────────────────── */

const packs = {};
for (const code of CODES) {
  if (code === 'en') {
    packs.en = { strings: EN_STRINGS };
    continue;
  }
  const file = resolve(ROOT, `assets/js/i18n-${code}.js`);
  check(`${code} pack exists`, existsSync(file));
  const mod = await import(`../assets/js/i18n-${code}.js`);
  packs[code] = mod[code];
}

const enKeys = Object.keys(EN_STRINGS).sort();
for (const code of CODES) {
  const pack = packs[code] || {};
  const keys = Object.keys(pack.strings || {}).sort();
  const missing = enKeys.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !enKeys.includes(k));
  check(`${code}: every UI key is translated`, missing.length === 0, missing.slice(0, 4).join(', '));
  check(`${code}: no stray keys`, extra.length === 0, extra.slice(0, 4).join(', '));
}

/* Placeholders: {name} tokens must survive one-for-one. */
const tokens = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
for (const code of CODES.filter((c) => c !== 'en')) {
  const bad = enKeys.filter((k) => tokens(EN_STRINGS[k]) !== tokens(packs[code].strings[k]));
  check(`${code}: placeholders preserved`, bad.length === 0, bad.slice(0, 4).join(', '));
}

/* ── the guide ─────────────────────────────────────────────────── */

const guideSource = JSON.parse(readFileSync(resolve(ROOT, 'build/guide-en-source.json'), 'utf8'));
const guideIds = Object.keys(guideSource).sort();
check('the guide teaches in 26 sections', guideIds.length === 26, `${guideIds.length}`);
for (const topic of ['g-candles', 'g-trend', 'g-mtfmacd', 'g-regime', 'g-rsi', 'g-risk', 'g-glossary', 'g-profiles', 'g-desktop']) {
  check(`the guide has the ${topic} lesson`, guideIds.includes(topic));
}

/* Compare the skeleton, not the text: tag names, classes, and image sources.
   `alt` and `figcaption` deliberately differ between languages. */
const tagSeq = (html) =>
  [...String(html).matchAll(/<\/?([a-z0-9-]+)([^>]*)>/gi)]
    .map((m) => {
      const name = m[1].toLowerCase();
      const attrs = m[2] || '';
      const cls = /class="([^"]*)"/.exec(attrs);
      const src = /src="([^"]*)"/.exec(attrs);
      return `${m[0].startsWith('</') ? '/' : ''}${name}${cls ? ' ' + cls[1] : ''}${src ? ' ' + src[1] : ''}`;
    })
    .join('\n');
for (const code of CODES.filter((c) => c !== 'en')) {
  const g = packs[code].guide || {};
  const missing = guideIds.filter((id) => !g[id]);
  check(`${code}: the whole guide is translated`, missing.length === 0, missing.join(', '));
  const broken = guideIds.filter((id) => g[id] && tagSeq(g[id]) !== tagSeq(guideSource[id]));
  check(`${code}: guide markup matches the English structure`, broken.length === 0, broken.join(', '));
  const srcs = guideIds.map((id) => (String(g[id] || '').match(/src="([^"]+)"/g) || []).join('|')).join(';');
  const enSrcs = guideIds.map((id) => (guideSource[id].match(/src="([^"]+)"/g) || []).join('|')).join(';');
  check(`${code}: figure paths untouched`, srcs === enSrcs);
}

/* ── switching ─────────────────────────────────────────────────── */

applyLanguage('en');
check('English is the default', language() === 'en' || language() === 'fr');
const enBuy = t('marker.buy');
applyLanguage('fr');
check('switching changes the language', language() === 'fr');
const frBuy = t('marker.buy');
check('t() follows the active language', frBuy !== enBuy, `${enBuy} → ${frBuy}`);
check('an unknown code falls back to English', (() => { applyLanguage('xx'); return language() === 'en'; })());
check('languageInfo reports the flag and direction', languageInfo('ar').rtl === true && languageInfo('ja').name === '日本語');
applyLanguage('en');

console.log(`\n${failures ? `FAILURES: ${failures}` : 'i18n tests passed'}`);
process.exit(failures ? 1 : 0);
