/**
 * The new-build notice: an open tab has to learn that a newer page was
 * published, say so, and reload. There is no server here, so the page polls a
 * version.json and compares it with the build id baked into itself.
 *
 * The behaviour worth pinning is the judgement, not the timer: a served page
 * with a different id offers the notice; the same id, a dev build, a file://
 * page or the Electron scheme must all stay quiet. Getting that wrong means
 * every tab reloads in a loop, which is worse than never updating.
 *
 * Run: node tests/build-watch.test.mjs
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const HELPER = resolve(HERE, 'build-watch-boot.mjs');
const app = readFileSync(resolve(ROOT, 'assets/js/app.js'), 'utf8');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/** Boot a served page whose version.json says `build`. */
function bootWith(build) {
  const out = execFileSync(process.execPath, [HELPER], {
    cwd: ROOT,
    env: { ...process.env, NV_BUILD: build },
    encoding: 'utf8',
    timeout: 180000,
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`no RESULT line:\n${out.slice(-800)}`);
  return JSON.parse(line.slice('RESULT '.length));
}

/* The two outcomes that matter, run against the real app. */
const newer = bootWith('bbbbbbbbbbbb');
check('a newer build shows the modal', newer.shown === true);
check('nothing reloads before the visitor clicks', newer.reloadedBeforeClick === 0, `reloaded ${newer.reloadedBeforeClick} time(s) early`);
check('and clicking Continue reloads into it', newer.reloadedAfterClick === 1, `reloaded ${newer.reloadedAfterClick} time(s)`);

const same = bootWith('aaaaaaaaaaaa');
check('the same build stays quiet', same.shown === false);
check('and nothing reloads', same.reloadedBeforeClick === 0 && same.reloadedAfterClick === 0);

/* Polling, comparing and offering. */
check('it polls version.json without a cache', /fetch\('version\.json', \{ cache: 'no-store' \}\)/.test(app));
check('it polls once a minute', /BUILD_POLL_MS = 60 \* 1000/.test(app));
check('it does not poll a hidden tab', /if \(buildOfferMade \|\| pageHidden\(\)\) return;/.test(app));
check('a different id offers the notice', /info\.build !== BUILD_ID\) offer\(\)/.test(app));
check('the notice is shown once, not per poll', /if \(buildOfferMade\) return;/.test(app));
check('the reload is the button, and only the button', /button\.addEventListener\('click', \(\) => location\.reload\(\)\)/.test(app));
check('there is no timer that reloads on its own', !/BUILD_RELOAD_DELAY_MS/.test(app) && !/setTimeout\(tick/.test(app));
check('Escape cannot dismiss it', /key === 'Escape'\) e\.preventDefault\(\)/.test(app));
check('a hidden tab checks again when it is shown', /visibilitychange/.test(app));

/* The page, the bundler and the publisher have to agree on the id. */
const index = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
check('index.html carries the build meta tag', /<meta name="build" content="dev"/.test(index));
check('index.html carries the modal', /id="update-overlay"/.test(index) && /data-i18n="build\.update"/.test(index));
check('the modal is a real dialog, not a toast', /aria-modal="true"/.test(index) && /id="update-continue"/.test(index));
const bundle = readFileSync(resolve(ROOT, 'build/bundle.mjs'), 'utf8');
check('the bundler stamps the id', /meta name="build"/.test(bundle) && /createHash\('sha256'\)/.test(bundle));
try {
  const publish = readFileSync(resolve(ROOT, 'buildweb.ps1'), 'utf8');
  check('the publisher writes version.json from the page', /version\.json/.test(publish) && /<meta name="build" content="\(\[\^"\]\+\)"/.test(publish));
} catch {
  console.log('note: local publish helper not present, publisher check skipped');
}

/* The built page, when it exists, must not still say "dev". */
try {
  const html = readFileSync(resolve(ROOT, 'MyTrading.html'), 'utf8');
  const m = /<meta name="build" content="([^"]+)"/.exec(html);
  check('the built page carries a real id', Boolean(m) && m[1] !== 'dev' && /^[0-9a-f]{12}$/.test(m[1]), m ? m[1] : 'no tag');
} catch {
  console.log('note: MyTrading.html not built, id check skipped');
}

console.log(`\n${failures ? `FAILURES: ${failures}` : 'build watch passed'}`);
process.exit(failures ? 1 : 0);
