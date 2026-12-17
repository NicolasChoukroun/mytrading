/**
 * Boots the real app as a page served over http, with a version.json that
 * names another build, and reports whether the notice appeared.
 *
 * Used by build-watch.test.mjs. The stub's DOM has no meta tag and no reload,
 * so both are put in place here before app.js is imported - the same order a
 * browser takes when it parses the page first and runs the app code after.
 *
 *   NV_BUILD=bbbbbbbbbbbb node tests/build-watch-boot.mjs
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

const other = process.env.NV_BUILD || 'bbbbbbbbbbbb';
let reloaded = 0;

const { q } = installStubs();

/* A served page: http(s), which is the only case the watcher runs in. */
globalThis.location = {
  hash: '',
  protocol: 'http:',
  href: 'https://mytrading.nikkoid.com/',
  reload() {
    reloaded++;
  },
};

/* This page was built with a different id from the one on the server. */
document.querySelector('meta[name="build"]').setAttribute('content', 'aaaaaaaaaaaa');

/* The markup ships the modal with the hidden attribute; the stub's elements
   start visible, so it has to be hidden here for "did it appear?" to mean
   anything. */
q('#update-overlay').hidden = true;

/* The deploy: version.json names the newer build. Everything else (the candles,
   the universe) still goes to the real network the other boot tests use, or
   boot() would stop before it ever reached the watcher. */
const realFetch = globalThis.fetch;
let polls = 0;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('version.json')) {
    polls++;
    return { ok: true, json: async () => ({ build: other }) };
  }
  return realFetch(url, opts);
};

await import('../assets/js/app.js');
await waitForApp();

/* boot() is asynchronous and calls the watcher last, after the first symbol has
   loaded, so wait for the poll rather than assuming a fixed delay is enough.
   In the "same build" case there is no notice to wait for, so polling is the
   signal - sitting out a timeout there would just be slow. */
const modal = q('#update-overlay');
const started = Date.now();
while (polls === 0 && Date.now() - started < 45000) {
  await new Promise((r) => setTimeout(r, 100));
}
await new Promise((r) => setTimeout(r, 400));
const shown = modal.hidden === false;

/* **Nothing may reload by itself.** Give the old 12 s auto-reload window and
   more, so a timer that came back would be caught here rather than by a
   visitor losing their drawings mid-move. */
const reloadedBeforeClick = reloaded;
await new Promise((r) => setTimeout(r, 14000));

/* Then the one way out: the Continue button. */
if (shown) q('#update-continue').dispatch('click');
await new Promise((r) => setTimeout(r, 200));

console.log('RESULT ' + JSON.stringify({
  shown,
  reloadedBeforeClick,
  reloadedAfterClick: reloaded,
  waited: Date.now() - started,
}));
process.exit(0);
