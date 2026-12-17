/**
 * Verifies the generated MyTrading.html:
 *  1. it is self-contained (no external src/href)
 *  2. the app bundle parses and boots against a stubbed DOM with live data
 *
 * Run: node build/bundle.mjs && node tests/verify-single-file.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { installStubs, waitForApp } from './dom-stub.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(ROOT, 'MyTrading.html'), 'utf8');
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
};

/* ── Static checks ─────────────────────────────────────────────── */
// The file must carry its own styles and code. Two exceptions are allowed:
//   - the shared "Our Apps" menu, deliberately served from nikkoid.com so the app
//     list lives in one place for every Nikkoid site. It degrades to nothing when
//     offline (`nikkoid-apps:not(:defined){display:none}`).
//   - the canonical link, which is metadata for a crawler and not a resource the
//     page loads. It has to be an absolute URL to mean anything, so it cannot be
//     made relative like every other path in the file.
const ALLOWED_EXTERNAL = ['https://nikkoid.com/apps.js', 'https://mytrading.nikkoid.com/'];
const external = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((u) => !u.startsWith('data:'));
const unexpected = external.filter((u) => !ALLOWED_EXTERNAL.includes(u));
check('self-contained apart from the shared apps menu and the canonical link', unexpected.length === 0, unexpected.join(', '));
check('shared apps menu is wired', external.includes('https://nikkoid.com/apps.js'));
check('inline stylesheet present', /<style>[\s\S]{500,}<\/style>/.test(html));
check('guide figures are inlined as data URLs', /<img[^>]+src="data:image\/jpeg;base64,/.test(html) && !/<img\b[^>]+src="assets\//.test(html));
check('vendor library inlined', html.includes('data-vendor="lightweight-charts"') && html.includes('Lightweight Charts'));
check('app bundle inlined', html.includes('data-app="bundle"') && html.includes('bundle:start'));
check('no bare module syntax left', !/^\s*import\s+\{/m.test(html));
check('brand renamed', html.includes('My<em>Trading</em>') && !html.includes('Nikko<em>View</em>'));

const appMatch = html.match(/<script data-app="bundle">([\s\S]*?)<\/script>/);
check('bundle code extracted', Boolean(appMatch));

/* ── Runtime check ─────────────────────────────────────────────── */
if (appMatch) {
  console.log('\nrunning the bundle with a stubbed DOM and live market data…');
  const { q } = installStubs();
  try {
    vm.runInThisContext(appMatch[1], { filename: 'MyTrading.html#bundle' });
  } catch (err) {
    console.error(`FAIL  bundle threw on load — ${err.message}`);
    process.exit(1);
  }
  const nv = await waitForApp();
  check('bundle boots and exposes its API', Boolean(nv));
  if (nv) {
    check('bundle loaded live candles', nv.state.candles.length > 500, `${nv.state.candles.length} bars`);
    check('bundle built indicators', Boolean(nv.model) && Boolean(nv.momModel) && Boolean(nv.regimeModel));
    check('bundle rendered watchlist', q('#wl-scroll').innerHTML.includes('Crypto'));
    check('bundle fetched higher timeframes', Object.keys(nv.state.htf || {}).length >= 2);
  }
}

console.log(`\n${failures.length ? `FAILURES: ${failures.join(', ')}` : 'single-file build passed'}`);
process.exit(failures.length ? 1 : 0);
