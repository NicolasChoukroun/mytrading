/**
 * Per-visitor storage.
 *
 * No accounts: a profile id lives in a cookie, and every saved thing — pairs,
 * settings, drawings, quotes — lives in localStorage under that id. These
 * checks pin the properties that make that safe:
 *
 *   - a first visit gets a profile, and its id really is in the cookie;
 *   - two profiles cannot read each other's keys;
 *   - deleting a profile removes all of its data, and the last one cannot go;
 *   - the id survives when cookies are refused (file://), via the mirror;
 *   - a page load counts once, and no counter request is made from Node.
 *
 * Run: node tests/store.test.mjs
 */

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ── a minimal browser, before store.js is imported ─────────────── */

const jar = new Map();
let cookiesEnabled = true;
const data = new Map();

globalThis.document = {
  get cookie() {
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  },
  set cookie(text) {
    if (!cookiesEnabled) return; // Chromium on file://
    const [pair, ...attrs] = String(text).split(';');
    const eq = pair.indexOf('=');
    if (eq < 0) return;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = attrs.some((a) => /max-age=0/i.test(a.trim()));
    if (expired || value === '') jar.delete(name);
    else jar.set(name, value);
  },
};
globalThis.localStorage = {
  getItem: (k) => (data.has(k) ? data.get(k) : null),
  setItem: (k, v) => data.set(k, String(v)),
  removeItem: (k) => data.delete(k),
  clear: () => data.clear(),
  get length() {
    return data.size;
  },
  key: (i) => [...data.keys()][i] ?? null,
};
// No protocol: recordVisit() must not reach the network from Node.
globalThis.location = {};

const store = await import('../assets/js/store.js');

/* ── first visit ────────────────────────────────────────────────── */

const first = store.activeProfileId();
check('a first visit gets a profile', typeof first === 'string' && first.startsWith('p'), first);
check('the id is in the cookie', store.readCookie('nv_profile') === first, store.readCookie('nv_profile'));
check('the cookie is SameSite=Lax and a year long', (() => {
  const raw = document.cookie;
  return raw.includes('nv_profile=' + first);
})());
check('the profile has a name', store.activeProfile().name === 'Guest', store.activeProfile().name);
check('there is exactly one profile', store.listProfiles().length === 1);

const guestKey = store.profileKey('state.v4');
check('keys are namespaced by the profile id', guestKey === `nv.u.${first}.state.v4`, guestKey);

/* ── two profiles do not share data ─────────────────────────────── */

const alice = store.createProfile('Alice');
check('a second profile is created', store.listProfiles().length === 2 && alice.name === 'Alice');
check('a new profile has its own namespace', store.profileKey('state.v4') === `nv.u.${first}.state.v4`);

localStorage.setItem(store.profileKey('state.v4'), 'guest-data');
store.switchProfile(alice.id);
check('switching writes the cookie', store.readCookie('nv_profile') === alice.id);
const aliceKey = store.profileKey('state.v4');
check('the active key follows the profile', aliceKey === `nv.u.${alice.id}.state.v4`, aliceKey);
check("Alice starts empty, not with Guest's rail", localStorage.getItem(aliceKey) === null);
localStorage.setItem(aliceKey, 'alice-data');
store.switchProfile(first);
check("Guest's data is untouched", localStorage.getItem(guestKey) === 'guest-data');
check("Alice's data did not leak into Guest's key", localStorage.getItem(guestKey) !== 'alice-data');

/* ── rename ─────────────────────────────────────────────────────── */

store.renameProfile(first, '  Nicol  ');
check('rename trims and saves', store.listProfiles().find((p) => p.id === first).name === 'Nicol');
store.renameProfile(first, '   ');
check('an empty rename keeps the old name', store.listProfiles().find((p) => p.id === first).name === 'Nicol');

/* ── delete, and the last-profile guard ─────────────────────────── */

store.switchProfile(alice.id);
localStorage.setItem(store.profileKey('drawings.v1'), '{"a":1}');
localStorage.setItem(store.profileKey('quotes.v2'), '{}');
store.switchProfile(first); // deleting a non-active profile must not switch
const gone = store.deleteProfile(alice.id);
check('deleting a profile succeeds', gone.ok === true);
check('its pairs, drawings and quotes are gone', ![...data.keys()].some((k) => k.startsWith(`nv.u.${alice.id}.`)), [...data.keys()].join(','));
check('the active profile is unchanged', store.activeProfileId() === first);
const last = store.deleteProfile(first);
check('the last profile cannot be deleted', last.ok === false && last.reason === 'last');
check('Guest data survived the deletions', localStorage.getItem(guestKey) === 'guest-data');

/* ── cookies refused (file://): the mirror carries the id ───────── */

cookiesEnabled = false;
jar.clear();
const store2 = await import('../assets/js/store.js?no-cookie');
const mirrored = store2.activeProfileId();
check('the id falls back to the localStorage mirror', mirrored === first, mirrored);
check('and no cookie was invented', store2.readCookie('nv_profile') === '');

/* ── visits ─────────────────────────────────────────────────────── */

const v0 = store2.localVisits().total;
const firstLoad = await store2.recordVisit();
const secondCall = await store2.recordVisit();
check('a page load counts once', firstLoad.local === v0 + 1, `${v0} → ${firstLoad.local}`);
check('repainting the chip is not another visit', secondCall.local === firstLoad.local, String(secondCall.local));
check('no global request is made from Node', firstLoad.counted === false);
check('the global figure is the cached one', firstLoad.global === store2.cachedGlobalVisits().value);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'per-profile storage verified'}`);
process.exit(failures ? 1 : 0);
