/**
 * A saved settings object is merged over DEFAULT_SETTINGS, so a key an older
 * build saved always wins. That is right for a choice the user made and wrong
 * for a default that has since changed: showMtfMarkers was on by default until
 * revision 2, so every existing profile carries `true` and would keep drawing
 * the MTF balls for ever.
 *
 * These boot the real app twice, with two saved states, and check the revision
 * bump is applied once and only once.
 *
 * Run: node tests/settings-migration.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPER = resolve(HERE, 'settings-boot.mjs');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/** Boot with a saved state and return what the app loaded. */
function bootWith(saved) {
  const out = execFileSync(process.execPath, [HELPER], {
    cwd: resolve(HERE, '..'),
    env: { ...process.env, NV_SAVED: JSON.stringify(saved) },
    encoding: 'utf8',
    timeout: 180000,
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`no RESULT line:\n${out.slice(-800)}`);
  return JSON.parse(line.slice('RESULT '.length));
}

/* A profile from before the revision: it saved showMtfMarkers: true. */
const old = bootWith({ settings: { showMtfMarkers: true, stMult: 4.5 } });
check('an old profile loses the MTF markers', old.showMtfMarkers === false, String(old.showMtfMarkers));
check('and is stamped with the current revision', old.settingsVersion === 2, String(old.settingsVersion));
check('its other saved settings survive the bump', old.other === 4.5, String(old.other));

/* A profile saved after the revision: the user turned them back on, so the
   bump must not run again and take that away. */
const current = bootWith({ settingsVersion: 2, settings: { showMtfMarkers: true } });
check('a current profile keeps the switch as the user set it', current.showMtfMarkers === true);
check('a current profile is not re-stamped', current.settingsVersion === 2);

/* Nothing saved at all: the plain default. */
const fresh = bootWith({});
check('a fresh profile starts with them off', fresh.showMtfMarkers === false);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'settings migration passed'}`);
process.exit(failures ? 1 : 0);
