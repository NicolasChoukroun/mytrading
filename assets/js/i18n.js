/**
 * Interface language.
 *
 * Eleven languages, matching the Nikkoid family's set plus Russian. Each
 * language ships two things:
 *
 *   strings  every label, tooltip and message the app itself writes
 *   guide    the manual, section by section, as HTML
 *
 * Markup is translated through data attributes (data-i18n, data-i18n-title,
 * data-i18n-aria, data-i18n-placeholder), so the English copy stays in
 * index.html as the no-JS fallback and a new language needs no HTML edits.
 * Everything the app builds at run time goes through t().
 *
 * Missing keys fall back to English rather than showing a raw key: a partly
 * translated build is readable, and tests/i18n.test.mjs fails if a language is
 * missing anything, so the fallback is a safety net, not a plan.
 */

/* ─── the languages ──────────────────────────────────────────────── */

import { fr } from './i18n-fr.js';
import { es } from './i18n-es.js';
import { de } from './i18n-de.js';
import { pt } from './i18n-pt.js';
import { ru } from './i18n-ru.js';
import { zh } from './i18n-zh.js';
import { ja } from './i18n-ja.js';
import { hi } from './i18n-hi.js';
import { th } from './i18n-th.js';
import { ar } from './i18n-ar.js';

const flag = (body, viewBox = '0 0 30 20') =>
  `<svg viewBox="${viewBox}" aria-hidden="true" preserveAspectRatio="none">${body}</svg>`;

const bands = (colours) =>
  colours.map((c, i) => `<rect y="${(i * 20) / colours.length}" width="30" height="${20 / colours.length + 0.4}" fill="${c}"/>`).join('');

const stripes = (colours) =>
  colours.map((c, i) => `<rect x="${(i * 30) / colours.length}" width="${30 / colours.length + 0.4}" height="20" fill="${c}"/>`).join('');

export const LANGS = [
  { code: 'en', name: 'English', flag: flag('<rect width="30" height="20" fill="#012169"/><path d="M0 0l30 20M30 0L0 20" stroke="#fff" stroke-width="4"/><path d="M0 0l30 20M30 0L0 20" stroke="#C8102E" stroke-width="2"/><path d="M15 0v20M0 10h30" stroke="#fff" stroke-width="6"/><path d="M15 0v20M0 10h30" stroke="#C8102E" stroke-width="3.4"/>') },
  { code: 'fr', name: 'Français', flag: flag(stripes(['#0055A4', '#fff', '#EF4135'])) },
  { code: 'es', name: 'Español', flag: flag(bands(['#AA151B', '#F1BF00', '#AA151B'].flatMap((c, i) => (i === 1 ? [c, c, c] : [c]))) ) },
  { code: 'de', name: 'Deutsch', flag: flag(bands(['#000', '#DD0000', '#FFCE00'])) },
  { code: 'pt', name: 'Português', flag: flag('<rect width="30" height="20" fill="#DA291C"/><rect width="12" height="20" fill="#046A38"/><circle cx="12" cy="10" r="4.4" fill="#FFE900"/>') },
  { code: 'ru', name: 'Русский', flag: flag(bands(['#fff', '#0039A6', '#D52B1E'])) },
  { code: 'zh', name: '中文', flag: flag('<rect width="30" height="20" fill="#DE2910"/><path fill="#FFDE00" d="M6 3.4l1 3.1h3.2l-2.6 1.9 1 3.1-2.6-1.9-2.6 1.9 1-3.1L2.8 6.5H6z"/>') },
  { code: 'ja', name: '日本語', flag: flag('<rect width="30" height="20" fill="#fff"/><circle cx="15" cy="10" r="6" fill="#BC002D"/>') },
  { code: 'hi', name: 'हिन्दी', flag: flag(bands(['#FF9933', '#fff', '#138808']) + '<circle cx="15" cy="10" r="2.6" fill="none" stroke="#000080" stroke-width="1"/>') },
  { code: 'th', name: 'ไทย', flag: flag(bands(['#A51931', '#F4F5F8', '#2D2A4A', '#F4F5F8', '#A51931'])) },
  { code: 'ar', name: 'العربية', rtl: true, flag: flag('<rect width="30" height="20" fill="#006C35"/><path d="M8 12a6 6 0 0 1 11-3 5.4 5.4 0 0 0-9.4 4.6z" fill="#fff"/><path d="M20 6.4l.7 2.2h-1.4z" fill="#fff"/>') },
];

const byCode = new Map(LANGS.map((l) => [l.code, l]));

/* ─── state ──────────────────────────────────────────────────────── */

let current = 'en';
let dict = { en: {} };
let guides = {};
let englishGuideHtml = null; // the original markup, restored for English

const listeners = [];

/** Change handler, so the charts can re-render their canvas text. */
export function onLanguageChange(fn) {
  listeners.push(fn);
}

export function language() {
  return current;
}

export function languageInfo(code = current) {
  return byCode.get(code) || LANGS[0];
}

/**
 * Register a language pack. Called once per language module at import time.
 * `strings` is key -> text; `guide` is section id -> inner HTML.
 */
export function registerLanguage(code, pack) {
  if (!pack) return;
  dict[code] = pack.strings || {};
  if (pack.guide) guides[code] = pack.guide;
}

/* ─── lookup ─────────────────────────────────────────────────────── */

/**
 * Translate `key`, replacing `{name}` placeholders from `vars`.
 * Falls back to English, then to the key itself.
 */
export function t(key, vars) {
  const pack = dict[current] || {};
  let text = pack[key];
  if (text === undefined) text = (dict.en || {})[key];
  if (text === undefined) text = key;
  if (!vars) return text;
  return String(text).replace(/\{(\w+)\}/g, (m, name) => (vars[name] !== undefined ? vars[name] : m));
}

/* ─── applying a language to the DOM ─────────────────────────────── */

function applyGuide(code) {
  const body = document.getElementById('guide-body');
  if (!body) return;
  if (!englishGuideHtml) englishGuideHtml = body.innerHTML;

  if (code === 'en' || !guides[code]) {
    body.innerHTML = englishGuideHtml;
    return;
  }
  const pack = guides[code];
  for (const section of body.querySelectorAll('section[id]')) {
    const html = pack[section.id];
    if (html) section.innerHTML = html;
    else section.innerHTML = englishGuideHtml; // unreachable once complete
  }
}

/**
 * Walk the markup and fill in every translated slot. Elements keep their
 * English text in the HTML, so this is a pure overlay: switching back to
 * English re-reads nothing, it just restores the cached originals.
 */
const originals = new WeakMap();

function originalOf(el) {
  if (!originals.has(el)) {
    originals.set(el, {
      html: el.getAttribute('data-i18n-html') ? el.innerHTML : null,
      text: el.textContent,
      title: el.getAttribute('title'),
      aria: el.getAttribute('aria-label'),
      placeholder: el.getAttribute('placeholder'),
    });
  }
  return originals.get(el);
}

export function applyLanguage(code = current) {
  current = byCode.has(code) ? code : 'en';
  const info = languageInfo();

  document.documentElement.setAttribute('lang', current);
  document.documentElement.setAttribute('dir', info.rtl ? 'rtl' : 'ltr');

  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    const orig = originalOf(el);
    const isHtml = el.hasAttribute('data-i18n-html');
    const value = current === 'en' ? orig.text : t(key);
    if (current === 'en') {
      if (isHtml && orig.html !== null) el.innerHTML = orig.html;
      else el.textContent = orig.text;
    } else if (isHtml) {
      el.innerHTML = value;
    } else {
      el.textContent = value;
    }
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    const orig = originalOf(el);
    el.setAttribute('title', current === 'en' ? orig.title || '' : t(el.getAttribute('data-i18n-title')));
  }
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    const orig = originalOf(el);
    el.setAttribute('aria-label', current === 'en' ? orig.aria || '' : t(el.getAttribute('data-i18n-aria')));
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    const orig = originalOf(el);
    el.setAttribute('placeholder', current === 'en' ? orig.placeholder || '' : t(el.getAttribute('data-i18n-placeholder')));
  }

  applyGuide(current);
  for (const fn of listeners) {
    try {
      fn(current, info);
    } catch {
      /* a listener must not break the switch */
    }
  }
}

/* ─── the picker ─────────────────────────────────────────────────── */

/**
 * Builds the flag row. The button shows the active flag; the menu lists every
 * language with its own flag and native name.
 */
export function renderLanguageMenu(menuEl, buttonEl, onPick) {
  if (!menuEl || !buttonEl) return;
  const info = languageInfo();

  const flagEl = buttonEl.querySelector('.lang-flag');
  const nameEl = buttonEl.querySelector('.lang-code');
  if (flagEl) flagEl.innerHTML = info.flag;
  if (nameEl) nameEl.textContent = info.code.toUpperCase();

  menuEl.innerHTML = LANGS.map(
    (l) =>
      `<button type="button" class="lang-row" role="menuitemradio" aria-checked="${l.code === current}" data-lang="${l.code}">` +
      `<span class="lang-row-flag">${l.flag}</span>` +
      `<span class="lang-row-name">${l.name}</span>` +
      `<span class="lang-row-code">${l.code.toUpperCase()}</span>` +
      `</button>`,
  ).join('');

  menuEl.onclick = (e) => {
    const row = e.target.closest('[data-lang]');
    if (!row) return;
    onPick(row.dataset.lang);
  };
}

/* ─── the English source ─────────────────────────────────────────── */

export const EN_STRINGS = {
  /* top bar */
  'tf.aria': 'Timeframe',
  'ui.smaller': 'Smaller text (Ctrl -)',
  'ui.reset': 'Reset interface size to 100%',
  'ui.larger': 'Larger text (Ctrl +)',
  'skin.aria': 'Skin',
  'venue.aria': 'Venue',
  'daynight.title': 'Dark / bright skin',
  'daynight.aria': 'Switch between the dark and bright skin',
  'style.title': 'Toggle candle / line style',
  'style.aria': 'Toggle candle or line chart',
  'shortcuts.title': 'Keyboard shortcuts (?)',
  'shortcuts.aria': 'Keyboard shortcuts',
  'focus.title': 'Candles only (F)',
  'focus.aria': 'Hide every overlay and show candles only',
  'guide.title': 'User guide (G)',
  'guide.aria': 'User guide',
  'guide.button': 'Guide',
  'settings.title': 'Every indicator input (S)',
  'settings.aria': 'Indicator settings',
  'settings.button': 'Settings',
  'lang.title': 'Language',
  'lang.aria': 'Interface language',

  /* profiles & visits */
  'prof.title': 'Profile',
  'prof.aria': 'Switch profile',
  'prof.new': 'New profile…',
  'prof.rename': 'Rename this profile…',
  'prof.delete': 'Delete this profile…',
  'prof.name': 'Profile name',
  'prof.save': 'Save',
  'prof.cancel': 'Cancel',
  'prof.deleteConfirm': 'Delete',
  'prof.deleteBody': '“{name}” and everything saved in it — pairs, settings and drawings — will be removed.',
  'prof.deleteLast': 'The last profile cannot be deleted.',
  'prof.deleteGone': 'That profile no longer exists.',
  'prof.renamed': 'Profile renamed to “{name}”.',
  'visits.chip': 'Visits: {n}',
  'visits.tip': 'Page loads counted since the terminal launched — one per browser per day.',
    /* a newer build was published while this tab was open */
    "build.update": "A new version of MyTrading is available",
    "build.reload": "Continue",
    "build.note": "Press Continue to reload into it. Your watchlist, settings and language stay as they are.",

  /* price pane */
  'price.spot': 'spot',
  'pane.close.title': 'Time until candle close',
  'pane.mtf.aria': 'Multi-timeframe matrix',
  'pane.fold': 'Fold panel (Alt+{n}) — its calculations pause',
  'pane.unfold': 'Unfold panel (Alt+{n})',
  'pane.foldAria': 'Fold the {name} panel',
  'legend.hist': 'Hist',
  'legend.macd': 'MACD',
  'legend.signal': 'Signal',
  'legend.k': 'K',
  'legend.d': 'D',
  'legend.srsi': 'Stoch RSI',
  'legend.rsi': 'RSI',
  'legend.adx': 'ADX',
  'legend.diplus': '+DI',
  'legend.diminus': '−DI',
  'legend.chop': 'Chop',
  'legend.er': 'ER',
  'legend.sqz': 'Squeeze',

  /* drawing rail */
  'draw.cursor': 'Cursor — select and move (Alt+X)',
  'draw.cursorAria': 'Cursor tool',
  'draw.trend': 'Trend line (Alt+T) — hold Shift to constrain it horizontal or vertical',
  'draw.trendAria': 'Trend line tool',
  'draw.hline': 'Horizontal line (Alt+H)',
  'draw.hlineAria': 'Horizontal line tool',
  'draw.vline': 'Vertical line (Alt+V)',
  'draw.vlineAria': 'Vertical line tool',
  'draw.rect': 'Rectangle (Alt+R)',
  'draw.rectAria': 'Rectangle tool',
  'draw.measure': 'Measure (Alt+M)',
  'draw.measureAria': 'Measure tool',
  'draw.undo': 'Undo (Ctrl+Z)',
  'draw.undoAria': 'Undo drawing',
  'draw.redo': 'Redo (Ctrl+Shift+Z)',
  'draw.redoAria': 'Redo drawing',
  'draw.hide': 'Hide drawings (H)',
  'draw.hideAria': 'Hide or show drawings',
  'draw.clear': 'Remove all drawings on this symbol and timeframe',
  'draw.clearAria': 'Remove all drawings',
  'draw.colour.aria': 'Drawing colour',

  /* watchlist */
  'wl.title': 'Watchlist',
  'wl.add': 'Add symbol',
  'wl.edit': 'Edit list',
  'wl.refresh': 'Refresh quotes',
  'wl.search.placeholder': 'Add BTC/USDT, AAPL, XAU/USD…',
  'wl.search.aria': 'Search symbols to add',
  'wl.col.symbol': 'Symbol',
  'wl.col.last': 'Last',
  'wl.col.change': 'Chg%',
  'wl.col.changeTitle': 'Change over 24 hours',
  'wl.group.markets': 'Markets',
  'wl.group.crypto': 'Crypto',
  'wl.empty': 'Nothing followed yet',
  'wl.pin': 'Pin {symbol}',
  'wl.remove': 'Remove {symbol}',
  'wl.open': 'Open {symbol}',
  'wl.note1': 'Stocks, commodities and FX need a free',
  'wl.note2': '.',
  'wl.key': 'Twelve Data key',

  /* status bar */
  'status.search': 'search',
  'status.timeframe': 'timeframe',
  'status.shortcuts': 'shortcuts',
  'status.loading': 'loading…',
  'status.connecting': 'connecting…',
  'status.live': 'live',
  'status.offline': 'offline',
  'status.reset': 'panel sizes reset',
  'status.refreshed': 'refreshed',
  'status.copied': 'drawing copied',
  'status.cleared': 'drawings cleared on {symbol} {tf}',
  'status.focus': 'focus — candles only',
  'status.edit': 'edit mode — drag to reorder, ✕ to remove',
  'status.noKey': '{symbol} needs a data key',
  'status.loadFailed': 'Could not load chart',
  'status.noKeyBody': 'Stocks, commodities and FX are served by Twelve Data. Add a free API key in {settings}.',
  'status.allFailed': 'All data sources failed — {list}',
  'status.failed': 'Failed to fetch',

  /* symbol dialog */
  'sym.title': 'Symbol',
  'sym.placeholder': 'Search markets — BTC, ETH, SOL…',
  'sym.aria': 'Search markets',
  'sym.foot': 'Enter to open · Esc to close',
  'dialog.close': 'Close',

  /* settings dialog */
  'set.title': 'Settings',
  'set.all': 'All settings',
  'set.scope.price': 'Price chart',
  'set.scope.macd': 'MTF MACD + RSI',
  'set.scope.regime': 'Regime radar',
  'set.scope.div': 'RSI divergence',
  'set.scope.data': 'Data & history',
  'set.macdPrice.legend': 'MTF MACD — on the price chart',
  'set.st.legend': 'Supertrend — price pane',
  'set.st.draw': 'Draw supertrend',
  'set.st.atr': 'ATR period',
  'set.st.mult': 'ATR multiplier',
  'set.st.wicks': 'Take wicks into account',
  'set.st.labels': 'Show Buy/Sell labels',
  'set.st.fill': 'Highlight state (fill)',
  'set.st.blink': 'Blink Buy/Sell labels',
  'set.vwap.legend': 'VWAP — price pane',
  'set.vwap.none': 'None',
  'set.vwap.session': 'VWAP 1 · session',
  'set.vwap.week': 'VWAP 2 · weekly',
  'set.vwap.bars': 'Bars drawn',
  'set.vp.legend': 'Volume profile — docked right',
  'set.vp.draw': 'Draw volume profile',
  'set.vp.split': 'Split buy / sell colours',
  'set.vp.poc': 'Point-of-control line',
  'set.vp.rows': 'Rows',
  'set.vp.width': 'Width (px)',
  'set.vp.value': 'Value area %',
  'set.macd.legend': 'MTF MACD',
  'set.fast': 'Fast',
  'set.slow': 'Slow',
  'set.signal': 'Signal',
  'set.macdTf.legend': 'MTF MACD — timeframes & background',
  'set.en15': 'Enable 15m background',
  'set.en1h': 'Enable 1H',
  'set.en1d': 'Enable 1D',
  'set.en1w': 'Enable 1W',
  'set.bg': 'Enable pane background (wash & result boxes)',
  'set.bgTrans': 'Background transparency',
  'set.macdBox.legend': 'MTF MACD — boxes & signals',
  'set.buyBox': 'Draw buy / trade boxes',
  'set.threshold': 'Threshold buy/sell shapes',
  'set.mtfMarkers': 'MTF Bull / Bear labels & dots',
  'set.rangeOsc': 'Draw range oscillator',
  'set.offset': 'Buy/sell offset (ATR×)',
  'set.rangeLen': 'Range length',
  'set.rangeMult': 'Range width (ATR×)',
  'set.targets.legend': 'Entry / exit guessing',
  'set.tp': 'Take profit %',
  'set.sl': 'Stop loss %',
  'set.trail': 'Trailing ATR ×',
  'set.entryOffset': 'Entry offset (ATR×)',
  'set.exitEma': 'Exit EMA threshold',
  'set.trend.legend': 'Trendbox',
  'set.trendDraw': 'Draw trendbox',
  'set.trendFill': 'Channel fill',
  'set.retest': 'Retest signals',
  'set.trendFilter': 'Filter retests by trend',
  'set.stepSignals': 'Trend step signals',
  'set.transparency': 'Transparency',
  'set.flip': 'Trigger threshold',
  'set.maxStep': 'Max step size',
  'set.band': 'Band multiplier',
  'set.hold': 'Trend hold (bars)',
  'set.div.legend': 'RSI divergence (v1.1)',
  'set.rsiLen': 'RSI length',
  'set.smaLen': 'SMA length',
  'set.divLen': 'Divergence len',
  'set.stochLen': 'Stochastic len',
  'set.k': 'Stoch %K',
  'set.d': 'Stoch %D',
  'set.divDisplay.legend': 'RSI divergence display',
  'set.divBoxes': 'Divergence boxes',
  'set.divLabels': 'Bullish / Bearish labels',
  'set.stochAreas': 'Stochastic RSI fills',
  'set.divOverlays': 'Price overlays (trendlines)',
  'set.showSrsig': 'Display stochastic RSI',
  'set.rsiSma': 'Enable SMA',
  'set.hideHeat': 'Hide heatmap',
  'set.showRsiDiv': 'Show RSI divergence',
  'set.regime.legend': 'Regime radar — engine',
  'set.regime.adxLen': 'ADX / DMI length',
  'set.regime.chopLen': 'Choppiness length',
  'set.regime.erLen': 'Efficiency length',
  'set.regime.adxThreshold': 'ADX trend threshold',
  'set.regime.chopLevel': 'Choppiness ceiling',
  'set.regime.sqzBbLen': 'Squeeze BB length',
  'set.regime.sqzBbMult': 'Squeeze BB width (σ)',
  'set.regime.sqzKcLen': 'Squeeze KC length',
  'set.regime.sqzKcMult': 'Squeeze KC width (TR×)',
  'set.regime.display.legend': 'Regime radar — display',
  'set.regime.showWash': 'Regime background wash',
  'set.regime.showAdx': 'Draw ADX',
  'set.regime.showDi': 'Draw +DI / −DI ribbon',
  'set.regime.showChop': 'Draw choppiness index',
  'set.regime.showEr': 'Draw efficiency ratio',
  'set.regime.showSqueeze': 'Draw squeeze dots',
  'set.momDisplay.legend': 'Momentum overlays — price pane',
  'set.hideMomHeat': 'Hide heatmap',
  'set.hideMomSrsig': 'Hide stochastic RSI',
  'set.hideMomBuySell': 'Hide buy/sell labels',
  'set.hideMomLabels': 'Hide label text',
  'set.hideRangeBox': 'Hide volume range box',
  'set.highlightBreak': 'Highlight box breaks',
  'set.momEngine.legend': 'Momentum engine',
  'set.vortex': 'Vortex',
  'set.stoch': 'Stochastic',
  'set.kSmooth': '%K smooth',
  'set.dSmooth': '%D smooth',
  'set.momRsi': 'RSI length',
  'set.lookback': 'Histogram lookback',
  'set.hybrid.legend': 'Hybrid weights',
  'set.macdFast': 'MACD fast',
  'set.macdSlow': 'MACD slow',
  'set.macdSignal': 'MACD signal',
  'set.rangeBox.legend': 'Range box & signals',
  'set.boxLen': 'Box length',
  'set.boxMult': 'Box width (ATR×)',
  'set.buyThreshold': 'Buy threshold',
  'set.sellProfit': 'Sell target %',
  'set.mtf.legend': 'Multi-timeframe matrix',
  'set.mtfList': 'Timeframes',
  'set.data.legend': 'Chart history',
  'set.history': 'Bars loaded',
  'set.other.legend': 'Other markets',
  'set.tdKey': 'Twelve Data API key',
  'set.tdPlaceholder': 'free key from twelvedata.com',
  'set.cancel': 'Cancel',
  'set.save': 'Save',

  /* shortcuts dialog */
  'short.title': 'Keyboard shortcuts',
  'short.foot': 'Esc closes · ? reopens',

  /* guide chrome */
  'guide.dialogTitle': 'User guide',
  'guide.close': 'Close the guide',
  'guide.contents': 'Contents',

  /* supertrend chip */
  'st.chip.title': 'SuperTrend stop — green while long, red while short',
  'st.chip.tip': 'SuperTrend {side} — stop at {level} (ATR {period} × {mult}{wicks})',
  'st.side.long': 'long',
  'st.side.short': 'short',
  'st.wicks': ', wicks',

  /* markers */
  'marker.buy': 'Buy',
  'marker.sell': 'Sell',
  'marker.mtfBull': 'MTF bull',
  'marker.mtfBear': 'MTF bear',
  'marker.bullish': 'Bullish',
  'marker.bearish': 'Bearish',

  /* regime radar */
  'regime.badge.trendUp': 'Trend ↑',
  'regime.badge.trendDown': 'Trend ↓',
  'regime.badge.chop': 'Chop',
  'regime.badge.squeeze': 'Squeeze',
  'regime.on': 'on',
  'regime.off': 'off',

  /* guide notes */
  /* shortcut sheet */
  'sc.markets': 'Markets',
  'sc.panels': 'Panels',
  'sc.drawing': 'Drawing',
  'sc.dialogs': 'Dialogs',
  'sc.symbol': 'Symbol search',
  'sc.timeframe': 'Timeframe 1m · 5m · 15m · 1h · 4h · 1d · 1w',
  'sc.settings': 'Indicator settings',
  'sc.guide': 'User guide',
  'sc.focus': 'Candles only — hide every overlay (focus)',
  'sc.size': 'Interface size up / down / reset',
  'sc.fold': 'Fold or unfold panel 2 / 3 / 4',
  'sc.resize': 'Resize a panel (focus its divider first)',
  'sc.reset': 'Reset panel sizes',
  'sc.cursor': 'Cursor / select',
  'sc.lines': 'Trend line · horizontal · vertical · rectangle',
  'sc.measure': 'Measure (Δ price, %, bars, time)',
  'sc.undo': 'Undo / redo',
  'sc.constrain': 'Constrain a line to horizontal / vertical',
  'sc.copy': 'Copy / paste drawing',
  'sc.delete': 'Delete selected drawing',
  'sc.hide': 'Hide or show all drawings',
  'sc.cancel': 'Cancel tool / selection',
  'sc.move': 'Move through results',
  'sc.enter': 'Open the highlighted result',
  'sc.close': 'Close dialog',
  'sc.sheet': 'This shortcut sheet',

  'guide.mode': 'Panel {n} draws it.',
  'guide.modePlural': 'Panels {n} draw it.',
  'guide.merged': 'No pane of its own — merged into panel {n}.',
};

export const EN_GUIDE_META = {
  'g-start': 'Getting started',
  'g-topbar': 'The top bar',
  'g-workspace': 'The workspace',
  'g-price': 'The price panel and its overlays',
  'g-supertrend': 'SuperTrend',
  'g-vwap': 'VWAP',
  'g-profile': 'Volume profile',
  'g-rails': 'Threshold dots and divergence lines',
  'g-panels': 'Indicator panels 2 to 4',
  'g-focus': 'Focus mode — candles only',
  'g-draw': 'Drawing tools',
  'g-watchlist': 'Watchlist',
  'g-look': 'Settings, skins and size',
  'g-phone': 'On a smaller screen',
  'g-data': 'Data and limits',
  'g-keys': 'Keyboard shortcuts',
};

// English is registered immediately; the packs are registered as they load.
dict.en = EN_STRINGS;
registerLanguage('fr', fr);
registerLanguage('es', es);
registerLanguage('de', de);
registerLanguage('pt', pt);
registerLanguage('ru', ru);
registerLanguage('zh', zh);
registerLanguage('ja', ja);
registerLanguage('hi', hi);
registerLanguage('th', th);
registerLanguage('ar', ar);
