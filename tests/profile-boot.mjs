/**
 * Boots the real app once, for one specific profile, and prints what it saw.
 *
 * Used by profile-isolation.test.mjs, which runs this twice in separate
 * processes: once as the browser's first profile (which may adopt data saved
 * by a pre-profile build) and once as a profile created later (which must not).
 *
 *   NV_ACTIVE=pfirst node tests/profile-boot.mjs
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

const active = process.env.NV_ACTIVE || 'pfirst';
const { q } = installStubs();

/* Two profiles already exist, as if someone had used /profiles before. */
localStorage.setItem(
  'nv.profiles.v1',
  JSON.stringify([
    { id: 'pfirst', name: 'Guest', createdAt: 1 },
    { id: 'psecond', name: 'Alice', createdAt: 2 },
  ]),
);
localStorage.setItem('nv.profile.active', active);
document.cookie = `nv_profile=${active}; path=/; max-age=31536000`;

/* Data from the build before profiles: a one-row rail, a distinctive setting. */
localStorage.setItem(
  'nv.state.v3',
  JSON.stringify({
    watchlist: [{ symbol: 'ETH/USDT', kind: 'crypto' }],
    settings: { stBlink: false, stMult: 9 },
  }),
);

await import('../assets/js/app.js');
const nv = await waitForApp();

console.log(
  'RESULT ' +
    JSON.stringify({
      active: nv.profiles.activeId(),
      name: nv.profiles.active().name,
      watchlist: nv.state.watchlist.map((w) => w.symbol),
      stBlink: nv.state.settings.stBlink,
      stMult: nv.state.settings.stMult,
      key: nv.profiles.storageKey(),
    }),
);
process.exit(0);
