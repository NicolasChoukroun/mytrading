/**
 * Boots the real app.js (ES modules) against a DOM stub and live OKX data.
 * Run: node tests/dom-smoke.mjs
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

console.log('booting app.js with a stubbed DOM…');
const { q, seriesList, rootVars } = installStubs();
await import('../assets/js/app.js');

const nv = await waitForApp();
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
};

check('app exposes debug surface', Boolean(nv));
if (nv) {
  /* ── Per-visitor profile ─────────────────────────────────────── */
  const activeId = nv.profiles.activeId();
  check('a visitor gets a profile at boot', nv.profiles.list().length === 1 && nv.profiles.active().name === 'Guest', nv.profiles.active().name);
  check('the profile id is carried in a cookie', String(document.cookie).includes(`nv_profile=${activeId}`), String(document.cookie));
  check('the state key is namespaced by the profile', nv.profiles.storageKey() === `nv.u.${activeId}.state.v4`, nv.profiles.storageKey());
  nv.setLanguage('fr');
  check('saving writes under that key, not a global one', Boolean(localStorage.getItem(`nv.u.${activeId}.state.v4`)) && localStorage.getItem('nv.state.v3') === null);
  nv.setLanguage('en');
  check('the profile chip names the visitor', q('#profile-name').textContent === 'Guest', q('#profile-name').textContent);

  /* ── Skins ───────────────────────────────────────────────────── */
  const root = document.documentElement;
  const menuRows = (q('#skin-menu').innerHTML.match(/data-skin="/g) || []).length;
  check('the picker lists every skin, including Nikkomander’s', menuRows >= 19, `${menuRows} rows`);

  nv.setSkin('terminal');
  check('a Nikkomander skin becomes the active one', root.getAttribute('data-skin') === 'terminal' && nv.state.skin === 'terminal');
  check('its brightness reaches the document too', root.getAttribute('data-theme') === 'dark', root.getAttribute('data-theme'));
  check('the chip names it', q('#skin-name').textContent === 'Phosphor', q('#skin-name').textContent);

  // The sun/moon button flips brightness from *any* skin (the old code assumed
  // one of the two Nikkoid finishes and did nothing on Iceland / Tropical).
  nv.setSkin('iceland');
  q('#daynight-btn').dispatch('click', {});
  check('sun/moon flips a light Nikkomander skin to dark', root.getAttribute('data-skin') === 'nikkoid' && nv.state.skin === 'nikkoid', String(nv.state.skin));
  q('#daynight-btn').dispatch('click', {});
  check('and back to the bright finish', nv.state.skin === 'nikkoid-light', String(nv.state.skin));

  // Leave the default as the rest of the suite expects it.
  nv.setSkin('nikkoid');

  check('candles loaded', nv.state.candles.length > 500, `${nv.state.candles.length} bars`);
  check('higher timeframes loaded', Object.keys(nv.state.htf || {}).length >= 2, Object.keys(nv.state.htf || {}).join(','));
  check('MACD model built', Boolean(nv.model) && nv.model.hist.length === nv.state.candles.length);
  check('momentum model built', Boolean(nv.momModel) && nv.momModel.kHybrid.length === nv.state.candles.length);
  check('regime radar model built', Boolean(nv.regimeModel) && nv.regimeModel.adx.length === nv.state.candles.length && nv.regimeModel.runs.length > 0);
  check('divergence model built', Boolean(nv.divModel) && nv.divModel.rsi.length === nv.state.candles.length);
  check('stochastic RSI present', nv.divModel && nv.divModel.stochK.filter(Number.isFinite).length > 300);
  check('divergence pane has four charts', Object.keys(nv.charts || {}).length === 4);
  const wanted = Math.min(8, nv.divModel.signals.length);
  const divLines = seriesList.filter((s) => s._chart === 3 && s.kind === 'line' && s.data.length === 2);
  check('divergence trend lines drawn in panel 4', divLines.length === wanted, `${divLines.length} lines for ${nv.divModel.signals.length} signals`);
  const priceDivLines = seriesList.filter((s) => s._chart === 0 && s.kind === 'line' && s.data.length === 2);
  check('divergence lines drawn on the price pane', priceDivLines.length === wanted, `${priceDivLines.length} price overlays`);
  // Both divergence projections are solid lines; the price one used to be
  // dashed and read as a dotted rule rather than the measured move.
  check('divergence projections are solid, not dashed', divLines.every((s) => s.options.lineStyle === undefined || s.options.lineStyle === 0) && priceDivLines.every((s) => s.options.lineStyle === 0));
  // The price projection is deliberately the mirror of the RSI line: a bullish
  // divergence is green on the RSI and red on the price, and vice versa.
  check('the price projection keeps its mirror colour', priceDivLines.length > 0 && priceDivLines.every((s, i) => {
    const rsi = divLines[i];
    if (!rsi || !['#ff0000', '#00ff00'].includes(s.options.color)) return false;
    return s.options.color !== rsi.options.color;
  }));
  check('momentum heat colours present', nv.momModel && nv.momModel.heatColors.filter(Boolean).length > 100);
  check('price overlays computed', nv.momModel && nv.momModel.emas.e200.filter(Number.isFinite).length > 300);

  const candleSeries = seriesList.find((s) => s.kind === 'candle');
  const lineSeriesData = seriesList.filter((s) => s.kind === 'line' && s.data.length > 100);
  check('candle series filled', candleSeries && candleSeries.data.length > 500, `${candleSeries ? candleSeries.data.length : 0} points`);
  check('line series filled', lineSeriesData.length >= 3, `${lineSeriesData.length} series with data`);

  /* A line series with a whitespace point BETWEEN two values is drawn as a
     straight chord across it by the chart library (verified against the
     vendored build), so the line neither breaks nor disappears — it just
     flattens across the hole. Splitting a two-coloured line at zero into a
     positive series and a negative series therefore makes the line look like
     it never goes negative. Guard the whole class, not just the one series. */
  const bridged = [];
  for (const s of seriesList) {
    if (s.kind !== 'line') continue;
    let seenValue = false;
    let inGap = false;
    for (const d of s.data) {
      const has = Number.isFinite(d && d.value);
      if (has && seenValue && inGap) {
        bridged.push(`${s.options.color} (chart ${s._chart})`);
        break;
      }
      if (has) { seenValue = true; inGap = false; }
      else if (seenValue) inGap = true;
    }
  }
  check('no line series bridges a whitespace gap', bridged.length === 0, bridged.join(', '));

  // The EMA of the histogram is one series carrying both signs.
  const emaSeries = seriesList.filter((s) => s._chart === 1 && s.kind === 'line' && s.options.lineWidth === 3);
  const emaVals = emaSeries.length ? emaSeries[0].data.filter((d) => Number.isFinite(d.value)).map((d) => d.value) : [];
  check('EMA of histogram is a single series', emaSeries.length === 1, `${emaSeries.length} series`);
  check('EMA goes negative on the same line', emaVals.some((v) => v < 0) && emaVals.some((v) => v > 0), `min ${Math.min(...emaVals).toFixed(1)}`);
  check('EMA points carry their own colour', emaSeries.length > 0 && emaSeries[0].data.filter((d) => Number.isFinite(d.value)).every((d) => Boolean(d.color)));
  check('histogram series filled', seriesList.some((s) => s.kind === 'histogram' && s.data.length > 400));
  check('area series filled', seriesList.some((s) => s.kind === 'area' && s.data.length > 300));
  check('price markers drawn', candleSeries && Array.isArray(candleSeries.markers), `${candleSeries && candleSeries.markers ? candleSeries.markers.length : 0} markers`);

  // The MTF MACD threshold plots are per-bar dots on two rails at the top of
  // the price pane (they used to be squares, then free-floating dots).
  const thrBars = [...nv.model.threshold.buy, ...nv.model.threshold.sell].filter((v) => Number.isFinite(v)).length;
  const dots = () => nv.edgeLayers.filter((l) => l.kind === 'dot');

  // One Settings switch owns the whole MTF signal: the "MTF Bull" / "MTF Bear"
  // text markers and the two dot rails are the same threshold crossing drawn
  // twice. **It is off by default** (Nicol, 2026-11-28) — the labels sit over
  // the candles. So the resting state has neither, and the switch adds both.
  const mtfLabels = (list) => (list || []).filter((m) => /^MTF /.test(m.text || ''));
  check('MTF markers are off by default', nv.state.settings.showMtfMarkers === false);
  check('nothing MTF is drawn at rest', dots().length === 0 && mtfLabels(candleSeries.markers).length === 0);
  check('the threshold data is still computed', thrBars > 0, `${thrBars} marks`);

  nv.state.settings.showMtfMarkers = true;
  nv.renderAll();
  check('threshold plots are edge dots, not markers', dots().length > 0 && !(candleSeries.markers || []).some((m) => m.size === 1 && !m.text));
  check('every dot sits at the top of the pane', dots().every((d) => d.edge === 'top'));
  check('buys and sells use separate rails so they do not overlap', dots().some((d) => d.id === 'thr-buy' && !d.rail) && dots().some((d) => d.id === 'thr-sell' && d.rail === 1));
  const labelsOn = mtfLabels(candleSeries.markers).length;
  check('turning the switch on draws the Bull / Bear labels', labelsOn > 0, `${labelsOn} labels`);

  nv.state.settings.showMtfMarkers = false;
  nv.renderAll();
  check('the MTF switch clears the rails', dots().length === 0);
  check('the MTF switch clears the text labels', mtfLabels(candleSeries.markers).length === 0, `${labelsOn} before`);

  // A saved watchlist from an older build carries provider codes the free plan
  // refuses; the migration has to re-point it or the row stays blank forever.
  check('an index name files under its ETF', nv.resolveAlias('spx') === 'SPY' && nv.resolveAlias('DXY') === 'UUP' && nv.resolveAlias('SILVER') === 'SLV' && nv.resolveAlias('TSLA') === 'TSLA');
  const migrated = nv.migrateWatchlist([
    { symbol: 'SILVER', kind: 'commodity', td: 'GLD' },
    { symbol: 'SPX', kind: 'stock', td: 'SPX' },
    { symbol: 'BTC/USDT', kind: 'crypto' },
    { symbol: 'SPY', kind: 'stock' },
  ]);
  check('a stale watchlist is re-pointed at working symbols', migrated.map((w) => w.td).join(',') === 'SLV,SPY,BTC/USDT', migrated.map((w) => `${w.symbol}:${w.td}`).join(' '));
  check('the duplicate left by an alias is merged', migrated.length === 3);
  check('every default markets row carries a provider symbol', nv.state.watchlist.filter((w) => w.kind !== 'crypto').every((w) => w.td && w.name));

  // The free plan charges one credit per symbol and allows eight a minute, so a
  // cycle must never ask for more — and must rotate, or the tail of the list
  // stays blank forever.
  const fake = Array.from({ length: 12 }, (_, i) => ({ symbol: `F${i}`, td: `F${i}`, kind: 'stock' }));
  const fresh = nv.quoteBatch(fake, 'F9');
  check('a quote cycle asks for eight symbols at most', fresh.length === 8, `${fresh.length}`);
  check('the chart symbol always takes a slot', fresh[0] === 'F9', fresh.join(','));
  const now = Date.now();
  for (let i = 0; i < 8; i++) nv.quotes.set(`F${i}`, { quote: { last: 1 }, at: now });
  const rotated = nv.quoteBatch(fake, null);
  check('never-quoted symbols are served before recently quoted ones', rotated.slice(0, 4).join(',') === 'F8,F9,F10,F11', rotated.join(','));
  check('the rotation still fills the batch', rotated.length === 8);

  /* ── Language ───────────────────────────────────────────────── */
  check('eleven languages are offered', nv.languages ? nv.languages.length === 11 : true);
  nv.setLanguage('fr', { persist: false });
  check('switching language sticks', nv.language === 'fr');
  nv.setLanguage('ar', { persist: false });
  check('Arabic switches the document to RTL', globalThis.document.documentElement.getAttribute('dir') === 'rtl' && globalThis.document.documentElement.getAttribute('lang') === 'ar');
  nv.setLanguage('en', { persist: false });
  check('English restores LTR', globalThis.document.documentElement.getAttribute('dir') === 'ltr');

  /* ── Resizable / foldable workspace ─────────────────────────── */
  const tpl = nv.layout.rows();
  check('grid template has four weighted panes', (tpl.match(/fr\)/g) || []).length === 4, tpl);
  check('the retired source pane is not in the layout', nv.layout.state.folded.scripts === undefined && !/scripts/.test(tpl));
  nv.layout.togglePanel('macd');
  check('folding an indicator pane pins its row to the header', nv.layout.state.folded.macd === true && /var\(--pane-head-h\)/.test(nv.layout.rows()) && q('#pane-macd').classList.contains('is-folded'));
  nv.layout.togglePanel('macd');
  check('unfolding restores the weight', nv.layout.state.folded.macd === false && (nv.layout.rows().match(/fr\)/g) || []).length === 4);

  /* ── Focus mode ─────────────────────────────────────────────── */
  check('focus mode starts off', nv.isFocus() === false && q('#focus-btn').getAttribute('aria-pressed') === 'false');
  nv.toggleFocus();
  // Only series still attached to the chart: re-renders (language switches,
  // divergence rebuilds) remove and re-add series, and the stub keeps the
  // removed ones in its flat list.
  const paneLines = seriesList.filter((s) => s._chart === 0 && nv.charts.price.series.includes(s) && s.kind === 'line' && (s.options.lineWidth === 1 || s.options.lineWidth === 2));
  const stillVisible = paneLines.filter((s) => s.options.visible !== false);
  check('focus hides the price-pane series', nv.isFocus() === true && paneLines.length > 4 && stillVisible.length === 0, `${paneLines.length} lines, ${stillVisible.length} still visible`);
  check('focus clears the markers', (candleSeries.markers || []).length === 0);
  check('focus hides the drawings without forgetting them', nv.drawings.isFocusHidden() === true && nv.drawings.isHidden() === false);
  check('this is a view state, not a settings edit', nv.state.settings.enableSupertrend === true && nv.state.settings.enableVolumeProfile === true);
  check('the button reports the mode', q('#focus-btn').getAttribute('aria-pressed') === 'true');
  nv.toggleFocus();
  check('leaving focus restores the overlays and markers', nv.isFocus() === false && paneLines.every((s) => s.options.visible === true) && (candleSeries.markers || []).length > 0 && nv.drawings.isFocusHidden() === false);

  /* ── VWAP ───────────────────────────────────────────────────── */
  const vwap = nv.series.vwap;
  check('VWAP is on by default (session anchor)', nv.state.settings.vwapMode === 'session' && vwap.data.length > 0, `${vwap.data.length} points`);
  check('VWAP only draws the tail', vwap.data.length <= nv.state.settings.vwapPeriod);
  check('VWAP points carry their own colours', vwap.data.some((p) => p.color === '#42bda8') || vwap.data.some((p) => p.color === '#ffb950'));
  nv.state.settings.vwapMode = 'none';
  nv.renderAll();
  check('None clears the VWAP', vwap.data.length === 0);
  nv.state.settings.vwapMode = 'week';
  nv.renderAll();
  const weekly = vwap.data.length;
  check('VWAP 2 draws the weekly anchor', weekly > 0);
  nv.state.settings.vwapMode = 'session';
  nv.renderAll();

  /* ── User guide ─────────────────────────────────────────────── */
  // The DOM stub has no markup, so this covers the wiring only; the content
  // and the image files are checked statically in tests/guide.test.mjs.
  nv.openGuide();
  check('the Guide button opens the manual', q('#guide-dialog').hidden === false && q('#guide-btn').getAttribute('aria-expanded') === 'true');
  nv.closeGuide();
  check('the guide closes again', q('#guide-dialog').hidden === true && q('#guide-btn').getAttribute('aria-expanded') === 'false');

  /* ── SuperTrend on the price pane ────────────────────────────── */
  const stLayers = () => nv.layers.price.filter((l) => typeof l.id === 'string' && l.id.startsWith('st-'));
  check('supertrend is computed by default', Boolean(nv.stModel) && nv.stModel.line.some(Number.isFinite));
  check('the stop line is drawn in both colours', stLayers().some((l) => l.id === 'st-long') && stLayers().some((l) => l.id === 'st-short'));
  check('the stop line is broken at each flip', stLayers().filter((l) => l.kind === 'line').length > 2, `${stLayers().filter((l) => l.kind === 'line').length} runs`);
  check('the state fill covers both sides', stLayers().some((l) => l.id === 'st-fill-long') && stLayers().some((l) => l.id === 'st-fill-short'));
  // The chip is the visible answer to "is SuperTrend on, and where is it?".
  const chip = q('#st-chip');
  check('the header chip names the SuperTrend', chip.hidden === false && /ST/.test(chip.innerHTML) && /[▲▼]/.test(chip.innerHTML), chip.innerHTML);
  check('the chip carries the live stop level', /\d/.test(chip.innerHTML));
  check('the chip follows the direction', chip.classList.contains('is-up') || chip.classList.contains('is-down'));

  check('flips carry Buy / Sell labels', (candleSeries.markers || []).some((m) => m.text === 'Buy') && (candleSeries.markers || []).some((m) => m.text === 'Sell'));

  check('the stop is green long / red short', stLayers().some((l) => l.id === 'st-long' && l.color === '#00c853') && stLayers().some((l) => l.id === 'st-short' && l.color === '#ff3b30'));

  /* The pulse swaps the marker colour, which drives the arrow and its text. */
  const buyColour = () => (candleSeries.markers || []).find((m) => m.text === 'Buy')?.color;
  nv.state.settings.stBlink = false;
  nv.renderAll();
  const steady = buyColour();
  nv.state.settings.stBlink = true;
  nv.renderAll();
  const phaseA = buyColour();
  nv.blink();
  const phaseB = buyColour();
  check('the Buy label and its arrow blink', Boolean(phaseA && phaseB && phaseA !== phaseB), `${phaseA} → ${phaseB}`);

  nv.state.settings.stBlink = false;
  nv.blink();
  check('the blink switch leaves the label steady', buyColour() === steady);
  nv.state.settings.stBlink = true;
  nv.renderAll();

  nv.state.settings.stHighlight = false;
  nv.renderAll();
  check('turning the fill off leaves the stop line', stLayers().some((l) => l.kind === 'line') && !stLayers().some((l) => l.kind === 'band'));

  nv.state.settings.enableSupertrend = false;
  nv.renderAll();
  check('the Settings switch removes the overlay entirely', nv.stModel === null && stLayers().length === 0 && q('#st-chip').hidden === true);
  nv.state.settings.enableSupertrend = true;
  nv.state.settings.stHighlight = true;
  nv.renderAll();

  nv.layout.reset();
  check('reset restores the default proportions', nv.layout.state.rows.price === 1.5 && nv.layout.state.rail === 302);

  /* ── Drawing tools, through real pointer events ──────────────── */
  const host = q('#chart-price');
  const draw = nv.drawings;
  // Stub scales: logical = (x-50)/10, price = (300-y)/0.5, so these land on
  // bars 10 and 22 at prices 100 and 150.
  const drag = (x1, y1, x2, y2) => {
    host.dispatch('pointerdown', { clientX: x1, clientY: y1, button: 0, pointerId: 1 });
    host.dispatch('pointermove', { clientX: x2, clientY: y2, pointerId: 1 });
    globalThis.window.dispatch('pointerup', { pointerId: 1 });
  };

  draw.setTool('trend');
  check('a tool can be armed', draw.getTool() === 'trend');
  drag(150, 250, 250, 200);
  check('the trend line was created', draw.getShapes().length === 1 && draw.getShapes()[0].type === 'trend', JSON.stringify(draw.getShapes()[0] || null));
  const trend = draw.getShapes()[0] || {};
  check('the endpoints are stored in bar time and price', Number.isFinite(trend.points?.[0]?.time) && Number.isFinite(trend.points?.[0]?.price), JSON.stringify(trend.points));
  check('drawings persist per symbol and timeframe', (nv.drawingStore['BTC/USDT|4h'] || []).length === 1);
  check('the tool returns to the cursor after one shape', draw.getTool() === 'cursor');

  check('undo removes the shape', draw.undo() && draw.getShapes().length === 0);
  check('redo restores it', draw.redo() && draw.getShapes().length === 1);

  draw.setTool('hline');
  drag(400, 260, 420, 260);
  check('a horizontal line is created at the pointer price', draw.getShapes().some((s) => s.type === 'hline' && Math.abs(s.points[0].price - 80) < 0.01), JSON.stringify(draw.getShapes().map((s) => s.type)));

  draw.setTool('measure');
  drag(150, 300, 350, 200);
  check('measure returns to the cursor when the drag ends', draw.getTool() === 'cursor');
  check('measuring does not create a shape', draw.getShapes().length === 2);

  // Shift constrains a drag to one axis: a sideways-plus-jitter drag becomes
  // an exact horizontal line, and a mostly-vertical one an exact vertical.
  draw.setShapes([]);
  draw.setTool('trend');
  host.dispatch('pointerdown', { clientX: 150, clientY: 250, button: 0, pointerId: 1 });
  host.dispatch('pointermove', { clientX: 350, clientY: 262, pointerId: 1, shiftKey: true });
  globalThis.window.dispatch('pointerup', { pointerId: 1 });
  const flat = draw.getShapes()[0];
  check('shift drag makes a perfectly horizontal line', flat && flat.points[0].price === flat.points[1].price, JSON.stringify(flat && flat.points));
  check('the constrained line still spans the drag in time', flat && flat.points[1].time > flat.points[0].time);

  draw.setTool('trend');
  host.dispatch('pointerdown', { clientX: 200, clientY: 300, button: 0, pointerId: 1 });
  host.dispatch('pointermove', { clientX: 212, clientY: 150, pointerId: 1, shiftKey: true });
  globalThis.window.dispatch('pointerup', { pointerId: 1 });
  const steep = draw.getShapes()[1];
  check('a mostly-vertical shift drag snaps vertical', steep && steep.points[0].time === steep.points[1].time, JSON.stringify(steep && steep.points));

  // Without shift the line keeps both components.
  draw.setTool('trend');
  host.dispatch('pointerdown', { clientX: 150, clientY: 250, button: 0, pointerId: 1 });
  host.dispatch('pointermove', { clientX: 350, clientY: 262, pointerId: 1 });
  globalThis.window.dispatch('pointerup', { pointerId: 1 });
  const free = draw.getShapes()[2];
  check('without shift the drag is unconstrained', free && free.points[0].price !== free.points[1].price);

  // Back to the two shapes the selection / delete checks below were written
  // against: a trend line to select, plus a horizontal line to leave behind.
  draw.clearAll();
  draw.setTool('trend');
  drag(150, 250, 250, 200);
  draw.setTool('hline');
  drag(400, 260, 420, 260);
  check('the two shapes are restored for the selection checks', draw.getShapes().length === 2);

  check('a shape can be selected by clicking it', (() => {
    draw.setTool('cursor');
    host.dispatch('pointerdown', { clientX: 200, clientY: 225, button: 0, pointerId: 1 }); // on the trend line
    globalThis.window.dispatch('pointerup', { pointerId: 1 });
    return draw.hasSelection();
  })());
  check('delete removes the selected shape', draw.deleteSelected() && draw.getShapes().length === 1);
  check('hiding drawings leaves them in the model', draw.toggleHidden() === true && draw.getShapes().length === 1);
  draw.setHidden(false);

  check('clear removes every drawing from the model', draw.clearAll() && draw.getShapes().length === 0);
  check('clear also drops the saved view', !nv.drawingStore['BTC/USDT|4h']);

  /* ── Feature parity with the original indicator set ──────────── */
  check('MACD: entry/exit state machine ran', nv.model.entries.length >= 0 && nv.model.exits.length >= 0);
  check('MACD: trade boxes carry a percentage', nv.model.tradeBoxes.every((b) => Number.isFinite(b.pct)));
  check('MACD: uptrend boxes track EMA crosses', nv.model.upBoxes.every((b) => nv.model.emaCrossUp.includes(b.from)));
  check('MACD: threshold plots sit beyond the bar', (() => {
    for (let i = 0; i < nv.state.candles.length; i++) {
      if (Number.isFinite(nv.model.threshold.buy[i]) && nv.model.threshold.buy[i] <= nv.state.candles[i].high) return false;
    }
    return true;
  })());
  check('MACD: trendbox channel is built', (() => {
    const tb = nv.model.trendbox;
    const i = nv.state.candles.length - 1;
    return Number.isFinite(tb.trend[i]) && tb.upper[i] > tb.trend[i] && tb.trend[i] > tb.lower[i];
  })());
  check('MACD: range oscillator coloured by the heat map', new Set(nv.model.oscColor.filter(Boolean)).size > 5);
  check('MACD: 15m series is loaded for the background', Boolean(nv.state.htf['15m']));

  // Settings defaults follow the indicators: trendbox and range oscillator off,
  // background on, 15m off, boxes on.
  const st = nv.state.settings;
  check('indicator defaults: trendbox off', st.enableTrendbox === false);
  check('indicator defaults: range oscillator off', st.enableRangeOsc === false);
  check('indicator defaults: 15m background off, background on', st.enable15m === false && st.enableBackground === true);
  check('indicator defaults: draw buy box on', st.drawBuyBox === true);

  // Switching the trendbox on draws its channel; the oscillator appears too.
  nv.state.settings.enableTrendbox = true;
  nv.state.settings.enableRangeOsc = true;
  nv.renderAll();
  const layers = nv.layers;
  check('trendbox draws a channel band on the price pane', layers.price.some((l) => l.kind === 'band'));
  check('range oscillator draws a body fill', layers.macd.some((l) => l.kind === 'fill'));
  check('oscillator line is hidden when switched off', (() => {
    nv.state.settings.enableRangeOsc = false;
    nv.renderAll();
    const osc = seriesList.filter((s) => s._chart === 1 && s.kind === 'line' && s.options.lineWidth === 2);
    return osc.length === 1 && osc[0].data.length === 0;
  })());
  nv.state.settings.enableTrendbox = false;

  /* ── "Enable background" clears the MACD pane ────────────────────
   *
   * The wide green / red regions behind the histogram are the trade-result
   * boxes, drawn full height and labelled with a percentage. They used to be
   * gated only on "Draw buy / trade boxes", so switching off "Enable
   * background" appeared to do nothing — it only gated the 15m wash, which is
   * off by default. The switch now owns them, while the same regions on the
   * price chart stay under their own switch. (The dialog's markup is
   * cross-checked against SETTINGS_BOOLS in settings.test.mjs, so this only has
   * to prove the render gate.) */
  const macdFullHeight = () => (nv.layers.macd || []).filter((l) => l.kind === 'vband' || (l.kind === 'box' && l.v1 === 100 && l.v2 === -100));
  nv.state.settings.enable15m = true;
  nv.state.settings.enableBackground = true;
  nv.renderAll({ fresh: true });
  check('the pane can show its wash and result boxes', macdFullHeight().length > 0, `${macdFullHeight().length} regions`);

  nv.state.settings.enableBackground = false;
  nv.renderAll({ fresh: true });
  check('"Enable background" off clears the pane', macdFullHeight().length === 0, `${macdFullHeight().length} regions left`);
  check('the price-pane result boxes stay under their own switch', (nv.layers.price || []).some((l) => l.kind === 'box'));

  // Leave the defaults as the rest of the suite expects them.
  nv.state.settings.enable15m = false;
  nv.state.settings.enableBackground = true;
  nv.renderAll({ fresh: true });

  check('RSI line carries the zone colours', new Set(nv.divModel.rsiColors.filter(Boolean)).size >= 2);
  check('momentum SRSI exposes its sign', nv.momModel.k2Above.length === nv.state.candles.length);

  /* ── Regime radar (panel 3) ──────────────────────────────────── */
  check('regime radar: ADX/DMI, choppiness and efficiency stay in 0–100', (() => {
    const r = nv.regimeModel;
    const inRange = (arr) => arr.filter(Number.isFinite).every((v) => v >= 0 && v <= 100.001);
    return inRange(r.adx) && inRange(r.diPlus) && inRange(r.diMinus) && inRange(r.chop) && inRange(r.er);
  })());
  check('regime radar: squeeze flags and releases are consistent', (() => {
    const r = nv.regimeModel;
    if (r.squeezeOn.length !== nv.state.candles.length) return false;
    for (let i = 0; i < r.squeezeFire.length; i++) {
      if (r.squeezeFire[i] && !(r.squeezeOn[i - 1] && !r.squeezeOn[i])) return false;
    }
    return true;
  })());
  check('regime radar: every bar after warm-up is classified', nv.regimeModel.regime.filter(Boolean).length > nv.state.candles.length - 50);
  check('regime radar: layers carry the wash, DI ribbon and squeeze dots', nv.layers.regime.some((l) => l.kind === 'vband') && nv.layers.regime.some((l) => l.kind === 'band') && nv.layers.regime.every((l) => ['vband', 'band', 'dot'].includes(l.kind)));
  check('regime radar: header badge names the live regime', q('#regime-badge').hidden === false && q('#regime-badge').textContent.length > 0, q('#regime-badge').textContent);
  check('regime radar: turning the wash off drops the vbands', (() => {
    nv.state.settings.showRegimeWash = false;
    nv.renderAll();
    const off = !nv.layers.regime.some((l) => l.kind === 'vband');
    nv.state.settings.showRegimeWash = true;
    nv.renderAll();
    return off && nv.layers.regime.some((l) => l.kind === 'vband');
  })());

  /* ── Divergence boxes / labels / areas ───────────────────────── */
  check('divergence boxes are on by default', nv.state.settings.showDivBoxes === true);
  check('stochastic RSI is drawn as areas', seriesList.filter((s) => s._chart === 3 && s.kind === 'area').length >= 2);
  check('divergence overlays follow the source signals', nv.divModel.signals.length > 0);

  /* ── A folded panel is suspended ─────────────────────────────── */
  // Folding a panel must stop its work, not just hide its chart: no recompute
  // per tick, no series writes. Its output on the price chart stays, and one
  // recompute happens when a bar closes.
  const regimeSeries = seriesList.filter((s) => s._chart === 2);
  const regimeBefore = nv.regimeModel;
  const regimeData = regimeSeries.map((s) => s.data);
  nv.layout.togglePanel('regime');
  check('panel 3 folds', nv.layout.state.folded.regime === true);
  const lastCandle = nv.state.candles[nv.state.candles.length - 1];
  lastCandle.close += 1; // a trade inside the forming bar
  nv.renderAll();
  check('a folded panel is not recomputed on a tick', nv.regimeModel === regimeBefore);
  check('a folded panel writes no series', regimeSeries.length > 0 && regimeSeries.every((s, i) => s.data === regimeData[i]), `${regimeSeries.length} series`);

  nv.state.candles.push({ ...lastCandle, time: lastCandle.time + 14400, open: lastCandle.close });
  nv.renderAll();
  check('a folded panel catches up when the bar closes', nv.regimeModel !== regimeBefore);

  const regimeFolded = nv.regimeModel;
  nv.layout.togglePanel('regime');
  check('unfolding panel 3 recomputes at once', nv.layout.state.folded.regime === false && nv.regimeModel !== regimeFolded);

  // Panel 2's overlay on the price pane survives the fold: the dots are drawn
  // by the price renderer from the panel's last model. The switch is off by
  // default, so turn it on - this is about the fold, not the default.
  nv.state.settings.showMtfMarkers = true;
  nv.renderAll();
  const dotsBefore = nv.edgeLayers.filter((l) => l.kind === 'dot').length;
  nv.layout.togglePanel('macd');
  nv.renderAll();
  check('the MTF dots stay on the price pane while panel 2 is folded', dotsBefore > 0 && nv.edgeLayers.filter((l) => l.kind === 'dot').length === dotsBefore);
  nv.layout.togglePanel('macd');

  nv.selectSymbol('ETH/USDT');
  const t2 = Date.now() + 25000;
  while (Date.now() < t2) {
    if (nv.state.symbol === 'ETH/USDT' && nv.state.candles.length > 100 && nv.model) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  check('symbol switch reloads chart', nv.state.symbol === 'ETH/USDT' && nv.state.candles.length > 500);
}

console.log(`\n${failures.length ? `FAILURES: ${failures.join(', ')}` : 'module build passed'}`);
process.exit(failures.length ? 1 : 0);
