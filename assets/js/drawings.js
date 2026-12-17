/**
 * Drawing tools for the price pane.
 *
 * The chart library has no drawing primitives, so this module paints an
 * overlay canvas of its own. Shapes are stored in *market* space — a bar time
 * and a price — never in pixels, so they stay glued to the chart through
 * panning, zooming, autoscaling, resizes and live ticks. Each frame the
 * anchors are projected through the chart's own scales:
 *
 *   time  -> logical index -> timeScale().logicalToCoordinate()
 *   price -> series.priceToCoordinate()
 *
 * Using an interpolated logical index (rather than timeToCoordinate, which
 * returns null once a time scrolls out of the loaded data) keeps a drawing
 * visible when the window has moved past it, like a real charting terminal.
 *
 * The canvas itself is pointer-events:none; the chart host is listened to in
 * the capture phase, so the chart keeps panning and zooming normally whenever
 * the pointer is not on a drawing or an active tool.
 */

import { formatPrice } from './indicators.js';

/** Tools in toolbar order. `measure` is ephemeral and never persisted. */
export const DRAW_TOOLS = ['cursor', 'trend', 'hline', 'vline', 'rect', 'measure'];

/** One palette for every skin: each value reads on dark and bright charts. */
export const DRAW_COLORS = [
  { id: 'blue', value: '#1E9BFF', label: 'Blue' },
  { id: 'yellow', value: '#F7D94C', label: 'Yellow' },
  { id: 'green', value: '#3DDC97', label: 'Green' },
  { id: 'red', value: '#FF6B7A', label: 'Red' },
  { id: 'white', value: '#E6EAF2', label: 'White' },
];

const HIT_PX = 6;
const HANDLE_PX = 5;
const HANDLE_HIT_PX = 8;
const HISTORY_LIMIT = 60;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ------------------------------------------------------------------ */
/* Geometry (exported for the unit tests)                              */
/* ------------------------------------------------------------------ */

/** Shortest distance from a point to a line segment. */
export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** True when a point falls inside an axis-aligned rectangle. */
export function pointInRect(px, py, rect) {
  return px >= rect.left && px <= rect.right && py >= rect.top && py <= rect.bottom;
}

/** Pixel corners of a two-anchor shape, normalised to top-left/bottom-right. */
export function rectCorners(a, b) {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  return { left, right, top, bottom };
}

/**
 * Format a duration between two bar times the way a trader reads it:
 * "45m", "6h 20m", "3d 4h".
 */
export function formatDuration(seconds) {
  const s = Math.abs(Math.round(seconds));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Pick black or white text for an arbitrary hex background. */
function contrastInk(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? '#0a0d14' : '#ffffff';
}

/* ------------------------------------------------------------------ */

export function createDrawingLayer({ chart, series, host, canvas, getTimes, getColors, getScale, onChange }) {
  // A missing 2d context (headless tests, a canvas-less embed) disables
  // painting but not the model, so the rest of the app still boots.
  const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  const store = {
    tool: 'cursor',
    color: DRAW_COLORS[0].value,
    shapes: [],
    selectedId: null,
    draft: null,
    measure: null,
    hidden: false,
    // Focus mode (the F key) hides the drawings without touching `hidden`, so
    // leaving focus restores whatever the H toggle was set to.
    focusHidden: false,
    history: [[]],
    histIndex: 0,
    clipboard: [],
    drag: null,
    hoverPart: null,
    cursor: '',
    lastSignature: '',
    idSig: '',
    idSigLen: -1,
  };

  let uid = 0;
  const nextId = () => `d${Date.now().toString(36)}${(uid++).toString(36)}`;

  /* ── projections ─────────────────────────────────────────────────── */

  const chartTimes = () => {
    const t = getTimes();
    return Array.isArray(t) ? t : [];
  };

  /** Mean bar spacing in seconds; 60 as a harmless fallback. */
  function barStep(times) {
    if (times.length > 1) {
      const step = (times[times.length - 1] - times[0]) / (times.length - 1);
      if (step > 0) return step;
    }
    return 60;
  }

  /**
   * Time -> fractional bar index. Interpolating between the two neighbouring
   * bars makes drawings follow the bars exactly, and extrapolating beyond the
   * loaded range lets a shape stay where it was drawn.
   */
  function timeToLogical(t) {
    const times = chartTimes();
    const n = times.length;
    if (!n || !Number.isFinite(t)) return null;
    const step = barStep(times);
    if (t <= times[0]) return (t - times[0]) / step;
    if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / step;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid;
    }
    const span = times[hi] - times[lo] || step;
    return lo + (t - times[lo]) / span;
  }

  /** Fractional bar index -> time (the inverse of timeToLogical). */
  function logicalToTime(l) {
    const times = chartTimes();
    const n = times.length;
    if (!n || !Number.isFinite(l)) return null;
    const step = barStep(times);
    if (l <= 0) return times[0] + l * step;
    if (l >= n - 1) return times[n - 1] + (l - (n - 1)) * step;
    const i = Math.floor(l);
    const f = l - i;
    return times[i] + f * (times[i + 1] - times[i]);
  }

  function xFor(time) {
    try {
      const l = timeToLogical(time);
      if (l === null) return null;
      const x = chart.timeScale().logicalToCoordinate(l);
      return Number.isFinite(x) ? x : null;
    } catch {
      return null;
    }
  }

  function yFor(price) {
    try {
      const y = series.priceToCoordinate(price);
      return Number.isFinite(y) ? y : null;
    } catch {
      return null;
    }
  }

  function timeForX(x) {
    try {
      const l = chart.timeScale().coordinateToLogical(x);
      if (!Number.isFinite(l)) return null;
      const t = logicalToTime(l);
      return Number.isFinite(t) ? Math.round(t) : null;
    } catch {
      return null;
    }
  }

  function priceForY(y) {
    try {
      const p = series.coordinateToPrice(y);
      return Number.isFinite(p) ? p : null;
    } catch {
      return null;
    }
  }

  /** The plot area: everything left of the price axis and above the time axis. */
  function plotRect() {
    const w = host.clientWidth;
    const h = host.clientHeight;
    let axis = 64;
    let bottom = 26;
    try {
      const aw = chart.priceScale('right').width();
      if (Number.isFinite(aw) && aw > 0) axis = aw;
      const th = chart.timeScale().height();
      if (Number.isFinite(th) && th > 0) bottom = th;
    } catch {
      /* layout not ready */
    }
    return { left: 0, top: 0, right: Math.max(10, w - axis), bottom: Math.max(10, h - bottom) };
  }

  const point = (time, price) => ({ time: Math.round(time), price });

  /** Project a data-space anchor; null when the chart cannot place it yet. */
  function project(p) {
    const x = xFor(p.time);
    const y = yFor(p.price);
    return x === null || y === null ? null : { x, y };
  }

  /* ── drawing ─────────────────────────────────────────────────────── */

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    return { w, h, dpr };
  }

  function shapeColor(sh) {
    return sh.color || store.color || DRAW_COLORS[0].value;
  }

  function strokeStyle(c, color, width, selected) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    if (selected) {
      c.shadowColor = color;
      c.shadowBlur = 6;
    } else {
      c.shadowBlur = 0;
    }
  }

  function chip(c, x, y, text, color, scale, align = 'right') {
    const font = `500 ${Math.round(10 * scale)}px ui-monospace, "Cascadia Mono", monospace`;
    c.font = font;
    const padX = 5;
    const h = Math.round(16 * scale);
    const w = c.measureText(text).width + padX * 2;
    const left = align === 'right' ? x - w : x;
    c.shadowBlur = 0;
    c.fillStyle = color;
    c.fillRect(left, Math.round(y - h / 2), w, h);
    c.fillStyle = contrastInk(color);
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    c.fillText(text, left + padX, y + 0.5);
  }

  function formatStamp(t) {
    const times = chartTimes();
    const step = barStep(times);
    const d = new Date(t * 1000);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (step >= 86400) return date;
    return `${date} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function drawHandles(c, pts, color, scale) {
    const s = Math.round(HANDLE_PX * scale) + 2;
    c.shadowBlur = 0;
    for (const p of pts) {
      if (!p) continue;
      c.fillStyle = '#0a0d14';
      c.strokeStyle = color;
      c.lineWidth = 1.5;
      c.beginPath();
      c.rect(Math.round(p.x - s), Math.round(p.y - s), s * 2, s * 2);
      c.fill();
      c.stroke();
    }
  }

  function drawShape(c, sh, selected, plot, scale) {
    const color = shapeColor(sh);
    const width = (sh.width || 1.6) * (selected ? 1.35 : 1);

    if (sh.type === 'trend') {
      const a = project(sh.points[0]);
      const b = project(sh.points[1]);
      if (!a || !b) return;
      strokeStyle(c, color, width, selected);
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      c.shadowBlur = 0;
      if (selected) drawHandles(c, [a, b], color, scale);
      return;
    }

    if (sh.type === 'hline') {
      const y = yFor(sh.points[0].price);
      if (y === null) return;
      strokeStyle(c, color, width, selected);
      c.beginPath();
      c.moveTo(plot.left, Math.round(y) + 0.5);
      c.lineTo(plot.right, Math.round(y) + 0.5);
      c.stroke();
      c.shadowBlur = 0;
      chip(c, plot.right - 2, y, formatPrice(sh.points[0].price), color, scale);
      return;
    }

    if (sh.type === 'vline') {
      const x = xFor(sh.points[0].time);
      if (x === null) return;
      strokeStyle(c, color, width, selected);
      c.beginPath();
      c.moveTo(Math.round(x) + 0.5, plot.top);
      c.lineTo(Math.round(x) + 0.5, plot.bottom);
      c.stroke();
      c.shadowBlur = 0;
      chip(c, x, plot.bottom - Math.round(10 * scale), formatStamp(sh.points[0].time), color, scale, 'left');
      return;
    }

    if (sh.type === 'rect') {
      const a = project(sh.points[0]);
      const b = project(sh.points[1]);
      if (!a || !b) return;
      const r = rectCorners(a, b);
      c.fillStyle = withAlpha(color, selected ? 0.2 : 0.12);
      c.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
      strokeStyle(c, color, width, selected);
      c.strokeRect(r.left + 0.5, r.top + 0.5, r.right - r.left, r.bottom - r.top);
      c.shadowBlur = 0;
      if (selected) {
        drawHandles(c, cornersOf(a, b), color, scale);
      }
    }
  }

  function cornersOf(a, b) {
    return [
      a,
      b,
      { x: b.x, y: a.y },
      { x: a.x, y: b.y },
    ];
  }

  function withAlpha(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
    if (!m) return `rgba(30,155,255,${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  /**
   * The measure result: a dashed A→B line, a translucent band between the two
   * prices, and a label with the change, the percentage, the bar count and the
   * elapsed time — the four numbers a trader takes from a measure.
   */
  function drawMeasure(c, m, plot, scale, colors) {
    const a = project(m.a);
    const b = project(m.b);
    if (!a || !b) return;
    const up = m.b.price >= m.a.price;
    const color = up ? colors.up : colors.down;
    const r = rectCorners(a, b);

    c.fillStyle = withAlpha(color, 0.1);
    c.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);

    c.setLineDash([4, 3]);
    strokeStyle(c, color, 1.3, false);
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, a.y);
    c.moveTo(b.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
    c.setLineDash([]);
    c.shadowBlur = 0;

    const delta = m.b.price - m.a.price;
    const pct = m.a.price ? (delta / m.a.price) * 100 : 0;
    const bars = Math.abs(Math.round((timeToLogical(m.b.time) ?? 0) - (timeToLogical(m.a.time) ?? 0)));
    const lines = [
      `${delta >= 0 ? '+' : ''}${formatPrice(delta)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`,
      `${bars} bar${bars === 1 ? '' : 's'} · ${formatDuration(m.b.time - m.a.time)}`,
    ];

    const font = `600 ${Math.round(11 * scale)}px ui-monospace, "Cascadia Mono", monospace`;
    c.font = font;
    const pad = Math.round(6 * scale);
    const lineH = Math.round(15 * scale);
    const w = Math.max(...lines.map((l) => c.measureText(l).width)) + pad * 2;
    const h = lineH * lines.length + pad;
    let x = b.x + Math.round(10 * scale);
    let y = b.y - h - Math.round(6 * scale);
    if (x + w > plot.right) x = b.x - w - Math.round(10 * scale);
    if (x < plot.left) x = plot.left + 2;
    if (y < plot.top) y = b.y + Math.round(10 * scale);
    if (y + h > plot.bottom) y = plot.bottom - h - 2;

    c.fillStyle = 'rgba(10,13,20,0.92)';
    c.fillRect(x, y, w, h);
    c.strokeStyle = color;
    c.lineWidth = 1;
    c.strokeRect(x + 0.5, y + 0.5, w, h);
    c.fillStyle = color;
    c.textBaseline = 'top';
    c.textAlign = 'left';
    lines.forEach((line, i) => c.fillText(line, x + pad, y + pad / 2 + i * lineH));
  }

  function draw() {
    if (!ctx) return;
    const { w, h, dpr } = resizeCanvas();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (store.hidden || store.focusHidden) return;
    const plot = plotRect();
    const scale = typeof getScale === 'function' ? getScale() : 1;
    const colors = getColors() || { up: '#089981', down: '#f23645' };

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top);
    ctx.clip();

    for (const sh of store.shapes) {
      drawShape(ctx, sh, sh.id === store.selectedId, plot, scale);
    }
    if (store.draft) drawShape(ctx, store.draft, true, plot, scale);
    if (store.measure) drawMeasure(ctx, store.measure, plot, scale, colors);

    ctx.restore();
  }

  /* ── history ─────────────────────────────────────────────────────── */

  const snapshot = () => JSON.stringify(store.shapes);

  function pushHistory() {
    const json = snapshot();
    if (store.history[store.histIndex] === json) return false;
    store.history = store.history.slice(0, store.histIndex + 1);
    store.history.push(json);
    if (store.history.length > HISTORY_LIMIT) store.history.shift();
    store.histIndex = store.history.length - 1;
    return true;
  }

  function persist() {
    if (typeof onChange === 'function') onChange(JSON.parse(snapshot()));
    if (typeof onHistory === 'function') onHistory(canUndo(), canRedo());
  }

  let onHistory = null;

  function validShape(sh) {
    if (!sh || !Array.isArray(sh.points) || !sh.points.length) return false;
    for (const p of sh.points) {
      if (!Number.isFinite(p.time) || !Number.isFinite(p.price)) return false;
    }
    if (sh.type === 'trend' || sh.type === 'rect') {
      const [a, b] = sh.points;
      return a.time !== b.time || a.price !== b.price;
    }
    return true;
  }

  function canUndo() {
    return store.histIndex > 0;
  }
  function canRedo() {
    return store.histIndex < store.history.length - 1;
  }

  /* ── hit testing ─────────────────────────────────────────────────── */

  function shapeHit(sh, x, y, plot) {
    if (sh.type === 'trend') {
      const a = project(sh.points[0]);
      const b = project(sh.points[1]);
      if (!a || !b) return null;
      if (Math.hypot(x - a.x, y - a.y) <= HANDLE_HIT_PX) return { part: 0 };
      if (Math.hypot(x - b.x, y - b.y) <= HANDLE_HIT_PX) return { part: 1 };
      if (distanceToSegment(x, y, a.x, a.y, b.x, b.y) <= HIT_PX) return { part: 'body' };
      return null;
    }
    if (sh.type === 'hline') {
      const py = yFor(sh.points[0].price);
      if (py !== null && Math.abs(y - py) <= HIT_PX) return { part: 'body' };
      return null;
    }
    if (sh.type === 'vline') {
      const px = xFor(sh.points[0].time);
      if (px !== null && Math.abs(x - px) <= HIT_PX) return { part: 'body' };
      return null;
    }
    if (sh.type === 'rect') {
      const a = project(sh.points[0]);
      const b = project(sh.points[1]);
      if (!a || !b) return null;
      const corners = cornersOf(a, b);
      for (let i = 0; i < corners.length; i++) {
        if (Math.hypot(x - corners[i].x, y - corners[i].y) <= HANDLE_HIT_PX) return { part: i };
      }
      // Anywhere inside (or within a few pixels of an edge) moves the box.
      const r = rectCorners(a, b);
      if (pointInRect(x, y, { left: r.left - HIT_PX, right: r.right + HIT_PX, top: r.top - HIT_PX, bottom: r.bottom + HIT_PX })) {
        return { part: 'body' };
      }
      return null;
    }
    return null;
  }

  function hitTest(x, y, plot) {
    for (let i = store.shapes.length - 1; i >= 0; i--) {
      const hit = shapeHit(store.shapes[i], x, y, plot);
      if (hit) return { shape: store.shapes[i], part: hit.part };
    }
    return null;
  }

  /* ── pointer handling ────────────────────────────────────────────── */

  function eventPoint(e) {
    let rect;
    try {
      rect = host.getBoundingClientRect();
    } catch {
      return null;
    }
    const plot = plotRect();
    const rawX = e.clientX - rect.left;
    const rawY = e.clientY - rect.top;
    const x = clamp(rawX, plot.left, plot.right);
    const y = clamp(rawY, plot.top, plot.bottom);
    const time = timeForX(x);
    const price = priceForY(y);
    if (time === null || price === null) return null;
    return { x, y, time, price, inside: rawX <= plot.right && rawY <= plot.bottom && rawX >= 0 && rawY >= 0 };
  }

  function consume(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const pt = eventPoint(e);
    if (!pt || !pt.inside) return;

    if (store.tool === 'measure') {
      store.measure = { a: point(pt.time, pt.price), b: point(pt.time, pt.price) };
      store.drag = { mode: 'measure' };
      consume(e);
      setCursor('crosshair');
      draw();
      return;
    }

    if (store.tool !== 'cursor') {
      const p = point(pt.time, pt.price);
      store.draft = {
        id: nextId(),
        type: store.tool === 'trend' ? 'trend' : store.tool,
        color: store.color,
        width: 1.6,
        points: store.tool === 'hline' || store.tool === 'vline' ? [p] : [p, { ...p }],
      };
      store.drag = { mode: 'create' };
      consume(e);
      draw();
      return;
    }

    const hit = hitTest(pt.x, pt.y, plotRect());
    if (hit) {
      store.selectedId = hit.shape.id;
      store.drag = { mode: 'shape', part: hit.part, shape: hit.shape, start: pt };
      consume(e);
      setCursor(hit.part === 'body' ? 'move' : 'nwse-resize');
      draw();
      return;
    }

    if (store.selectedId) {
      store.selectedId = null;
      draw();
    }
  }

  /**
   * Shift constrains a drag to one axis, the way a drawing program does: the
   * larger of the two movements decides whether the result is horizontal or
   * vertical, so "hold shift and drag sideways" gives an exact horizontal
   * line. Only the second anchor is snapped; the first stays where the drag
   * began.
   */
  function constrainAxis(a, b, shift) {
    if (!shift) return b;
    const dx = Math.abs(xFor(b.time) - xFor(a.time));
    const dy = Math.abs(yFor(b.price) - yFor(a.price));
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return b;
    return dx >= dy ? point(b.time, a.price) : point(a.time, b.price);
  }

  function onPointerMove(e) {
    if (!store.drag) {
      if (store.tool === 'cursor') updateHoverCursor(e);
      return;
    }
    const pt = eventPoint(e);
    if (!pt) return;
    const p = point(pt.time, pt.price);

    if (store.drag.mode === 'measure') {
      // Measure honours shift too, so a horizontal span reads the elapsed
      // time without a price change mixed in.
      store.measure.b = constrainAxis(store.measure.a, p, e.shiftKey);
      draw();
      return;
    }

    if (store.drag.mode === 'create') {
      const draft = store.draft;
      if (!draft) return;
      // One-anchor tools follow the pointer; two-anchor tools grow from the
      // point where the drag started.
      if (draft.type === 'hline' || draft.type === 'vline') draft.points = [p];
      else draft.points[1] = constrainAxis(draft.points[0], p, e.shiftKey);
      draw();
      return;
    }

    if (store.drag.mode === 'shape') {
      const sh = store.drag.shape;
      const part = store.drag.part;
      if (part === 'body') {
        const start = store.drag.start;
        if (!start) return;
        // Additive, so the shape follows the pointer exactly at any price
        // level (a ratio would accelerate near zero and stall at the top).
        let dTime = pt.time - start.time;
        let dPrice = p.price - start.price;
        // Shift while moving a shape locks the move to one axis.
        if (e.shiftKey) {
          if (Math.abs(dTime) * 60 >= Math.abs(dPrice)) dPrice = 0;
          else dTime = 0;
        }
        sh.points = sh.points.map((q) => point(q.time + dTime, q.price + dPrice));
        store.drag.start = pt;
      } else if (sh.type === 'rect') {
        moveCorner(sh, part, p);
      } else {
        // Dragging an endpoint of a trend line: shift snaps the line flat.
        const idx = Number(part);
        if (sh.points[idx]) {
          const other = sh.points[idx === 0 ? 1 : 0];
          sh.points[idx] = constrainAxis(other, p, e.shiftKey);
        }
      }
      draw();
    }
  }

  function moveCorner(sh, part, p) {
    const [a, b] = sh.points;
    if (part === 0) sh.points[0] = p;
    else if (part === 1) sh.points[1] = p;
    else if (part === 2) {
      a.price = p.price;
      b.time = p.time;
      sh.points = [a, b];
    } else if (part === 3) {
      a.time = p.time;
      b.price = p.price;
      sh.points = [a, b];
    }
  }

  function onPointerUp() {
    if (!store.drag) return;
    const mode = store.drag.mode;
    store.drag = null;

    if (mode === 'measure') {
      draw();
      // Leave the result on screen, but hand the chart back to the cursor so a
      // pan right after measuring works as expected.
      setTool('cursor');
      return;
    }

    if (mode === 'create') {
      const draft = store.draft;
      store.draft = null;
      const placed = draft && validShape(draft);
      if (placed) {
        store.shapes.push(draft);
        store.selectedId = draft.id;
        pushHistory();
        persist();
      }
      // One shape per tool activation; Alt keeps the tool.
      setTool('cursor', { keepSelection: true });
      if (!placed) draw();
      return;
    }

    if (mode === 'shape') {
      pushHistory();
      persist();
      draw();
    }
  }

  /* The pressure of a chart pan: LWC listens for mousedown/touchstart, which
     fire after pointerdown. Swallow them when a pointerdown was consumed. */
  function swallow(e) {
    if (!store.drag) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function updateHoverCursor(e) {
    const pt = eventPoint(e);
    if (!pt || !pt.inside) {
      setCursor('');
      return;
    }
    const hit = hitTest(pt.x, pt.y, plotRect());
    const next = !hit ? '' : hit.part === 'body' ? 'move' : 'nwse-resize';
    setCursor(next);
  }

  function setCursor(c) {
    if (store.cursor === c) return;
    store.cursor = c;
    const forced = store.tool === 'cursor' ? '' : 'crosshair';
    const value = forced || c;
    try {
      host.querySelectorAll('canvas').forEach((cv) => {
        cv.style.cursor = value || '';
      });
      host.style.cursor = value || '';
    } catch {
      /* no DOM (tests) */
    }
  }

  /* ── public API ──────────────────────────────────────────────────── */

  function setTool(name, { keepSelection = false } = {}) {
    const tool = DRAW_TOOLS.includes(name) ? name : 'cursor';
    store.tool = tool;
    store.drag = null;
    store.draft = null;
    if (tool === 'measure') store.measure = null;
    if (!keepSelection) store.selectedId = null;
    setCursor('');
    if (typeof onToolChange === 'function') onToolChange(tool);
    draw();
  }

  let onToolChange = null;

  function shapesFor(type) {
    return store.shapes.filter((s) => s.type === type);
  }

  function setShapes(list, { resetHistory = true } = {}) {
    store.shapes = (Array.isArray(list) ? list : []).filter(validShape).map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) }));
    if (resetHistory) {
      store.history = [JSON.stringify(store.shapes)];
      store.histIndex = 0;
    }
    store.selectedId = null;
    store.draft = null;
    draw();
  }

  function undo() {
    if (!canUndo()) return false;
    store.histIndex--;
    store.shapes = JSON.parse(store.history[store.histIndex]);
    store.selectedId = null;
    persist();
    draw();
    return true;
  }

  function redo() {
    if (!canRedo()) return false;
    store.histIndex++;
    store.shapes = JSON.parse(store.history[store.histIndex]);
    store.selectedId = null;
    persist();
    draw();
    return true;
  }

  function deleteSelected() {
    if (!store.selectedId) return false;
    const before = store.shapes.length;
    store.shapes = store.shapes.filter((s) => s.id !== store.selectedId);
    store.selectedId = null;
    if (store.shapes.length === before) return false;
    pushHistory();
    persist();
    draw();
    return true;
  }

  function clearAll() {
    if (!store.shapes.length) return false;
    store.shapes = [];
    store.selectedId = null;
    pushHistory();
    persist();
    draw();
    return true;
  }

  function copy() {
    const sel = store.shapes.filter((s) => s.id === store.selectedId);
    if (!sel.length) return false;
    store.clipboard = sel.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) }));
    return true;
  }

  function paste() {
    if (!store.clipboard.length) return false;
    // Offset by two bars and a hair in price so the copy is visible on top of
    // (not exactly under) the original.
    const shift = barStep(chartTimes()) * 2;
    const pasted = store.clipboard.map((s) => ({
      ...s,
      id: nextId(),
      points: s.points.map((p) => point(p.time + shift, p.price * 1.004)),
    }));
    store.shapes.push(...pasted);
    store.selectedId = pasted[pasted.length - 1].id;
    pushHistory();
    persist();
    draw();
    return true;
  }

  function selectNone() {
    if (!store.selectedId) return false;
    store.selectedId = null;
    draw();
    return true;
  }

  /** Escape: abandon the draft, the measure result, then the selection. */
  function cancel() {
    let changed = false;
    if (store.draft) {
      store.draft = null;
      store.drag = null;
      changed = true;
    }
    if (store.measure) {
      store.measure = null;
      changed = true;
    }
    if (store.tool !== 'cursor') {
      setTool('cursor');
      changed = true;
    }
    if (!changed && store.selectedId) {
      store.selectedId = null;
      changed = true;
      draw();
    }
    return changed;
  }

  function setHidden(hidden) {
    store.hidden = Boolean(hidden);
    draw();
    return store.hidden;
  }

  function toggleHidden() {
    return setHidden(!store.hidden);
  }

  function isHidden() {
    return store.hidden;
  }

  function setColor(color) {
    if (DRAW_COLORS.some((c) => c.value === color)) store.color = color;
    const sel = store.shapes.find((s) => s.id === store.selectedId);
    if (sel) {
      sel.color = store.color;
      pushHistory();
      persist();
      draw();
    }
    return store.color;
  }

  /**
   * Redraw when the chart moved. Called from a rAF loop; the signature makes
   * an idle chart cost two coordinate lookups per frame and no painting.
   */
  function tick() {
    // The shapes' ids only change when the list grows or shrinks: joining them
    // on every animation frame was a string allocation 60 times a second for a
    // value that was almost always identical.
    if (store.idSigLen !== store.shapes.length) {
      store.idSigLen = store.shapes.length;
      store.idSig = store.shapes.map((s) => s.id).join();
    }
    const ts = chart.timeScale();
    let sig;
    try {
      const r = ts.getVisibleLogicalRange();
      // The prices at two fixed pixel rows stand in for the price scale: if
      // autoscale moves, they move, and the overlay is repainted.
      const probeA = priceForY(0);
      const probeB = priceForY(60);
      sig =
        `${r ? `${r.from.toFixed(2)},${r.to.toFixed(2)}` : '-'}|${probeA}|${probeB}` +
        `|${host.clientWidth}x${host.clientHeight}|${window.devicePixelRatio || 1}` +
        `|${store.shapes.length}|${store.selectedId || ''}|${store.idSig}`;
    } catch {
      sig = 'err';
    }
    if (sig === store.lastSignature) return;
    store.lastSignature = sig;
    draw();
  }

  /* ── wiring ──────────────────────────────────────────────────────── */

  host.addEventListener('pointerdown', onPointerDown, true);
  host.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  host.addEventListener('mousedown', swallow, true);
  host.addEventListener('touchstart', swallow, { capture: true, passive: false });

  return {
    /* tools */
    setTool,
    getTool: () => store.tool,
    setColor,
    getColor: () => store.color,
    set onToolChange(fn) {
      onToolChange = fn;
    },
    set onHistory(fn) {
      onHistory = fn;
    },
    /* data */
    setShapes,
    getShapes: () => JSON.parse(snapshot()),
    shapesFor,
    /* history */
    undo,
    redo,
    canUndo,
    canRedo,
    /* editing */
    deleteSelected,
    clearAll,
    copy,
    paste,
    selectNone,
    cancel,
    hasSelection: () => Boolean(store.selectedId),
    /* visibility */
    setFocusHidden(hidden) {
      store.focusHidden = Boolean(hidden);
      draw();
    },
    isFocusHidden: () => store.focusHidden,
    toggleHidden,
    setHidden,
    isHidden,
    /* rendering */
    draw,
    tick,
    redraw: draw,
  };
}
