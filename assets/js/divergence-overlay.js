/**
 * Divergence boxes and on-pane labels.
 *
 * The RSI branch of v1.1 draws each divergence a third way besides the two
 * trendlines: a translucent box between the two fitted points, labelled with
 * the price move across the window, and a Bullish/Bearish label. Lightweight
 * Charts has no rectangle series, so this module paints them as a series
 * *primitive* (the v4 extension point) attached to an existing series.
 *
 * Coordinates are resolved at paint time from the chart's public API, which
 * keeps the boxes glued to the bars through pan, zoom, autoscale and resize
 * without any bookkeeping of our own.
 */

/** The label text for a divergence box: the percentage move, signed. */
export function boxLabel(sig) {
  const from = Number(sig.priceFrom);
  const to = Number(sig.priceTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) return '';
  const pct = ((to - from) / from) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

/** Label text drawn on the oscillator itself. */
export function markerLabel(sig) {
  return sig.kind === 'bull' ? 'Bullish' : 'Bearish';
}

const rgba = (hex, alpha) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  const n = m ? parseInt(m[1], 16) : 0x1e9bff;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};

/**
 * @param {object} p
 * @param {object} p.chart     the chart instance
 * @param {object} p.series    series whose price scale maps value -> y
 * @param {() => number} p.getScale        interface scale (text size)
 * @param {() => boolean} p.showBoxes      the Settings toggle
 * @param {() => boolean} p.showLabels     the Settings toggle
 * @param {'rsi'|'price'} p.mode           which pane this overlay lives on
 */
export function createDivergenceOverlay({ chart, series, getScale, showBoxes, showLabels, mode }) {
  let signals = [];
  let attached = false;

  const paneView = {
    update() {},
    renderer() {
      return {
        draw: (target) => {
          if (!signals.length) return;
          const boxes = showBoxes ? showBoxes() : true;
          const labels = showLabels ? showLabels() : true;
          if (!boxes && !(mode === 'rsi' && labels)) return;

          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hx = scope.horizontalPixelRatio;
            const vy = scope.verticalPixelRatio;
            const scale = typeof getScale === 'function' ? getScale() : 1;

            const xOf = (time) => {
              const x = chart.timeScale().timeToCoordinate(time);
              return Number.isFinite(x) ? x : null;
            };
            const yOf = (value) => {
              const y = series.priceToCoordinate(value);
              return Number.isFinite(y) ? y : null;
            };

            for (const sig of signals) {
              const bull = sig.kind === 'bull';
              const color = bull ? '#089981' : '#f23645';

              const from = mode === 'rsi' ? sig.from.rsi : sig.priceFrom;
              const to = mode === 'rsi' ? sig.to.rsi : sig.priceTo;
              const x1 = xOf(sig.from.time);
              const x2 = xOf(sig.to.time);
              const y1 = yOf(from);
              const y2 = yOf(to);
              if (x1 === null || x2 === null || y1 === null || y2 === null) continue;

              const left = Math.min(x1, x2);
              const right = Math.max(x1, x2);
              const top = Math.min(y1, y2);
              const bottom = Math.max(y1, y2);

              if (boxes) {
                ctx.fillStyle = rgba(color, 0.13);
                ctx.fillRect(left * hx, top * vy, (right - left) * hx, (bottom - top) * vy);
                ctx.strokeStyle = rgba(color, 0.4);
                ctx.lineWidth = Math.max(1, hx);
                ctx.strokeRect(left * hx + 0.5, top * vy + 0.5, (right - left) * hx, (bottom - top) * vy);
              }

              if (labels) {
                const text = mode === 'rsi' ? markerLabel(sig) : boxLabel(sig);
                if (!text) continue;
                const fontPx = Math.round((mode === 'rsi' ? 10 : 9.5) * scale);
                ctx.font = `600 ${Math.max(8, Math.round(fontPx * hx))}px ui-monospace, "Cascadia Mono", monospace`;
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                const pad = 3 * hx;
                const tw = ctx.measureText(text).width;
                const th = (fontPx + 5) * vy;
                // Sit the label just inside the top-left corner of the box.
                const lx = left * hx + pad;
                const ly = top * vy + th / 2;
                ctx.fillStyle = rgba(color, 0.9);
                ctx.fillRect(lx - pad, top * vy, tw + pad * 2, th);
                ctx.fillStyle = '#ffffff';
                ctx.fillText(text, lx, ly);
              }
            }
          });
        },
      };
    },
  };

  const primitive = {
    attached(param) {
      attached = true;
      void param;
    },
    detached() {
      attached = false;
    },
    updateAllViews() {},
    paneViews() {
      return [paneView];
    },
  };

  const canAttach = () => typeof series.attachPrimitive === 'function';

  function attach() {
    if (canAttach() && !attached) series.attachPrimitive(primitive);
  }

  function setSignals(list) {
    signals = Array.isArray(list) ? list.filter((s) => s && s.from && s.to) : [];
    attach();
    if (canAttach()) {
      try {
        chart.timeScale().applyOptions({});
      } catch {
        /* repaint happens with the next chart frame */
      }
    }
  }

  function setVisible(visible) {
    if (canAttach() && !visible && attached) series.detachPrimitive(primitive);
    if (canAttach() && visible && !attached) attach();
  }

  return { setSignals, setVisible, isAttached: () => attached };
}
