/**
 * Unit tests for the VWAP line and the guide's static
 * content — the images and sections the DOM stub cannot see.
 *
 * Run: node tests/vwap.test.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { computeVwap, sessionOf, weekOf, VWAP_MODES, VWAP_UP, VWAP_DOWN } from '../assets/js/vwap.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= Math.abs(b) * tol + 1e-9;

/* ── VWAP maths ────────────────────────────────────────────────── */

const day = 86400;
const t0 = 1700000000 - (1700000000 % day); // midnight UTC
const bars = [];
for (let i = 0; i < 400; i++) {
  // two sessions of bars, one hour each
  const close = 100 + 5 * Math.sin(i / 9) + i * 0.02;
  bars.push({
    time: t0 + i * 3600,
    open: close - 1,
    high: close + 2 + (i % 3),
    low: close - 2,
    close,
    volume: 10 + (i % 7),
  });
}

check('a session is a UTC day', sessionOf(t0 + 5) === sessionOf(t0 + 3600 * 5) && sessionOf(t0 + 5) !== sessionOf(t0 + day + 5));

const full = computeVwap({ candles: bars, period: 400 });
check('every finite bar produces a point', full.points.length === bars.length);
check('points carry the bar time, ascending', full.points.every((p, i) => i === 0 || p.time > full.points[i - 1].time));

// The first session's VWAP is the volume-weighted hlc3 from midnight.
let pv = 0;
let vol = 0;
for (let i = 0; i < 5; i++) {
  const c = bars[i];
  pv += ((c.high + c.low + c.close) / 3) * c.volume;
  vol += c.volume;
}
check('VWAP is volume-weighted hlc3', near(full.series[4], pv / vol), `${full.series[4]} vs ${pv / vol}`);

// A new session resets the accumulation.
const s1 = sessionOf(bars[0].time);
const resetAt = bars.findIndex((b) => sessionOf(b.time) !== s1);
check('a new session restarts the average', resetAt > 0 && near(full.series[resetAt], (bars[resetAt].high + bars[resetAt].low + bars[resetAt].close) / 3), `reset at ${resetAt}`);

check('the window keeps only its last bars', computeVwap({ candles: bars, period: 50 }).points.length === 50);
check('the window starts at the tail', computeVwap({ candles: bars, period: 50 }).points[0].time === bars[bars.length - 50].time);
check('a period longer than the series is clamped', computeVwap({ candles: bars, period: 5000 }).points.length === bars.length);

const colours = new Set(full.points.map((p) => p.color));
check('the line uses its own colours', colours.has(VWAP_UP) && colours.has(VWAP_DOWN) && colours.size === 2, [...colours].join(', '));
check('colour follows the 5-bar slope', full.points.slice(5).every((p, i) => {
  const idx = i + 5;
  const rising = full.series[idx] > full.series[idx - 5];
  return p.color === (rising ? VWAP_UP : VWAP_DOWN);
}));

/* ── the weekly anchor (VWAP 2) ────────────────────────────────── */

const monday = 1704067200; // 2024-01-01 00:00 UTC, a Monday
check('a week starts on Monday UTC', weekOf(monday - 60) !== weekOf(monday) && weekOf(monday) === weekOf(monday + 6 * day));
check('the week key is stable inside the week', weekOf(monday + day) === weekOf(monday + 6 * day - 1));

// Hourly bars over two full days: the session VWAP resets at midnight, the
// weekly one does not (same week).
const twoDays = [];
for (let i = 0; i < 48; i++) {
  const close = 100 + Math.sin(i / 5) * 4;
  twoDays.push({ time: monday + i * 3600, open: close - 1, high: close + 2, low: close - 2, close, volume: 20 });
}
const bySession = computeVwap({ candles: twoDays, period: 48, anchor: 'session' });
const byWeek = computeVwap({ candles: twoDays, period: 48, anchor: 'week' });
check('the session anchor resets at midnight', bySession.series[24] !== bySession.series[23] && bySession.series[24] === (twoDays[24].high + twoDays[24].low + twoDays[24].close) / 3);
check('the weekly anchor carries across midnight', Math.abs(byWeek.series[24] - byWeek.series[23]) < Math.abs(bySession.series[24] - bySession.series[23]));
check('both anchors produce the same first bar', near(byWeek.series[0], bySession.series[0]));
check('an unknown mode is off', VWAP_MODES.none === null && VWAP_MODES.session === sessionOf && VWAP_MODES.week === weekOf);

// Zero-volume bars must not divide by zero.
const quiet = bars.slice(0, 20).map((b) => ({ ...b, volume: 0 }));
check('a session with no volume yields no points', computeVwap({ candles: quiet, period: 20 }).points.length === 0);
check('an empty series is handled', computeVwap({ candles: [], period: 250 }).points.length === 0);

/* ── static guide content ──────────────────────────────────────── */

const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const radios = [...html.matchAll(/<input[^>]*type="radio"[^>]*name="vwapMode"[^>]*>/g)].map((m) => m[0]);
check('VWAP is a three-way radio', radios.length === 3 && ['none', 'session', 'week'].every((v) => radios.some((r) => r.includes(`value="${v}"`))));
check('VWAP no longer uses a checkbox', !/name="enableVWAP"/.test(html));

check('the guide button is in the top bar', html.includes('id="guide-btn"') && html.includes('User guide (G)'));
check('the guide dialog exists', html.includes('id="guide-dialog"') && html.includes('id="guide-body"'));
const sections = [...html.matchAll(/<section id="(g-[^"]+)">/g)].map((m) => m[1]);
check('the manual has its sections', sections.length >= 25, `${sections.length} sections`);
// Every feature added in this round must be documented, not just present.
const copy = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
for (const topic of ['SuperTrend', 'VWAP', 'volume profile', 'threshold dots', 'Focus mode', 'Guide']) {
  check(`the manual covers ${topic}`, copy.includes(topic));
}
check('every section has a heading', sections.every((id) => new RegExp(`<section id="${id}">[\\s\\S]*?<h3>`).test(html)));
check('Contents is built from the sections, not hard-coded', html.includes('id="guide-toc"') && !/class="guide-toc-link"/.test(html));

const images = [...html.matchAll(/<img[^>]+src="(assets\/img\/[^"]+)"[^>]*>/g)].map((m) => m[1]);
check('the manual has its figures', images.length >= 4, `${images.length} figures`);
check('every figure exists on disk', images.every((p) => existsSync(resolve(ROOT, p))), images.join(', '));
check('every figure has alt text', [...html.matchAll(/<img[^>]+>/g)].every((m) => /alt="[^"]+"/.test(m[0])));

console.log(`\n${failures ? `FAILURES: ${failures}` : 'vwap and guide tests passed'}`);
process.exit(failures ? 1 : 0);
