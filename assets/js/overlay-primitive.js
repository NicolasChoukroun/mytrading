/**
 * Declarative pane overlay.
 *
 * The indicator engines draw things the chart library has no series for:
 * filled channel bands (the trendbox), filled oscillator bodies,
 * boxes with a centred label (trade boxes, the uptrend box) and a per-bar pane
 * background wash. All of them are
 * a handful of shapes in time/price space, so this module draws them as a
 * series *primitive* — the same v4 extension point the divergence boxes use.
 *
 * The caller supplies `getLayers()` returning plain descriptors; this module
 * owns only projection and painting, so the indicator modules stay readable:
 *
 *   { kind: 'box',    t1, t2, v1, v2, fill, border, label, labelBg, labelInk }
 *   { kind: 'fill',   points: [{ time, value }], base, color }   // to a flat value
 *   { kind: 'band',   upper: [...], lower: [...], color }        // between two curves
 *   { kind: 'layer',  upper: [...], lower: [...], color }        // same, for channel fills
 *   { kind: 'line',   points: [...], color, width, dash }
 *   { kind: 'dot',    time, edge: 'top'|'bottom', color, r, rail }  // pinned to a pane edge
 *   { kind: 'vband',  t1, t2, color }                            // full-height bar wash
 *
 * Points are { time, value }; times are bar timestamps, so everything stays
 * glued to the bars through pan, zoom, autoscale and resize.
 */

const NUM = Number.isFinite;

export function createPaneOverlay({ chart, series, getLayers, getScale }) {
  let requestUpdate = null;
  let attached = false;
  // Focus mode detaches the primitive; redraw() must not quietly re-attach it.
  let visible = true;

  const xOf = (time) => {
    try {
      const x = chart.timeScale().timeToCoordinate(time);
      return NUM(x) ? x : null;
    } catch {
      return null;
    }
  };
  const yOf = (value) => {
    try {
      const y = series.priceToCoordinate(value);
      return NUM(y) ? y : null;
    } catch {
      return null;
    }
  };

  function plotRect() {
    let right = 1e6;
    let bottom = 1e6;
    try {
      const w = chart.priceScale('right').width();
      if (NUM(w) && w > 0) {
        const size = chart.timeScale().width();
        if (NUM(size) && size > 0) right = size;
      }
      const h = chart.timeScale().height();
      if (NUM(h) && h > 0) bottom = chart.priceScale('right').height();
    } catch {
      /* layout not ready */
    }
    return { left: 0, top: 0, right, bottom };
  }

  const paneView = {
    update() {},
    renderer() {
      return {
        draw: (target) => {
          const layers = getLayers ? getLayers() : [];
          if (!layers || !layers.length) return;
          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hx = scope.horizontalPixelRatio;
            const vy = scope.verticalPixelRatio;
            const w = scope.mediaSize.width;
            const h = scope.mediaSize.height;
            const scale = typeof getScale === 'function' ? getScale() : 1;

            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, w * hx, h * vy);
            ctx.clip();

            for (const L of layers) {
              if (!L) continue;
              if (L.kind === 'vband') {
                const x1 = xOf(L.t1);
                const x2 = xOf(L.t2);
                if (x1 === null || x2 === null) continue;
                ctx.fillStyle = L.color;
                ctx.fillRect(x1 * hx, 0, Math.max(1, (x2 - x1) * hx), h * vy);
                continue;
              }

              if (L.kind === 'dot') {
                // A marker pinned to a pane edge, not to a price: the MTF MACD
                // threshold plots read as a rail along the top and bottom of
                // the chart instead of a cloud of dots around the candles.
                const x = xOf(L.time);
                if (x === null) continue;
                const scaleDpi = typeof getScale === 'function' ? getScale() : 1;
                const r = Math.max(1.5, (L.r || 2.6) * scaleDpi);
                // `rail` counts inward from the chosen edge, so two rails can
                // share the top of a pane without overlapping.
                const pad = r + 3 * scaleDpi + (L.rail || 0) * (r * 2 + 5 * scaleDpi);
                const y = (L.edge === 'bottom' ? h - pad : pad) * vy;
                ctx.beginPath();
                ctx.arc(x * hx, y, r * Math.min(hx, vy), 0, Math.PI * 2);
                ctx.fillStyle = L.color;
                ctx.fill();
                // A dark ring keeps a bright dot legible over a candle wick or
                // a volume bar at the same x.
                ctx.lineWidth = Math.max(1, 0.8 * Math.min(hx, vy));
                ctx.strokeStyle = 'rgba(0,0,0,0.55)';
                ctx.stroke();
                continue;
              }

              if (L.kind === 'box') {
                const x1 = xOf(L.t1);
                const x2 = xOf(L.t2 ?? L.t1);
                const y1 = yOf(L.v1);
                const y2 = yOf(L.v2 ?? L.v1);
                if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
                const left = Math.min(x1, x2) * hx;
                const right = Math.max(x1, x2) * hx;
                const top = Math.min(y1, y2) * vy;
                const bot = Math.max(y1, y2) * vy;
                if (L.fill) {
                  ctx.fillStyle = L.fill;
                  ctx.fillRect(left, top, Math.max(1, right - left), Math.max(1, bot - top));
                }
                if (L.border) {
                  ctx.strokeStyle = L.border;
                  ctx.lineWidth = Math.max(1, hx);
                  ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, right - left), Math.max(1, bot - top));
                }
                if (L.label) {
                  const px = Math.max(8, Math.round(10 * scale * hx));
                  ctx.font = `600 ${px}px ui-monospace, "Cascadia Mono", monospace`;
                  ctx.textAlign = 'center';
                  ctx.textBaseline = 'middle';
                  const tw = ctx.measureText(L.label).width;
                  const cx = (left + right) / 2;
                  const cy = L.labelY === 'top' ? top + px : (top + bot) / 2;
                  ctx.fillStyle = L.labelBg || 'rgba(0,0,0,0.6)';
                  ctx.fillRect(cx - tw / 2 - px * 0.35, cy - px * 0.75, tw + px * 0.7, px * 1.5);
                  ctx.fillStyle = L.labelInk || '#ffffff';
                  ctx.fillText(L.label, cx, cy);
                }
                continue;
              }

              if (L.kind === 'fill' || L.kind === 'band' || L.kind === 'layer' || L.kind === 'line') {
                const upper = L.kind === 'fill' ? L.points : L.upper;
                const lower = L.kind === 'fill' ? null : L.lower;
                if (!upper || !upper.length) continue;

                const path = (pts, reverse, flat) => {
                  let started = false;
                  for (let i = reverse ? pts.length - 1 : 0; reverse ? i >= 0 : i < pts.length; i += reverse ? -1 : 1) {
                    const p = pts[i];
                    const x = xOf(p.time);
                    const y = yOf(flat !== undefined ? flat : p.value);
                    if (x === null || y === null) continue;
                    if (!started) {
                      ctx.moveTo(x * hx, y * vy);
                      started = true;
                    } else {
                      ctx.lineTo(x * hx, y * vy);
                    }
                  }
                  return started;
                };

                if (L.kind === 'fill') {
                  ctx.beginPath();
                  if (!path(upper, false, undefined)) continue;
                  path(upper, true, L.base ?? 0);
                  ctx.closePath();
                  ctx.fillStyle = L.color;
                  ctx.fill();
                  continue;
                }

                if (L.kind === 'band' || L.kind === 'layer') {
                  if (!lower || !lower.length) continue;
                  ctx.beginPath();
                  if (!path(upper, false, undefined)) continue;
                  path(lower, true, undefined);
                  ctx.closePath();
                  ctx.fillStyle = L.color;
                  ctx.fill();
                  continue;
                }

                ctx.beginPath();
                if (!path(upper, false, undefined)) continue;
                ctx.strokeStyle = L.color;
                ctx.lineWidth = Math.max(1, (L.width || 1) * Math.min(hx, vy));
                ctx.setLineDash(L.dash ? [4 * hx, 3 * hx] : []);
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }

            ctx.restore();
          });
        },
      };
    },
  };

  const primitive = {
    attached(param) {
      attached = true;
      requestUpdate = param && param.requestUpdate ? param.requestUpdate : null;
    },
    detached() {
      attached = false;
      requestUpdate = null;
    },
    updateAllViews() {},
    paneViews() {
      return [paneView];
    },
  };

  const canAttach = () => typeof series.attachPrimitive === 'function';

  function attach() {
    if (canAttach() && visible && !attached) series.attachPrimitive(primitive);
  }

  /** Repaint after the layers changed. */
  function redraw() {
    attach();
    if (typeof requestUpdate === 'function') requestUpdate();
  }

  /** Detach (hide every layer) without losing the layer array, for focus mode. */
  function setVisible(next) {
    visible = Boolean(next);
    if (canAttach() && !visible && attached) series.detachPrimitive(primitive);
    if (canAttach() && visible && !attached) attach();
    if (visible) redraw();
  }

  return { redraw, setVisible, isAttached: () => attached };
}
