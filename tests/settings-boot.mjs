/**
 * Boots the real app once with a saved state written by NV_SAVED, then prints
 * the settings it loaded.
 *
 * Used by settings-migration.test.mjs: the app merges a saved settings object
 * over DEFAULT_SETTINGS, so a key saved by an older build wins for ever unless
 * a revision bump applies the new default once. That is only observable by
 * booting with a saved state, which is what this does.
 *
 *   NV_SAVED='{"settings":{"showMtfMarkers":true}}' node tests/settings-boot.mjs
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

const saved = JSON.parse(process.env.NV_SAVED || '{}');
const id = 'pmig';
const { q } = installStubs();

localStorage.setItem('nv.profiles.v1', JSON.stringify([{ id, name: 'Test', createdAt: 1 }]));
localStorage.setItem('nv.profile.active', id);
document.cookie = `nv_profile=${id}; path=/; max-age=31536000`;

/* The current storage key, in this profile's namespace. */
localStorage.setItem(`nv.u.${id}.state.v4`, JSON.stringify(saved));

await import('../assets/js/app.js');
const nv = await waitForApp();

console.log(
  'RESULT ' +
    JSON.stringify({
      showMtfMarkers: nv.state.settings.showMtfMarkers,
      settingsVersion: nv.state.settingsVersion,
      other: nv.state.settings.stMult,
    }),
);
process.exit(0);
