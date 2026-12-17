/**
 * Who is using this browser, and where their saved data lives.
 *
 * The terminal has no accounts and no backend. Each visitor still gets their
 * own pairs, settings, drawings, layout and language, and two people using the
 * same machine do not see each other's charts.
 *
 * A small cookie carries the *identity* — one profile id, a few dozen bytes.
 * The data itself lives in localStorage under a key namespaced by that id:
 *
 *     nv.u.<profileId>.state.v4      pairs, settings, layout, symbol, language
 *     nv.u.<profileId>.drawings.v1   drawings, per symbol and timeframe
 *     nv.u.<profileId>.quotes.v2     last known quotes, so rows never blank
 *     nv.u.<profileId>.twelvedata.key
 *
 * Why the split, and not the whole state in a cookie: a cookie is capped at
 * 4 KB and every request to the site sends it. Today's default state alone
 * measures ~3.9 KB (1.4 KB settings + 2.3 KB of pairs), and drawings add far
 * more than that, so a state cookie would overflow on the first added symbol.
 * Cookies are the right size for an id and the wrong size for a payload.
 *
 * The cookie is `SameSite=Lax`, a year long, scoped to the site. Where cookies
 * are unavailable — a page opened from file://, where Chromium disables them —
 * the id is mirrored into localStorage and read from there instead, so a
 * double-clicked MyTrading.html still remembers who is who.
 */

const COOKIE_NAME = 'nv_profile';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // one year
const INDEX_KEY = 'nv.profiles.v1';
const ACTIVE_MIRROR = 'nv.profile.active';

/* ------------------------------------------------------------------ */
/* Cookies                                                             */
/* ------------------------------------------------------------------ */

/** `a=1; b=2` -> the value of `b`, or '' — never throws. */
export function readCookie(name) {
  try {
    const doc = typeof document !== 'undefined' ? document : null;
    const raw = doc && typeof doc.cookie === 'string' ? doc.cookie : '';
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() !== name) continue;
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  } catch {
    /* a sandbox that forbids the property */
  }
  return '';
}

/** Write a cookie; returns false when the browser refused it (file://). */
export function writeCookie(name, value, maxAge = COOKIE_MAX_AGE) {
  try {
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return false;
    const before = typeof doc.cookie === 'string' ? doc.cookie : '';
    doc.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
    // Chromium silently drops a cookie on file://; verify rather than assume.
    return readCookie(name) === String(value) || before !== doc.cookie;
  } catch {
    return false;
  }
}

export function eraseCookie(name) {
  try {
    const doc = typeof document !== 'undefined' ? document : null;
    if (doc) doc.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
  } catch {
    /* nothing to erase */
  }
}

/* ------------------------------------------------------------------ */
/* localStorage helpers                                                */
/* ------------------------------------------------------------------ */

function store() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function safeGet(key) {
  try {
    const s = store();
    return s ? s.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSet(key, value) {
  try {
    const s = store();
    if (s) s.setItem(key, value);
    return true;
  } catch {
    return false; // private mode or quota
  }
}

function safeRemove(key) {
  try {
    const s = store();
    if (s) s.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The stored index, or a first profile created on the spot. */
export function listProfiles() {
  let list = null;
  try {
    const raw = JSON.parse(safeGet(INDEX_KEY) || 'null');
    if (Array.isArray(raw)) list = raw.filter((p) => p && typeof p.id === 'string' && p.id);
  } catch {
    list = null;
  }
  if (!list || !list.length) {
    list = [{ id: newId(), name: 'Guest', createdAt: Date.now() }];
    safeSet(INDEX_KEY, JSON.stringify(list));
  }
  return list;
}

function saveProfiles(list) {
  safeSet(INDEX_KEY, JSON.stringify(list));
}

let cachedActiveId = '';

/**
 * The profile this browser is using.
 *
 * Cookie first, then the localStorage mirror (file://), then the first profile
 * in the index. Whatever it settles on is written back to both, so the next
 * page load does not have to guess again.
 */
export function activeProfileId() {
  if (cachedActiveId) return cachedActiveId;
  const list = listProfiles();
  const candidates = [readCookie(COOKIE_NAME), safeGet(ACTIVE_MIRROR)];
  for (const id of candidates) {
    if (id && list.some((p) => p.id === id)) {
      cachedActiveId = id;
      if (readCookie(COOKIE_NAME) !== id) writeCookie(COOKIE_NAME, id);
      if (safeGet(ACTIVE_MIRROR) !== id) safeSet(ACTIVE_MIRROR, id);
      return id;
    }
  }
  const first = list[0].id;
  cachedActiveId = first;
  writeCookie(COOKIE_NAME, first);
  safeSet(ACTIVE_MIRROR, first);
  return first;
}

export function activeProfile() {
  const id = activeProfileId();
  return listProfiles().find((p) => p.id === id) || { id, name: 'Guest' };
}

/**
 * True for the profile this browser had before profiles existed — the one that
 * may adopt data saved by an older build. Any profile created later belongs to
 * a different person and must start from the defaults.
 */
export function isFirstProfile() {
  const list = listProfiles();
  return Boolean(list[0]) && list[0].id === activeProfileId();
}

/**
 * A storage key belonging to the active profile.
 *
 * `key('state.v4')` -> `nv.u.p123abc.state.v4`. Every module that persists
 * something calls this rather than naming a global key, so one visitor's data
 * can never be read under another's.
 */
export function profileKey(suffix) {
  return `nv.u.${activeProfileId()}.${suffix}`;
}

/** Point this browser at another profile. The caller reloads the page. */
export function switchProfile(id) {
  const list = listProfiles();
  if (!list.some((p) => p.id === id)) return false;
  cachedActiveId = id;
  writeCookie(COOKIE_NAME, id);
  safeSet(ACTIVE_MIRROR, id);
  safeSet('nv.profile.switchedAt', String(Date.now()));
  return true;
}

/** Create a profile and return it. Names are trimmed and length-capped. */
export function createProfile(name) {
  const list = listProfiles();
  const clean = String(name || '').trim().slice(0, 32) || `Profile ${list.length + 1}`;
  const profile = { id: newId(), name: clean, createdAt: Date.now() };
  list.push(profile);
  saveProfiles(list);
  return profile;
}

export function renameProfile(id, name) {
  const list = listProfiles();
  const p = list.find((x) => x.id === id);
  if (!p) return false;
  p.name = String(name || '').trim().slice(0, 32) || p.name;
  saveProfiles(list);
  return true;
}

/**
 * Delete a profile and everything saved under it.
 *
 * The last profile cannot be deleted — there would be nowhere to write. When
 * the deleted profile is the active one, the first remaining profile becomes
 * active, and the caller reloads.
 */
export function deleteProfile(id) {
  const list = listProfiles();
  if (list.length <= 1) return { ok: false, reason: 'last' };
  const remaining = list.filter((p) => p.id !== id);
  if (remaining.length === list.length) return { ok: false, reason: 'missing' };

  const prefix = `nv.u.${id}.`;
  try {
    const s = store();
    if (s && typeof s.key === 'function') {
      const doomed = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k && k.startsWith(prefix)) doomed.push(k);
      }
      for (const k of doomed) s.removeItem(k);
    } else {
      // No enumeration available: drop the known suffixes.
      for (const suffix of ['state.v4', 'drawings.v1', 'quotes.v2', 'twelvedata.key', 'visits.v1']) {
        safeRemove(prefix + suffix);
      }
    }
  } catch {
    /* quota or a locked store — the index still drops the profile */
  }
  safeRemove(`${prefix}visits.v1`);
  saveProfiles(remaining);

  if (id === activeProfileId()) {
    cachedActiveId = remaining[0].id;
    writeCookie(COOKIE_NAME, cachedActiveId);
    safeSet(ACTIVE_MIRROR, cachedActiveId);
    return { ok: true, switchedTo: cachedActiveId };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Visit counter                                                       */
/* ------------------------------------------------------------------ */

/**
 * A page-load counter, because a static terminal has no backend of its own.
 *
 * `abacus.jasoncameron.dev` is a free counter: GET /hit/<namespace>/<key>
 * increments and answers `{ "value": n }`. The key is created on the first
 * hit. One increment per browser per day — a reload is not a new visitor, and
 * a trading terminal gets reloaded a lot.
 *
 * The local count always increments, so the chip still says something useful
 * when the request fails (offline, blocked, or the service is gone), and the
 * last global figure is cached for the same reason.
 */
const VISITS_KEY = 'nv.visits.local.v1';
const VISITS_GLOBAL = 'nv.visits.global.v1';
export const VISIT_ENDPOINT = 'https://abacus.jasoncameron.dev/hit/nikkoid/mytrading';

const today = () => new Date().toISOString().slice(0, 10);

function readJson(key, fallback) {
  try {
    const raw = JSON.parse(safeGet(key) || 'null');
    return raw && typeof raw === 'object' ? raw : fallback;
  } catch {
    return fallback;
  }
}

/** This browser's own page loads (a true count, no network needed). */
export function localVisits() {
  const v = readJson(VISITS_KEY, { total: 0, lastDay: '', value: 0 });
  return { total: Number(v.total) || 0, lastDay: v.lastDay || '', global: Number(v.value) || 0 };
}

/** The last global figure this browser saw, so the chip never blanks. */
export function cachedGlobalVisits() {
  const v = readJson(VISITS_GLOBAL, { value: 0, at: 0 });
  return { value: Number(v.value) || 0, at: Number(v.at) || 0 };
}

/**
 * Record a visit. Resolves with `{ local, global, counted }`:
 *   local    this browser's own load count
 *   global   the latest known site-wide count (cached when offline)
 *   counted  true when this call incremented the global counter
 */
/**
 * Whether this page can reach the counter at all.
 *
 * A real page has an http(s), file or desktop-scheme origin. The Node test
 * harness has no protocol, and counting there would spend the counter on
 * automated runs rather than visitors.
 */
function counterReachable() {
  try {
    const p = globalThis.location && globalThis.location.protocol;
    return p === 'http:' || p === 'https:' || p === 'file:' || p === 'mytrading:';
  } catch {
    return false;
  }
}

let recordedThisLoad = false;

export async function recordVisit({ timeout = 8000 } = {}) {
  // One page load is one visit. The chip is repainted on a language change and
  // on resume; none of those is another visit.
  if (recordedThisLoad) {
    const cache = cachedGlobalVisits();
    return { local: localVisits().total, global: cache.value, counted: false };
  }
  recordedThisLoad = true;
  const prev = localVisits();
  const local = { total: prev.total + 1, lastDay: prev.lastDay, value: prev.global };

  // One global increment per browser per day, and only from a real page.
  // An empty VISIT_ENDPOINT turns the network counter off entirely.
  if (prev.lastDay === today() || !VISIT_ENDPOINT || !counterReachable()) {
    safeSet(VISITS_KEY, JSON.stringify(local));
    return { local: local.total, global: cachedGlobalVisits().value || prev.global, counted: false };
  }

  try {
    const res = await fetch(VISIT_ENDPOINT, { signal: AbortSignal.timeout?.(timeout) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const value = Number(body && body.value);
    if (!Number.isFinite(value)) throw new Error('no value');
    local.lastDay = today();
    local.value = value;
    safeSet(VISITS_KEY, JSON.stringify(local));
    safeSet(VISITS_GLOBAL, JSON.stringify({ value, at: Date.now() }));
    return { local: local.total, global: value, counted: true };
  } catch {
    // Still record the local load; try the global counter again next time.
    safeSet(VISITS_KEY, JSON.stringify(local));
    return { local: local.total, global: cachedGlobalVisits().value || prev.global, counted: false };
  }
}
