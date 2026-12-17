/**
 * One browser, two people.
 *
 * The build before profiles saved everything to global keys. When profiles were
 * introduced, exactly one profile — the browser's first — may adopt that data;
 * a profile created later belongs to a different person and must start from the
 * defaults. Without that rule, creating a profile would silently hand the new
 * visitor someone else's trading pairs and indicator settings.
 *
 * Runs the real app twice in separate processes (each with its own in-memory
 * storage), so this is the actual boot path rather than a simulation.
 *
 * Run: node tests/profile-isolation.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPER = resolve(HERE, 'profile-boot.mjs');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

/** Boot the app as `id` and return what it saw. */
function bootAs(id) {
  const out = execFileSync(process.execPath, [HELPER], {
    cwd: resolve(HERE, '..'),
    env: { ...process.env, NV_ACTIVE: id },
    encoding: 'utf8',
    timeout: 180000,
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`no RESULT line from ${id}:\n${out.slice(-800)}`);
  return JSON.parse(line.slice('RESULT '.length));
}

const first = bootAs('pfirst');
check('the first profile is the one asked for', first.active === 'pfirst' && first.name === 'Guest', first.active);
check(
  'the first profile adopts the pre-profile rail, then gains the new defaults',
  first.watchlist[0] === 'ETH/USDT' && first.watchlist.includes('VIXY') && first.watchlist.includes('SPY'),
  `${first.watchlist.length} rows, first ${first.watchlist[0]}`,
);
check('and the pre-profile settings', first.stBlink === false && first.stMult === 9, `${first.stBlink} / ${first.stMult}`);
check('its data lives under its own key', first.key === 'nv.u.pfirst.state.v4', first.key);

const second = bootAs('psecond');
check('the later profile is the one asked for', second.active === 'psecond' && second.name === 'Alice', second.active);
check('a later profile does NOT inherit the old rail', second.watchlist.length > 20 && !(second.watchlist.length === 1 && second.watchlist[0] === 'ETH/USDT'), `${second.watchlist.length} rows`);
check('nor the old settings', second.stBlink === true && second.stMult === 3, `${second.stBlink} / ${second.stMult}`);
check('nor share the first profile’s key', second.key === 'nv.u.psecond.state.v4' && second.key !== first.key, second.key);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'profile isolation verified'}`);
process.exit(failures ? 1 : 0);
