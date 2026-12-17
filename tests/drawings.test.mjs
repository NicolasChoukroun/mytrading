/**
 * Unit tests for the drawing geometry helpers.
 * The interactive layer is exercised end-to-end in tests/dom-smoke.mjs.
 * Run: node tests/drawings.test.mjs
 */
import { distanceToSegment, formatDuration, pointInRect, rectCorners } from '../assets/js/drawings.js';

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/* ── distance to a segment (the hit test for trend lines) ───────── */

check('a point above a horizontal segment', near(distanceToSegment(50, 10, 0, 0, 100, 0), 10));
check('a point exactly on the segment', near(distanceToSegment(50, 0, 0, 0, 100, 0), 0));
check('a point past the end measures to the end point', near(distanceToSegment(130, 40, 0, 0, 100, 0), Math.hypot(30, 40)));
check('a degenerate segment measures to its point', near(distanceToSegment(3, 4, 0, 0, 0, 0), 5));
check('a diagonal segment', near(distanceToSegment(0, 10, 0, 0, 10, 10), 10 / Math.SQRT2));

/* ── rectangles ─────────────────────────────────────────────────── */

check('inside a rectangle', pointInRect(5, 5, { left: 0, right: 10, top: 0, bottom: 10 }));
check('on the edge is inside', pointInRect(10, 0, { left: 0, right: 10, top: 0, bottom: 10 }));
check('outside a rectangle', !pointInRect(11, 5, { left: 0, right: 10, top: 0, bottom: 10 }));

const normal = rectCorners({ x: 30, y: 90 }, { x: 10, y: 20 });
check('corners are normalised top-left to bottom-right', normal.left === 10 && normal.right === 30 && normal.top === 20 && normal.bottom === 90);
const alreadyNormal = rectCorners({ x: 10, y: 20 }, { x: 30, y: 90 });
check('an already-normal rect is unchanged', alreadyNormal.left === 10 && alreadyNormal.bottom === 90);

/* ── the measure label ──────────────────────────────────────────── */

check('seconds', formatDuration(45) === '45s');
check('minutes', formatDuration(300) === '5m');
check('hours and minutes', formatDuration(3900) === '1h 5m');
check('days and hours', formatDuration(3 * 86400 + 4 * 3600) === '3d 4h');
check('a negative interval reads forwards', formatDuration(-3900) === '1h 5m');
check('a zero interval', formatDuration(0) === '0s');

console.log(`\n${failures ? `FAILURES: ${failures}` : 'drawing tests passed'}`);
process.exit(failures ? 1 : 0);
