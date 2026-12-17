/**
 * MyTrading terminal.
 *
 * Four chart panels: price action, MTF MACD (Nikko port), Regime radar
 * (ADX/DMI + Choppiness + Efficiency Ratio + TTM Squeeze) and RSI divergence
 * (Nikko port). Four synced chart instances share one time axis.
 * The momentum box-range panel is gone; its EMAs, compression box and
 * buy/sell labels still come from computeMomentum() and draw on the price
 */

import { TF_SECONDS, formatPrice, formatPercent, timeframeSnapshot } from './indicators.js';
import {
  fetchCandles,
  fetchTwelveCandles,
  fetchTwelveQuotes,
  fetchUniverse,
  LiveFeed,
  getTwelveKey,
  setTwelveKey,
} from './feed.js';
import { computeMtfMacd, computeRsiDivergence } from './scripts-nikko.js';
import { computeMomentum } from './momentum-nikko.js';
import { computeRegimeRadar } from './regime-radar.js';
import { computeSupertrend, stopRuns } from './supertrend.js';
import { createVolumeProfile } from './volume-profile.js';
import {
  LANGS,
  applyLanguage,
  language,
  onLanguageChange,
  registerLanguage,
  renderLanguageMenu,
  t,
} from './i18n.js';
import { VWAP_MODES, computeVwap } from './vwap.js';
import {
  DEFAULT_LAYOUT,
  FOLDABLE,
  MIN_PANE_PX,
  PANE_IDS,
  clampRail,
  neighbourPane,
  normalizeLayout,
  paneAreaPx,
  parseSplit,
  resizePair,
  rowTemplate,
} from './layout.js';
import { DRAW_COLORS, createDrawingLayer } from './drawings.js';
import {
  activeProfile,
  activeProfileId,
  cachedGlobalVisits,
  createProfile,
  deleteProfile,
  isFirstProfile,
  profileKey,
  listProfiles,
  recordVisit,
  renameProfile,
  switchProfile,
} from './store.js';
import { createDivergenceOverlay } from './divergence-overlay.js';
import { createPaneOverlay } from './overlay-primitive.js';

const LWC = window.LightweightCharts;
const $ = (sel) => document.querySelector(sel);

/* SuperTrend's own trend colours: green while the stop trails below price,
   red while it trails above. Deliberately not the skin's candle colours. */
const ST_COLORS = { up: '#00c853', down: '#ff3b30' };

const COLORS = {
  up: '#089981',
  down: '#f23645',
  accent: '#2962ff',
  signal: '#ff6d00',
  emaUp: '#f7d94c',
  emaDown: '#787b86',
  rsi: '#a78bfa',
  rsiSma: '#c8c800',
  bull: '#089981',
  bear: '#f23645',
};

/* ------------------------------------------------------------------ */
/* Render activity                                                     */
/* ------------------------------------------------------------------ */

/**
 * How hard the terminal works depends on whether anyone is looking at it.
 *
 * Left open for days, the expensive part is not the indicator maths — a pass
 * over a few thousand bars is a millisecond of numbers — but what follows it.
 * Every `setData` hands the chart library a fresh array of thousands of points,
 * invalidates every canvas of that pane and leaves the old arrays for the
 * garbage collector. Four of those a second, twenty series at a time, forever,
 * is what turns a long session slow and eventually kills the renderer.
 *
 * So the terminal runs at three speeds:
 *
 *   focused — full rate. The forming bar is repainted in place ~8×/s and the
 *             panes are rebuilt 1.3×/s.
 *   visible — another window has focus but this one is still on screen (the
 *             usual second-monitor setup). The price keeps moving; the panes
 *             rebuild every 5 s.
 *   hidden  — minimised or on another tab: no painting and no DOM writes at
 *             all. The feed keeps filling `state.candles`, so coming back is
 *             one repaint, not a reconnect.
 *
 * The feed itself is never paused: ticks and quotes keep arriving into state,
 * they are just not drawn.
 */
const activityListeners = new Set();

function pageHidden() {
  try {
    if (document.visibilityState === 'hidden') return true;
  } catch {
    /* DOM stub */
  }
  return document.hidden === true;
}

function pageFocused() {
  try {
    if (typeof document.hasFocus === 'function') return document.hasFocus();
  } catch {
    /* DOM stub */
  }
  return !pageHidden();
}

/** ms between cheap last-bar repaints. */
const tailDelay = () => (pageFocused() ? 120 : 1000);
/** ms between full pane rebuilds. */
const fullDelay = () => (pageFocused() ? 750 : 5000);

function onActivityChange(fn) {
  activityListeners.add(fn);
  return () => activityListeners.delete(fn);
}

function notifyActivity() {
  for (const fn of activityListeners) {
    try {
      fn();
    } catch {
      /* one listener must not break the others */
    }
  }
}

if (typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', notifyActivity);
}
if (typeof window.addEventListener === 'function') {
  window.addEventListener('focus', notifyActivity);
  window.addEventListener('blur', notifyActivity);
}

/** Symbols outside crypto that the terminal can quote / chart. */
/**
 * Non-crypto instruments, mapped onto what a Twelve Data *basic* plan serves.
 * Verified against the account on 2026-11-23 and again on 2026-11-25: the plan
 * refuses SPX, NDX, DJI, XAG/USD, WTI/USD and DXY, so the tradable ETF stands in
 * (SPY for the S&P, QQQ for the Nasdaq, DIA for the Dow, SLV for silver, BNO for
 * Brent, UUP for the dollar index) and the row carries the ETF's own ticker.
 *
 * A row is only ever labelled with the instrument whose price it shows: showing
 * 29.63 (UUP) under a "DXY" label, or 718 (SPY) under "SPX", reads as a broken
 * quote. `td` is the provider symbol, `name` the tooltip, `kind` the group.
 */
const CATALOG = {
  // Stocks and sector / index ETFs
  SPY: { kind: 'stock', td: 'SPY', name: 'S&P 500 ETF' },
  QQQ: { kind: 'stock', td: 'QQQ', name: 'Nasdaq 100 ETF' },
  DIA: { kind: 'stock', td: 'DIA', name: 'Dow Jones ETF' },
  IWM: { kind: 'stock', td: 'IWM', name: 'Russell 2000 ETF' },
  VIXY: { kind: 'stock', td: 'VIXY', name: 'VIX short-term ETF' },
  TSLA: { kind: 'stock', td: 'TSLA', name: 'Tesla' },
  NVDA: { kind: 'stock', td: 'NVDA', name: 'Nvidia' },
  AAPL: { kind: 'stock', td: 'AAPL', name: 'Apple' },
  MSFT: { kind: 'stock', td: 'MSFT', name: 'Microsoft' },
  AMZN: { kind: 'stock', td: 'AMZN', name: 'Amazon' },
  GOOGL: { kind: 'stock', td: 'GOOGL', name: 'Alphabet' },
  META: { kind: 'stock', td: 'META', name: 'Meta' },
  AMD: { kind: 'stock', td: 'AMD', name: 'AMD' },
  COIN: { kind: 'stock', td: 'COIN', name: 'Coinbase' },
  // Commodities — spot where the plan serves it, the tracking ETF otherwise
  GOLD: { kind: 'commodity', td: 'XAU/USD', name: 'Gold spot' },
  GLD: { kind: 'commodity', td: 'GLD', name: 'Gold ETF' },
  SLV: { kind: 'commodity', td: 'SLV', name: 'Silver ETF' },
  USO: { kind: 'commodity', td: 'USO', name: 'WTI crude ETF' },
  BNO: { kind: 'commodity', td: 'BNO', name: 'Brent crude ETF' },
  UNG: { kind: 'commodity', td: 'UNG', name: 'Natural gas ETF' },
  // FX — the free plan quotes the majors directly
  'EUR/USD': { kind: 'forex', td: 'EUR/USD', name: 'Euro / Dollar' },
  'GBP/USD': { kind: 'forex', td: 'GBP/USD', name: 'Sterling / Dollar' },
  'USD/JPY': { kind: 'forex', td: 'USD/JPY', name: 'Dollar / Yen' },
  'USD/CHF': { kind: 'forex', td: 'USD/CHF', name: 'Dollar / Franc' },
  'AUD/USD': { kind: 'forex', td: 'AUD/USD', name: 'Aussie / Dollar' },
  'USD/CAD': { kind: 'forex', td: 'USD/CAD', name: 'Dollar / Loonie' },
  UUP: { kind: 'forex', td: 'UUP', name: 'Dollar index ETF' },
};

/**
 * Index and commodity names the free plan refuses, mapped to the instrument
 * that is actually quoted. Typing "SPX" therefore still gets you a row — it is
 * filed, labelled and priced as SPY, so the number always matches the ticker.
 */
const ALIASES = {
  SPX: 'SPY', 'S&P500': 'SPY', US500: 'SPY', INX: 'SPY', ES: 'SPY',
  NDX: 'QQQ', NAS100: 'QQQ', US100: 'QQQ',
  DJI: 'DIA', DJIA: 'DIA', US30: 'DIA', YM: 'DIA',
  VIX: 'VIXY', 'VIX/USD': 'VIXY',
  DXY: 'UUP', USDX: 'UUP', 'DX-Y.NYB': 'UUP',
  SILVER: 'SLV', 'XAG/USD': 'SLV',
  BRENT: 'BNO', 'BRENT/USD': 'BNO', UKOIL: 'BNO',
  WTI: 'USO', 'WTI/USD': 'USO', USOIL: 'USO', CL: 'USO',
};

/** "SPX" → "SPY"; anything without an alias is returned unchanged. */
function resolveAlias(symbol) {
  const clean = String(symbol || '').trim().toUpperCase();
  return ALIASES[clean] || clean;
}

/**
 * The default rail, in the order Nicol tracks it (2026-11-28): the ten markets
 * of the reference list, then the nineteen coins.
 *
 * The markets are listed by the name they are *tracked* under, which is not
 * always the ticker shown: the free plan refuses the index and futures feeds,
 * so VIX, SPX, DXY, DJI, BRENT, USOIL and SILVER are tracked through the ETF
 * that is actually quoted (VIXY, SPY, UUP, DIA, BNO, USO, SLV — see ALIASES).
 * The row carries the traded instrument's own ticker, so its price always
 * matches its label; the tooltip names the index it stands in for.
 */
const DEFAULT_WATCHLIST = [
  ...['VIXY', 'TSLA', 'SPY', 'UUP', 'DIA', 'BNO', 'USO', 'SLV', 'GOLD', 'EUR/USD'].map((s) => ({
    symbol: s,
    kind: CATALOG[s] ? CATALOG[s].kind : 'stock',
    td: CATALOG[s] ? CATALOG[s].td : s,
    name: CATALOG[s] ? CATALOG[s].name : undefined,
    group: 'markets',
  })),
  ...['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'HYPE/USDT', 'PEPE/USDT', 'MINA/USDT', 'PUMP/USDT',
      'UNI/USDT', 'SUI/USDT', 'CFX/USDT', 'ASTER/USDT', 'DOGE/USDT', 'INJ/USDT', 'AAVE/USDT',
      'FLOKI/USDT', 'RUNE/USDT', 'RENDER/USDT', 'BONK/USDT', 'ZEC/USDT'].map((s) => ({
    symbol: s, kind: 'crypto', group: 'crypto',
  })),
];

/**
 * Which revision of DEFAULT_WATCHLIST a saved list has already absorbed.
 *
 * A saved rail is the user's, so defaults are merged in once per revision: a
 * new default symbol appears for existing installs too, but a row the user
 * removed on purpose does not come back on every reload.
 */
const WATCHLIST_VERSION = 2;

/**
 * Which revision of DEFAULT_SETTINGS a saved profile has already absorbed.
 *
 * A saved settings object is merged over the defaults, so a key the user has
 * saved always wins - including a saved value that has since become a bad
 * default. Bumping this applies the new default once, then the switch is the
 * user's again (a profile saved after the bump keeps whatever they chose).
 *
 * Revision 2: showMtfMarkers turned off by default (Nicol, 2026-11-28 - the
 * "MTF Bull" / "MTF Bear" balls and labels clutter the price pane). The switch
 * stays in "MTF MACD - boxes & signals" for anyone who wants them.
 */
const SETTINGS_VERSION = 2;

/** Append the default rows a saved list is missing, keeping its order. */
function withDefaultWatchlist(list) {
  const seen = new Set(list.map((w) => w.symbol));
  const out = [...list];
  for (const row of DEFAULT_WATCHLIST) {
    if (seen.has(row.symbol)) continue;
    seen.add(row.symbol);
    out.push({ ...row, star: false });
  }
  return out;
}

const DEFAULT_SETTINGS = {
  // MTF MACD + RSI (indicator 1)
  fast: 12,
  slow: 26,
  signalLength: 9,
  lookback: 50,
  thresholdLow: 1,
  thresholdHigh: 90,
  rsiLength: 14,
  smaLength: 14,
  divLen: 25,
  divStochLength: 14,
  divSmoothK: 3,
  divSmoothD: 3,
  mtf: ['15m', '1h', '4h', '1d', '1w'],
  // Momentum box range (indicator 2)
  vortexLength: 14,
  stochLength: 14,
  smoothK: 3,
  smoothD: 3,
  momRsiLength: 12,
  momMacdFast: 4,
  momMacdSlow: 28,
  momMacdSignal: 12,
  boxLength: 50,
  boxMult: 2,
  buyThreshold: -1,
  sellProfit: 3,
  // Regime radar (panel 3): ADX / DMI, Choppiness, Efficiency Ratio, TTM Squeeze
  adxLen: 14,
  chopLen: 14,
  erLen: 14,
  adxThreshold: 25,
  chopLevel: 61.8,
  sqzBbLen: 20,
  sqzBbMult: 2,
  sqzKcLen: 20,
  sqzKcMult: 1.5,
  showRegimeWash: true,
  showAdx: true,
  showDi: true,
  showChop: true,
  showEr: true,
  showSqueeze: true,
  // RSI divergence display (the indicator's own show* inputs)
  showDivBoxes: true,
  showDivLabels: true,
  showStochAreas: true,
  showDivOverlays: true,

  /* ── MTF MACD 3.8 switches (the indicator's "Enable …" / "Draw …" inputs) ── */
  enable15m: false,
  enable1h: true,
  enable1d: true,
  enable1w: true,
  enableBackground: true,
  backgroundTransparency: 75,
  drawBuyBox: true,
  showThresholdShapes: true,
  /* The MTF MACD threshold signal as it appears on the price pane: the
     "MTF Bull" / "MTF Bear" text markers and the threshold dots on the two top
     rails are one signal, so one switch removes both.
     **Off by default** (2026-11-28): the balls and their labels sit over the
     candles and the EMAs, and the same crossings already show as the MACD
     histogram in panel 2. The switch in "MTF MACD - boxes & signals" turns
     them back on. */
  showMtfMarkers: false,
  enableTrendbox: false,
  trendChannelFill: true,
  retestSignals: true,
  trendFilter: true,
  trendStepSignals: false,
  trendboxTransparency: 50,
  enableRangeOsc: false,
  buysellOffset: 1.5,
  exitEmaThreshold: 0,
  tpPct: 3,
  slPct: 1.5,
  trailAtrMult: 2,
  entryOffset: 1.5,

  /* ── MTF-RSI v1 display switches ── */
  showSrsig: true,
  enableRsiSma: true,
  hideRsiHeatmap: false,
  showRsiDiv: true,

  /* ── SuperTrend — drawn on the price pane ──────────── */
  enableSupertrend: true,
  stAtrPeriod: 22,
  stMult: 3,
  stWicks: true,
  stLabels: true,
  stHighlight: true,
  stBlink: true,

  /* How much history a symbol loads. The venues are paginated, so this is a
     real setting rather than a per-request cap; the live recompute slows a
     little once the series is very long (see renderTimer below). */
  historyBars: 3000,

  /* ── VWAP — price pane. A radio, not a switch: none, session
     (VWAP 1) or weekly (VWAP 2). ── */
  vwapMode: 'session',
  vwapPeriod: 250,

  /* ── Volume profile, docked to the right of the price pane ── */
  enableVolumeProfile: true,
  vpRows: 48,
  vpWidth: 110,
  vpValueArea: 70,
  vpSplit: true,
  vpPoc: true,

  /* ── Momentum indicators' price-pane overlays (EMAs, box, Buy/Sell labels) ── */
  hideMomBuySell: false,
  hideMomLabels: false,
  hideRangeBox: false,
  highlightBreak: true,
};

/**
 * Everything below is saved per profile: a visitor's pairs, settings, layout,
 * drawings and quote cache live under their own id (see store.js), so several
 * people can use one machine without seeing each other's data. The keys are
 * resolved once, at import, after store.js has settled which profile is active.
 */
const STORAGE_KEY = profileKey('state.v4');
/** Earlier builds wrote a global key; it seeds a profile's first visit. */
const LEGACY_STATE_KEYS = ['nv.state.v3', 'nv.state.v2'];
/**
 * Only the first profile inherits the pre-profile build's data. A profile
 * created later is a different person, who should start from the defaults
 * rather than from someone else's saved rail, drawings and settings.
 */
const FIRST_PROFILE = isFirstProfile();

/** Interface sizes offered by the −/+ control. */
const UI_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];

/**
 * Binance is the default because it is by far the fastest of the three
 * public feeds: measured 374 trades/s at ~0 ms exchange lag versus 14.6/s at
 * ~1.2 s on OKX (see tests/latency-check.mjs). The loader still falls through
 * to the other venues automatically if Binance is unavailable in a region.
 */
const DEFAULT_EXCHANGE = 'binance';

const state = {
  symbol: 'BTC/USDT',
  kind: 'crypto',
  tf: '4h',
  watchlistVersion: WATCHLIST_VERSION,
  exchange: DEFAULT_EXCHANGE,
  dataExchange: DEFAULT_EXCHANGE,
  candleStyle: 'candles',
  settings: { ...DEFAULT_SETTINGS },
  settingsVersion: SETTINGS_VERSION,
  watchlist: DEFAULT_WATCHLIST.map((w) => ({ ...w, star: false })),
  quotes: new Map(),
  candles: [],
  htf: {},
  lastTick: null,
  editing: false,
  mtfData: {},
  marketOpen: true,
  uiScale: 1,
  skin: 'nikkoid',
  focus: false,
  lang: 'en',
  layout: normalizeLayout(null),
};

/* ------------------------------------------------------------------ */
/* Interface scale                                                     */
/* ------------------------------------------------------------------ */

/** Pick a comfortable starting size on hi-dpi / very large displays. */
function defaultUiScale() {
  try {
    const px = (window.screen?.width || window.innerWidth || 0) * (window.devicePixelRatio || 1);
    if (px >= 3000) return 1.25;
    if (px >= 5000) return 1.4;
  } catch {
    /* ignore */
  }
  return 1;
}

function applyUiScale(scale, { persist = true } = {}) {
  const clamped = Math.min(2, Math.max(0.8, Number(scale) || 1));
  state.uiScale = clamped;
  document.documentElement.style.setProperty('--ui', String(clamped));

  // The chart library renders its own labels, so scale those explicitly.
  const chartFont = Math.round(11 * clamped);
  for (const chart of [priceChart, macdChart, regimeChart, divChart]) {
    chart.applyOptions({ layout: { fontSize: chartFont } });
  }

  const readout = $('#ui-value');
  if (readout) readout.textContent = `${Math.round(clamped * 100)}%`;
  const minus = $('#ui-minus');
  const plus = $('#ui-plus');
  if (minus) minus.disabled = clamped <= UI_STEPS[0];
  if (plus) plus.disabled = clamped >= UI_STEPS[UI_STEPS.length - 1];

  if (persist) saveState();
  requestAnimationFrame(() => {
    syncAxisWidth();
    resizeCharts();
    // Label sizes on the overlay canvas follow the interface scale too.
    if (drawingLayer) drawingLayer.redraw();
  });
}

function stepUiScale(direction) {
  const current = state.uiScale;
  const idx = UI_STEPS.findIndex((v) => v >= current - 0.001);
  let next;
  if (direction > 0) next = UI_STEPS[Math.min(UI_STEPS.length - 1, (idx < 0 ? 0 : idx) + 1)];
  else next = UI_STEPS[Math.max(0, (idx < 0 ? UI_STEPS.length : idx) - 1)];
  applyUiScale(next);
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

/**
 * Bring a stored watchlist up to date with the catalog.
 *
 * A list saved by an older build carries the provider code of that build
 * (`SPX`, `XAG/USD`, or `GLD` under a SILVER row). Asking Twelve Data for those
 * either fails outright or returns a different instrument, which is one way a
 * row ends up stuck on "—"; the other is the free plan's credit cap, handled in
 * refreshQuotes. Every known symbol is re-pointed at CATALOG, and a refused
 * index name is rewritten to the proxy that is actually quoted, so the ticker
 * on the row always matches the price beside it.
 */
function migrateWatchlist(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (!raw || !raw.symbol) continue;
    const symbol = resolveAlias(raw.symbol);
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const cat = CATALOG[symbol];
    out.push({
      ...raw,
      symbol,
      kind: cat ? cat.kind : raw.kind || guessKind(symbol),
      td: cat ? cat.td : raw.td || symbol,
      name: cat ? cat.name : raw.name,
    });
  }
  return out;
}

function loadState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!saved && FIRST_PROFILE) {
      // A profile created by this build starts empty; the first one inherits
      // whatever the pre-profile build saved, so nobody loses their rail.
      // (v2 shipped with OKX as the default, so its venue is dropped.)
      for (const legacyKey of LEGACY_STATE_KEYS) {
        const legacy = JSON.parse(localStorage.getItem(legacyKey) || 'null');
        if (legacy) {
          saved = { ...legacy };
          if (legacyKey === 'nv.state.v2') delete saved.exchange;
          break;
        }
      }
    }
  } catch {
    saved = null;
  }

  if (saved) {
    if (saved.symbol) state.symbol = resolveAlias(saved.symbol);
    if (saved.kind) state.kind = saved.kind;
    if (saved.tf && TF_SECONDS[saved.tf]) state.tf = saved.tf;
    if (saved.exchange) state.exchange = saved.exchange;
    state.dataExchange = state.exchange;
    if (saved.candleStyle) state.candleStyle = saved.candleStyle;
    if (Number.isFinite(saved.uiScale)) state.uiScale = Math.min(2, Math.max(0.8, saved.uiScale));
    if (saved.skin) state.skin = saved.skin;
    if (saved.lang && LANGS.some((l) => l.code === saved.lang)) state.lang = saved.lang;
    if (saved.focus === true) state.focus = true;
    if (saved.settings) state.settings = { ...DEFAULT_SETTINGS, ...saved.settings };
    // A profile saved before this revision carries showMtfMarkers: true, which
    // would win over the new default for ever. Apply the revision once.
    // A profile that predates the field has no version at all - that is the
    // case this is for, so "missing" has to count as old, not as new.
    if (saved.settingsVersion !== SETTINGS_VERSION) {
      if (saved.settings) state.settings.showMtfMarkers = DEFAULT_SETTINGS.showMtfMarkers;
      state.settingsVersion = SETTINGS_VERSION;
    }
    if (Array.isArray(saved.watchlist) && saved.watchlist.length) state.watchlist = migrateWatchlist(saved.watchlist);
    // The default rail grew (2026-11-28). A list saved before that revision
    // gets the new rows appended once; after that it is the user's alone.
    if (saved.watchlistVersion !== WATCHLIST_VERSION) state.watchlist = withDefaultWatchlist(state.watchlist);
    if (saved.layout) state.layout = normalizeLayout(saved.layout);
  }

  const hash = location.hash.replace('#', '');
  if (hash) {
    const [sym, tf] = hash.split('|');
    if (sym) {
      // A bookmarked index name (#SPX|4h) resolves to the ETF that is quoted.
      const clean = resolveAlias(decodeURIComponent(sym));
      if (CATALOG[clean]) {
        state.symbol = clean;
        state.kind = CATALOG[clean].kind;
      } else if (clean.includes('-')) {
        state.symbol = clean.replace('-', '/');
        state.kind = 'crypto';
      }
    }
    if (tf && TF_SECONDS[tf]) state.tf = tf;
  }
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        symbol: state.symbol,
        kind: state.kind,
        tf: state.tf,
        exchange: state.exchange,
        candleStyle: state.candleStyle,
        uiScale: state.uiScale,
        skin: state.skin,
        lang: state.lang,
        focus: state.focus,
        settings: state.settings,
        settingsVersion: state.settingsVersion,
        watchlist: state.watchlist,
        watchlistVersion: WATCHLIST_VERSION,
        layout: state.layout,
      }),
    );
  } catch {
    /* private mode */
  }
  const h = `${state.symbol.replace('/', '-')}|${state.tf}`;
  try {
    // Some browsers block history changes on file:// (opaque origin).
    if (location.hash !== '#' + h) history.replaceState(null, '', '#' + h);
  } catch {
    /* running from file:// — the hash is a convenience only */
  }
}

/* ------------------------------------------------------------------ */
/* Charts                                                              */
/* ------------------------------------------------------------------ */

const chartHosts = {
  price: $('#chart-price'),
  macd: $('#chart-macd'),
  regime: $('#chart-regime'),
  div: $('#chart-div'),
};

function chartOptions({ showTime, formatter = formatPrice }) {
  return {
    layout: {
      background: { type: 'solid', color: '#131722' },
      textColor: '#787b86',
      fontSize: 11,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
      // No attribution watermark on the charts: the license notice stays in the
      // vendored library file, the logo is a DOM anchor this app does not show.
      attributionLogo: false,
    },
    grid: {
      vertLines: { color: '#1b2029' },
      horzLines: { color: '#1b2029' },
    },
    crosshair: {
      mode: LWC.CrosshairMode.Normal,
      vertLine: { color: '#4c525e', width: 1, style: LWC.LineStyle.Dashed, labelBackgroundColor: '#363a45' },
      horzLine: { color: '#4c525e', width: 1, style: LWC.LineStyle.Dashed, labelBackgroundColor: '#363a45' },
    },
    rightPriceScale: {
      borderColor: '#2a2e39',
      minimumWidth: 64,
      // Bottom margin leaves room for the volume overlay band.
      scaleMargins: { top: 0.06, bottom: 0.18 },
    },
    timeScale: {
      borderColor: '#2a2e39',
      timeVisible: true,
      secondsVisible: false,
      visible: showTime,
      rightOffset: 4,
      minBarSpacing: 1.5,
      shiftVisibleRangeOnNewBar: true,
    },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    localization: { priceFormatter: formatter },
  };
}

const oscFormat = (v) => (Number.isFinite(v) ? v.toFixed(2) : '');
const unitFormat = (v) => (Number.isFinite(v) ? v.toFixed(1) : '');
const priceChart = LWC.createChart(chartHosts.price, chartOptions({ showTime: false }));
const macdChart = LWC.createChart(chartHosts.macd, chartOptions({ showTime: false, formatter: oscFormat }));
const regimeChart = LWC.createChart(chartHosts.regime, chartOptions({ showTime: false, formatter: unitFormat }));
const divChart = LWC.createChart(chartHosts.div, chartOptions({ showTime: true, formatter: oscFormat }));

// The MyTrading mark, small and semi-transparent in the bottom-left corner of
// every chart. A plain DOM overlay: pointer-events are off, so it never steals a
// drag or a crosshair move from the chart underneath.
const BRAND_MARK_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#08142F"/><rect x="6" y="19" width="5" height="7" rx="1.2" fill="#1E9BFF"/><rect x="13.5" y="15" width="5" height="11" rx="1.2" fill="#1E9BFF"/><rect x="21" y="10" width="5" height="16" rx="1.2" fill="#5FC4FF"/><path d="M6 13.5L13.5 9.5L18 11L26 4.5" stroke="#EAF4FF" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
for (const [name, host] of Object.entries(chartHosts)) {
  if (!host) continue;
  const mark = document.createElement('div');
  mark.className = name === 'div' ? 'chart-mark has-time' : 'chart-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = BRAND_MARK_SVG;
  host.appendChild(mark);
}

const candleSeries = priceChart.addCandlestickSeries({
  upColor: COLORS.up,
  downColor: COLORS.down,
  borderUpColor: COLORS.up,
  borderDownColor: COLORS.down,
  wickUpColor: COLORS.up,
  wickDownColor: COLORS.down,
  priceLineVisible: false,
  lastValueVisible: true,
  priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
});

const lineSeries = priceChart.addLineSeries({
  color: COLORS.accent,
  lineWidth: 1.5,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
  visible: false,
});

/**
 * Volume is an *overlay* series: an empty priceScaleId gives it its own
 * independent scale that does not touch the candle scale. Using a named scale
 * here (or the default one) lets volume values near zero drag the shared
 * autoscale down to 0 and squash the candles into the top of the pane.
 */
const volumeSeries = priceChart.addHistogramSeries({
  priceScaleId: '',
  priceFormat: { type: 'volume' },
  priceLineVisible: false,
  lastValueVisible: false,
});
volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

/* Session VWAP line. Points carry their own colour, so the line
   flips between the indicator's teal and amber as its slope changes. */
const vwapSeries = priceChart.addLineSeries({
  lineWidth: 2,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});

const histSeries = macdChart.addHistogramSeries({
  priceLineVisible: false,
  lastValueVisible: false,
  priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
});
const macdSeries = macdChart.addLineSeries({ color: COLORS.accent, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const signalSeries = macdChart.addLineSeries({ color: COLORS.signal, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
/**
 * EMA of the histogram, ONE series coloured per bar (yellow above zero, grey
 * below), exactly like the indicator's `ema_color`.
 *
 * It must be a single series. An earlier version split it into a
 * positive-only and a negative-only series with whitespace between; the chart
 * library does not break a line at a whitespace point, it draws a straight
 * chord from the last value to the next one, so the yellow line ran flat at
 * ~0 across every negative stretch instead of going negative.
 */
const emaHistSeries = macdChart.addLineSeries({
  color: COLORS.emaUp,
  lineWidth: 3,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});
/** Range oscillator — again one series, coloured per bar by the indicator rules. */
const oscSeries = macdChart.addLineSeries({
  color: 'rgba(41,98,255,0.55)',
  lineWidth: 2,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});

macdChart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
macdSeries.createPriceLine({ price: 0, color: 'rgba(120,123,134,0.6)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false });

/* ------------------------------------------------------------------ */
/* Panel 3 — Regime radar                                              */
/* ------------------------------------------------------------------ */

/* Shared 0–100 axis: ADX/DMI, Choppiness Index and Efficiency Ratio are
   all unitless percentages, so they read against one scale. */
const REGIME_COLORS = {
  adx: '#eaf4ff',
  diPlus: COLORS.up,
  diMinus: COLORS.down,
  chop: '#a78bfa',
  er: '#22d3ee',
  squeeze: '#8b5cf6',
  wash: {
    trendUp: 'rgba(8,153,129,0.10)',
    trendDown: 'rgba(242,54,69,0.10)',
    chop: 'rgba(148,163,184,0.05)',
    squeeze: 'rgba(139,92,246,0.13)',
  },
};

/**
 * Pin the pane to the indicator's 0–100 domain. The chart library merges
 * the autoscale provider of every series on the scale, so all of them
 * return the same range — otherwise a series without a provider could
 * stretch the axis past 0/100 on an extreme bar.
 */
const UNIT_RANGE = () => ({ priceRange: { minValue: 0, maxValue: 100 } });

const adxSeries = regimeChart.addLineSeries({
  color: REGIME_COLORS.adx,
  lineWidth: 2,
  priceLineVisible: false,
  lastValueVisible: true,
  crosshairMarkerVisible: true,
  priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
  autoscaleInfoProvider: UNIT_RANGE,
});
const diPlusSeries = regimeChart.addLineSeries({
  color: REGIME_COLORS.diPlus,
  lineWidth: 1,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
  autoscaleInfoProvider: UNIT_RANGE,
});
const diMinusSeries = regimeChart.addLineSeries({
  color: REGIME_COLORS.diMinus,
  lineWidth: 1,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
  autoscaleInfoProvider: UNIT_RANGE,
});
const chopSeries = regimeChart.addLineSeries({
  color: REGIME_COLORS.chop,
  lineWidth: 1,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
  autoscaleInfoProvider: UNIT_RANGE,
});
const erSeries = regimeChart.addLineSeries({
  color: REGIME_COLORS.er,
  lineWidth: 1,
  lineStyle: LWC.LineStyle.Dotted,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
  autoscaleInfoProvider: UNIT_RANGE,
});

/* Threshold guides: ADX 25 (a real trend), choppiness 61.8 / 38.2. */
adxSeries.createPriceLine({ price: 25, color: 'rgba(120,123,134,0.65)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: true });
chopSeries.createPriceLine({ price: 61.8, color: 'rgba(167,139,250,0.4)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false });
chopSeries.createPriceLine({ price: 38.2, color: 'rgba(167,139,250,0.4)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false });
regimeChart.priceScale('right').applyOptions({ scaleMargins: { top: 0.04, bottom: 0.04 } });

/* ------------------------------------------------------------------ */
/* Panel 4 — RSI branch of MTF MACD + RSI v1.1                         */
/* ------------------------------------------------------------------ */

/** Background wash: one bar per candle, tinted by the indicator's RSI colours. */
const divHeatSeries = divChart.addHistogramSeries({
  priceLineVisible: false,
  lastValueVisible: false,
  priceFormat: { type: 'price', precision: 0, minMove: 1 },
});

const divRsiSeries = divChart.addLineSeries({
  color: '#f0f0f0',
  lineWidth: 1.5,
  priceLineVisible: false,
  lastValueVisible: true,
  crosshairMarkerVisible: true,
  priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
});
const divSmaSeries = divChart.addLineSeries({
  color: 'rgba(220,220,0,0.85)',
  lineWidth: 2,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});
// Stochastic RSI is drawn as two translucent areas (the indicator fills them),
// not bare lines: the wash is what makes the %K/%D crossing readable at a
// glance on a 0–100 axis. The Settings toggle drops the fill, not the line.
const divStochKSeries = divChart.addAreaSeries({
  lineColor: '#2962ff',
  topColor: 'rgba(41,98,255,0.16)',
  bottomColor: 'rgba(41,98,255,0.01)',
  lineWidth: 1,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});
const divStochDSeries = divChart.addAreaSeries({
  lineColor: '#ff6d00',
  topColor: 'rgba(255,109,0,0.13)',
  bottomColor: 'rgba(255,109,0,0.01)',
  lineWidth: 1,
  priceLineVisible: false,
  lastValueVisible: false,
  crosshairMarkerVisible: false,
});

// Bands from the indicator: 20 / 30 / 50 / 70 / 80.
for (const [price, color, style] of [
  [80, 'rgba(120,123,134,0.55)', LWC.LineStyle.Dashed],
  [70, 'rgba(242,54,69,0.5)', LWC.LineStyle.Dashed],
  [50, 'rgba(120,123,134,0.35)', LWC.LineStyle.Dotted],
  [30, 'rgba(8,153,129,0.5)', LWC.LineStyle.Dashed],
  [20, 'rgba(120,123,134,0.55)', LWC.LineStyle.Dashed],
]) {
  divRsiSeries.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: price === 70 || price === 30 });
}
divChart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
// Pin the axis to the RSI's 0–100 domain so the 20/30/50/70/80 bands stay put.
divRsiSeries.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) });

/* Divergence trendlines are re-created per render (a handful at most). */
let divLineSeries = [];
let divPriceLines = [];

/* Filled divergence boxes + on-pane labels, painted as series primitives. The
   same signals appear as a box on the RSI pane (labelled Bullish/Bearish) and
   on the price pane (labelled with the % move). */
const divOverlay = createDivergenceOverlay({
  chart: divChart,
  series: divRsiSeries,
  getScale: () => state.uiScale,
  showBoxes: () => state.settings.showDivBoxes,
  showLabels: () => state.settings.showDivLabels,
  mode: 'rsi',
});
const divPriceOverlay = createDivergenceOverlay({
  chart: priceChart,
  series: candleSeries,
  getScale: () => state.uiScale,
  showBoxes: () => state.settings.showDivBoxes,
  showLabels: () => state.settings.showDivLabels,
  mode: 'price',
});

/*
 * Declarative pane overlays, for the shapes the four indicators draw that have no
 * series equivalent: the trendbox channel fill, trade boxes with their % gain,
 * the uptrend box inside the MACD pane, the oscillator body fill and the 15m
 * pane background. The layers are rebuilt on every render and read lazily by
 * the primitive, so panning and zooming need no extra bookkeeping.
 */
let priceLayers = [];
let macdLayers = [];
let regimeLayers = [];
let divLayers = [];
/** Edge rails (the threshold dots) — a second overlay, above the volume. */
let edgeLayers = [];

const priceShapes = createPaneOverlay({
  chart: priceChart,
  series: candleSeries,
  getLayers: () => priceLayers,
  getScale: () => state.uiScale,
});
/* The threshold dots ride on the volume series rather than the candles: the
   volume histogram is drawn later, so a rail attached to the candles would be
   buried under it at the bottom edge. */
const edgeShapes = createPaneOverlay({
  chart: priceChart,
  series: volumeSeries,
  getLayers: () => edgeLayers,
  getScale: () => state.uiScale,
});
const macdShapes = createPaneOverlay({
  chart: macdChart,
  series: macdSeries,
  getLayers: () => macdLayers,
  getScale: () => state.uiScale,
});
const divShapes = createPaneOverlay({
  chart: divChart,
  series: divRsiSeries,
  getLayers: () => divLayers,
  getScale: () => state.uiScale,
});
/* Regime radar wash, the +DI/−DI ribbon and the squeeze dots. Attached to
   the ADX line, whose 0–100 scale the band coordinates use. */
const regimeShapes = createPaneOverlay({
  chart: regimeChart,
  series: adxSeries,
  getLayers: () => regimeLayers,
  getScale: () => state.uiScale,
});

/* Volume profile docked to the right edge of the price pane. It reads the
   visible logical range at paint time, so panning and zooming rebuild it from
   the bars on screen; colours come from the skin's up/down/accent. */
const volumeProfile = createVolumeProfile({
  chart: priceChart,
  series: candleSeries,
  getCandles: () => state.candles,
  getSettings: () => state.settings,
  getColors: () => chartPalette,
  getScale: () => state.uiScale,
});

/* Price-pane overlays from indicator 2: EMAs + range box */

const EMA_STYLE = [
  [20, '#f23645'],
  [50, '#ff9800'],
  [100, '#00ffff'],
  [200, '#2962ff'],
];
const emaOverlays = {};
for (const [len, color] of EMA_STYLE) {
  emaOverlays[len] = priceChart.addLineSeries({
    color,
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });
}

const boxTopSeries = priceChart.addLineSeries({ color: 'rgba(93,85,96,0.9)', lineWidth: 1, lineStyle: LWC.LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const boxMidSeries = priceChart.addLineSeries({ color: 'rgba(93,85,96,0.55)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
const boxBottomSeries = priceChart.addLineSeries({ color: 'rgba(93,85,96,0.9)', lineWidth: 1, lineStyle: LWC.LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });

// Only the candles and the momentum line carry a last-value pill.
for (const s of [...Object.values(emaOverlays), boxTopSeries, boxMidSeries, boxBottomSeries]) {
  s.applyOptions({ lastValueVisible: false, priceLineVisible: false });
}

/* Synced time axis */
let syncingRange = false;
const ALL_CHARTS = [priceChart, macdChart, regimeChart, divChart];
for (const chart of ALL_CHARTS) {
  chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (!range || syncingRange) return;
    syncingRange = true;
    for (const other of ALL_CHARTS) {
      if (other !== chart) other.timeScale().setVisibleLogicalRange(range);
    }
    syncingRange = false;
  });
}

/* Synced crosshair */
let crosshairLock = false;
for (const chart of ALL_CHARTS) {
  chart.subscribeCrosshairMove((param) => {
    if (crosshairLock) return;
    crosshairLock = true;
    try {
      if (!param || !param.time || !param.point) {
        for (const c of ALL_CHARTS) if (c !== chart) c.clearCrosshairPosition();
        updateHeaderFromCandle(null);
        return;
      }
      const time = param.time;
      const targets = [
        [priceChart, candleSeries],
        [macdChart, macdSeries],
        [regimeChart, adxSeries],
        [divChart, divRsiSeries],
      ];
      for (const [c, series] of targets) {
        if (c === chart) continue;
        const point = seriesDataAt(series, time);
        if (Number.isFinite(point)) c.setCrosshairPosition(point, time, series);
      }
      updateHeaderFromCandle(time);
    } finally {
      crosshairLock = false;
    }
  });
}

let priceSeriesCache = new Map();
let macdSeriesCache = new Map();
let adxSeriesCache = new Map();

function seriesDataAt(series, time) {
  let map = null;
  if (series === candleSeries) map = priceSeriesCache;
  else if (series === macdSeries) map = macdSeriesCache;
  else if (series === adxSeries) map = adxSeriesCache;
  return map ? map.get(time) : undefined;
}

function rebuildCacheMaps(macdModel, regimeModel) {
  priceSeriesCache = new Map(state.candles.map((c) => [c.time, c.close]));
  if (macdModel) {
    macdSeriesCache = new Map(state.candles.map((c, i) => [c.time, macdModel.macd[i]]));
  }
  if (regimeModel) {
    adxSeriesCache = new Map(state.candles.map((c, i) => [c.time, regimeModel.adx[i]]));
  }
}

/* Resize */
const CHART_HOSTS = [
  [priceChart, chartHosts.price],
  [macdChart, chartHosts.macd],
  [regimeChart, chartHosts.regime],
  [divChart, chartHosts.div],
];

function resizeCharts() {
  for (const [chart, host] of CHART_HOSTS) {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w > 0 && h > 0) chart.applyOptions({ width: w, height: h });
  }
  requestAnimationFrame(syncAxisWidth);
}

const ro = new ResizeObserver(() => {
  resizeCharts();
  requestAnimationFrame(syncAxisWidth);
});
for (const host of Object.values(chartHosts)) ro.observe(host);

/* ------------------------------------------------------------------ */
/* Panel layout — draggable dividers and foldable indicator panes      */
/* ------------------------------------------------------------------ */

const chartsEl = $('.charts');
const workspaceEl = $('.workspace');
const panes = {
  price: $('#pane-price'),
  macd: $('#pane-macd'),
  regime: $('#pane-regime'),
  div: $('#pane-div'),
};

/**
 * Push the state into the grid. Pane sizes are weights (fr), so this is all it
 * takes to resize a pane: a drag only rewrites two numbers.
 */
function applyLayout({ resize = true } = {}) {
  chartsEl.style.setProperty('--chart-rows', rowTemplate(state.layout));

  for (const id of FOLDABLE) {
    const folded = Boolean(state.layout.folded[id]);
    const pane = panes[id];
    if (pane) pane.classList.toggle('is-folded', folded);
    const btn = document.querySelector(`.fold-btn[data-fold="${id}"]`);
    if (btn) {
      btn.setAttribute('aria-expanded', String(!folded));
      btn.title = t(folded ? 'pane.unfold' : 'pane.fold', { n: PANE_IDS.indexOf(id) + 1 });
    }
  }

  applyRailWidth();
  if (resize) requestAnimationFrame(resizeCharts);
}

function applyRailWidth() {
  // Below the stacked breakpoint the rail is full width; leave the CSS in charge.
  if (window.innerWidth < 900) {
    workspaceEl.style.removeProperty('--rail-w');
    return;
  }
  workspaceEl.style.setProperty('--rail-w', `${clampRail(state.layout.rail, window.innerWidth)}px`);
}

function setFolded(id, folded) {
  if (!FOLDABLE.includes(id)) return;
  if (Boolean(state.layout.folded[id]) === Boolean(folded)) return;
  state.layout.folded = { ...state.layout.folded, [id]: Boolean(folded) };
  applyLayout();
  saveState();
  // A folded panel is suspended (see renderAll). Opening it again has to
  // rebuild its model and repaint it at once, not wait for the next tick —
  // and panel 2 also needs its timeframe matrix fetched again.
  if (!folded && state.candles.length) {
    if (id === 'macd') loadMtf();
    renderAll({ fresh: true });
  }
}

function togglePanel(id) {
  setFolded(id, !state.layout.folded[id]);
}

/* Drag plumbing shared by the four pane splitters and the rail splitter. */
function beginSplitDrag(el, e, onMove, onEnd) {
  const move = (ev) => onMove(ev);
  const finish = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', finish);
    el.removeEventListener('pointercancel', finish);
    el.classList.remove('is-dragging');
    try {
      if (el.hasPointerCapture && el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    onEnd();
  };
  el.classList.add('is-dragging');
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
  try {
    el.setPointerCapture?.(e.pointerId);
  } catch {
    /* capture unavailable — plain listeners still work */
  }
}

/** The two open panes a splitter can redistribute between. */
function splitPair(layout, above, below) {
  const ai = PANE_IDS.indexOf(above);
  const bi = PANE_IDS.indexOf(below);
  const a = layout.folded[above] ? neighbourPane(layout, ai, -1) : above;
  const b = layout.folded[below] ? neighbourPane(layout, bi, 1) : below;
  return a && b && a !== b ? { a, b } : null;
}

function nudgeSplit(el, dir) {
  const info = parseSplit(el.dataset.split);
  if (!info) return;
  const step = 24;

  if (info.rail) {
    const dx = dir === 'left' ? step : dir === 'right' ? -step : 0;
    if (!dx) return;
    state.layout.rail = clampRail(state.layout.rail + dx, window.innerWidth);
    applyRailWidth();
    saveState();
    requestAnimationFrame(resizeCharts);
    return;
  }

  const pair = splitPair(state.layout, info.above, info.below);
  if (!pair) return;
  const dy = dir === 'up' ? -step : dir === 'down' ? step : 0;
  if (!dy) return;
  const available = paneAreaPx(chartsEl.clientHeight, state.layout);
  const next = resizePair(state.layout.rows, pair.a, pair.b, dy, available, MIN_PANE_PX);
  if (!next) return;
  state.layout.rows = { ...state.layout.rows, ...next };
  applyLayout();
  saveState();
}

function initSplitters() {
  document.querySelectorAll('.split').forEach((el) => {
    const info = parseSplit(el.dataset.split);
    if (!info) return;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.focus({ preventScroll: true });

      if (info.rail) {
        const startX = e.clientX;
        const startW = state.layout.rail;
        beginSplitDrag(
          el,
          e,
          (ev) => {
            state.layout.rail = clampRail(startW - (ev.clientX - startX), window.innerWidth);
            applyRailWidth();
            resizeCharts();
          },
          () => {
            saveState();
            resizeCharts();
          },
        );
        return;
      }

      const pair = splitPair(state.layout, info.above, info.below);
      if (!pair) return;
      const startY = e.clientY;
      const startRows = { ...state.layout.rows };
      const available = paneAreaPx(chartsEl.clientHeight, state.layout);

      beginSplitDrag(
        el,
        e,
        (ev) => {
          const next = resizePair(startRows, pair.a, pair.b, ev.clientY - startY, available, MIN_PANE_PX);
          if (!next) return;
          state.layout.rows = { ...state.layout.rows, ...next };
          applyLayout({ resize: false });
          resizeCharts();
        },
        () => {
          saveState();
          resizeCharts();
        },
      );
    });

    el.addEventListener('keydown', (e) => {
      const keys = info.rail ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      if (!keys.includes(e.key)) {
        if (e.key === 'Home' || e.key === 'Enter') {
          e.preventDefault();
          resetLayout();
        }
        return;
      }
      e.preventDefault();
      nudgeSplit(el, e.key.replace('Arrow', '').toLowerCase());
    });

    el.addEventListener('dblclick', resetLayout);
  });
}

function resetLayout() {
  state.layout.rows = { ...DEFAULT_LAYOUT.rows };
  state.layout.rail = DEFAULT_LAYOUT.rail;
  applyLayout();
  saveState();
  setStatus(t('status.reset'));
  setTimeout(() => setStatus(''), 1400);
}

/* Canvas / dpr / container size all change without a chart event; re-fit. */
let resizeTimer = null;
window.addEventListener('resize', () => {
  applyRailWidth();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    applyLayout();
    resizeCharts();
    if (drawingLayer) drawingLayer.redraw();
  }, 120);
});

/* ------------------------------------------------------------------ */
/* Drawing tools                                                       */
/* ------------------------------------------------------------------ */

/* Drawings are a visitor's own work, so they live under the profile key too. */
const DRAW_KEY = profileKey('drawings.v1');
const DRAW_KEY_LEGACY = 'nv.drawings.v1';
const MAX_SHAPES_PER_VIEW = 400;

const drawToolsEl = $('#draw-tools');
const drawCanvas = $('#draw-canvas');

/** Shapes live per symbol + timeframe, because that is what they are anchored to. */
let drawingsStore = {};
try {
  // Same rule as loadState: only the first profile adopts the old global
  // drawings; a profile made later is someone else and starts clean.
  const legacy = FIRST_PROFILE ? localStorage.getItem(DRAW_KEY_LEGACY) : null;
  const raw = JSON.parse(localStorage.getItem(DRAW_KEY) || legacy || '{}');
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) drawingsStore = raw;
} catch {
  drawingsStore = {};
}

const drawingsViewKey = () => `${state.symbol}|${state.tf}`;

/** Colours for the overlay, kept in step with the active skin by applyChartTheme. */
let chartPalette = { up: COLORS.up, down: COLORS.down, accent: COLORS.accent };

const drawingLayer = createDrawingLayer({
  chart: priceChart,
  series: candleSeries,
  host: chartHosts.price,
  canvas: drawCanvas,
  getTimes: () => state.candles.map((c) => c.time),
  getColors: () => chartPalette,
  getScale: () => state.uiScale,
  onChange: (shapes) => {
    // Persist on every committed edit; a delete removes the key entirely.
    if (shapes.length) drawingsStore[drawingsViewKey()] = shapes.slice(-MAX_SHAPES_PER_VIEW);
    else delete drawingsStore[drawingsViewKey()];
    try {
      localStorage.setItem(DRAW_KEY, JSON.stringify(drawingsStore));
    } catch {
      /* quota / private mode — the drawings still work for this session */
    }
    updateDrawToolbar();
  },
});

drawingLayer.onToolChange = () => updateDrawToolbar();
drawingLayer.onHistory = () => updateDrawToolbar();

/** Load the shapes belonging to whatever the charts are showing. */
function loadDrawingsForView() {
  drawingLayer.setShapes(drawingsStore[drawingsViewKey()] || []);
  updateDrawToolbar();
}

function updateDrawToolbar() {
  if (!drawToolsEl) return;
  const tool = drawingLayer.getTool();
  drawToolsEl.classList.toggle('has-tool', tool !== 'cursor');
  drawToolsEl.querySelectorAll('[data-tool]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  });
  drawToolsEl.querySelectorAll('[data-draw-action="undo"]').forEach((b) => (b.disabled = !drawingLayer.canUndo()));
  drawToolsEl.querySelectorAll('[data-draw-action="redo"]').forEach((b) => (b.disabled = !drawingLayer.canRedo()));
  const hide = drawToolsEl.querySelector('[data-draw-action="hide"]');
  if (hide) hide.setAttribute('aria-pressed', String(drawingLayer.isHidden()));
  drawToolsEl.querySelectorAll('.draw-swatch').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.color === drawingLayer.getColor()));
  });
}

function renderDrawColors() {
  const box = $('#draw-colors');
  if (!box) return;
  box.innerHTML = DRAW_COLORS.map(
    (c) =>
      `<button class="draw-swatch" data-color="${c.value}" style="--sw:${c.value}" ` +
      `title="${c.label}" aria-label="${c.label} drawing colour" aria-pressed="false"></button>`,
  ).join('');
}

function initDrawingTools() {
  renderDrawColors();
  if (!drawToolsEl) return;

  drawToolsEl.addEventListener('click', (e) => {
    const toolBtn = e.target.closest('[data-tool]');
    if (toolBtn) {
      const tool = toolBtn.dataset.tool;
      drawingLayer.setTool(drawingLayer.getTool() === tool && tool !== 'cursor' ? 'cursor' : tool);
      return;
    }

    const swatch = e.target.closest('[data-color]');
    if (swatch) {
      drawingLayer.setColor(swatch.dataset.color);
      updateDrawToolbar();
      return;
    }

    const action = e.target.closest('[data-draw-action]')?.dataset.drawAction;
    if (!action) return;
    if (action === 'undo') drawingLayer.undo();
    else if (action === 'redo') drawingLayer.redo();
    else if (action === 'hide') drawingLayer.toggleHidden();
    else if (action === 'clear') {
      const key = drawingsViewKey();
      if (drawingLayer.clearAll()) {
        delete drawingsStore[key];
        setStatus(t('status.cleared', { symbol: state.symbol, tf: state.tf }));
        setTimeout(() => setStatus(''), 1600);
      }
    }
    updateDrawToolbar();
  });

  drawToolsEl.addEventListener('keydown', (e) => {
    // Keep the toolbar's own arrow-key focus navigation, but don't let the
    // chart shortcuts fire while a button has focus.
    if (e.key === ' ') e.stopPropagation();
  });

  updateDrawToolbar();
}

/** One rAF loop for the overlay: cheap no-op while the chart is still. */
let drawLoopStarted = false;
function startDrawLoop() {
  if (drawLoopStarted) return;
  drawLoopStarted = true;
  const frame = () => {
    if (!document.hidden) {
      try {
        drawingLayer.tick();
      } catch {
        /* a chart mid-teardown must not kill the loop */
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/**
 * Build series data that is exactly as long as the candle array.
 *
 * The chart library supports "whitespace" points — an object with only a
 * `time` — which occupy the time axis without drawing a value. Using them for
 * warm-up bars (MACD needs ~35 bars before its first value, RSI ~14) keeps
 * every series on the same time domain.
 *
 * This matters because the three panes share a *logical* (index-based) range.
 * If a pane's series is shorter, index N means a different time in each pane,
 * the panes drift apart, and a dead gap opens at the right edge.
 */
const seriesData = (candles, valueAt, extra) =>
  candles.map((c, i) => {
    const v = valueAt(c, i);
    return Number.isFinite(v) ? { time: c.time, value: v, ...(extra ? extra(i) : null) } : { time: c.time };
  });

const lineData = (candles, arr) => seriesData(candles, (c, i) => (arr ? arr[i] : NaN));

const rgbCss = (r, g, b, a = 1) =>
  `rgba(${Math.round(Math.min(255, Math.max(0, r)))},${Math.round(Math.min(255, Math.max(0, g)))},${Math.round(Math.min(255, Math.max(0, b)))},${a})`;

/**
 * RSI heat tint, from v1.1's colour block:
 *   >= 70  red, strengthening as the RSI rises   (opacity 100-…)
 *   <= 30  green, strengthening as the RSI falls
 *   middle rgb(100-rsi, rsi, rsi/2)
 *
 * The indicator's fills sit at an opacity that would swallow the RSI and
 * stochastic lines underneath, so the tints are capped at a readable level —
 * same hue and direction, lighter weight.
 */
function rsiHeatColor(v) {
  if (!Number.isFinite(v)) return null;
  if (v >= 70) return rgbCss(255, 0, 0, Math.min(0.22, ((v - 70) * 3) / 100));
  if (v <= 30) return rgbCss(0, 255, 0, Math.min(0.22, (1 - (v * 3) / 100) * 0.6));
  return rgbCss(100 - v, v, v / 2, 0.07);
}

/** Panel 4: RSI + SMA + stochastic RSI + regression divergence lines. */
/**
 * Panel 4, and the parts of it that hang off the price pane.
 *
 * `pane: false` is the folded case: none of this panel's own series are
 * written, but the projections it draws on the price chart are still kept in
 * step, because they belong to the chart that is visible.
 */
function renderDivergence(div, { pane = true, tail = false } = {}) {
  const candles = state.candles;
  const lastBar = candles[candles.length - 1];
  const lastI = candles.length - 1;

  const s = state.settings;
  if (pane) {
    if (tail && lastBar) {
      /* The forming bar, in place (see renderPrice). */
      if (!s.hideRsiHeatmap) {
        updatePoint(
          divHeatSeries,
          lastBar.time,
          Number.isFinite(div.rsi[lastI]) ? 100 : NaN,
          { color: rsiHeatColor(div.rsi[lastI]) },
        );
      }
      updatePoint(divRsiSeries, lastBar.time, div.rsi[lastI], { color: div.rsiColors[lastI] || '#c8c8c8' });
      if (s.enableRsiSma) updatePoint(divSmaSeries, lastBar.time, div.sma[lastI]);
      if (s.showSrsig) {
        updatePoint(divStochKSeries, lastBar.time, div.stochK[lastI]);
        updatePoint(divStochDSeries, lastBar.time, div.stochD[lastI]);
      }
    } else {
      divHeatSeries.setData(
        s.hideRsiHeatmap
          ? []
          : seriesData(candles, (c, i) => (Number.isFinite(div.rsi[i]) ? 100 : NaN), (i) => ({ color: rsiHeatColor(div.rsi[i]) })),
      );
      // The RSI line carries the indicator's own zone colours per bar.
      divRsiSeries.setData(
        candles.map((c, i) =>
          Number.isFinite(div.rsi[i]) ? { time: c.time, value: div.rsi[i], color: div.rsiColors[i] || '#c8c8c8' } : { time: c.time },
        ),
      );
      divSmaSeries.setData(s.enableRsiSma ? seriesData(candles, (c, i) => div.sma[i]) : []);
      divStochKSeries.setData(s.showSrsig ? seriesData(candles, (c, i) => div.stochK[i]) : []);
      divStochDSeries.setData(s.showSrsig ? seriesData(candles, (c, i) => div.stochD[i]) : []);
    }

    // Stochastic RSI background band (the indicator fills 20…80 in translucent
    // blue), plus the divergence boxes' pane. Both are static or data-driven
    // shapes, so they live in the overlay rather than in a series.
    divLayers = [];
    if (s.showSrsig && candles.length > 1) {
      divLayers.push({
        kind: 'box',
        t1: candles[0].time,
        t2: candles[candles.length - 1].time,
        v1: 80,
        v2: 20,
        fill: 'rgba(33,150,243,0.10)',
      });
    }
    divShapes.redraw();

    // Areas on/off without losing the lines.
    const areaFill = state.settings.showStochAreas;
    divStochKSeries.applyOptions({
      topColor: areaFill ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0)',
      bottomColor: areaFill ? 'rgba(41,98,255,0.01)' : 'rgba(41,98,255,0)',
    });
    divStochDSeries.applyOptions({
      topColor: areaFill ? 'rgba(255,109,0,0.13)' : 'rgba(255,109,0,0)',
      bottomColor: areaFill ? 'rgba(255,109,0,0.01)' : 'rgba(255,109,0,0)',
    });
  }

  // Boxes and labels for the same signals, on both panes. The indicator gates
  // the whole divergence block on show_rsi_div, so nothing is drawn when it
  // is switched off.
  const recent = s.showRsiDiv ? div.signals.slice(-8) : [];
  if (pane) divOverlay.setSignals(recent);
  divPriceOverlay.setSignals(recent);

  /* The trendlines are a *pool*, not a rebuild.
   *
   * These used to be removed and added again on every repaint — sixteen series
   * appearing and disappearing on the price chart and this pane several times a
   * second, each add forcing the chart to re-measure its price scale. Signals
   * only change when a bar closes, so the lines are kept and re-pointed: one
   * `setData` of two points instead of a remove/add pair. */
  if (tail) return; // the last bar cannot add or move a divergence signal

  // RSI-side trendlines (the indicator's colorLineBullish/BearishRSI).
  if (pane) trimLinePool(divChart, divLineSeries, recent.length);

  // Price-side projections — drawn on the main chart, which is what makes a
  // divergence unmissable.
  const priced = s.showDivOverlays
    ? recent.filter((sig) => Number.isFinite(sig.priceFrom) && Number.isFinite(sig.priceTo))
    : [];
  trimLinePool(priceChart, divPriceLines, priced.length);

  recent.forEach((sig, n) => {
    const isBull = sig.kind === 'bull';
    // RSI-side lines: the indicator's colorLineBullishRSI / colorLineBearishRSI
    // (green / red). The price overlay deliberately uses the MIRROR colours
    // (colorLineBullishPrice is red, colorLineBearishPrice green), which is a
    // signature of this indicator — a bullish divergence paints a green RSI line
    // and a red price line.
    if (pane) {
      const line =
        divLineSeries[n] ||
        (divLineSeries[n] = divChart.addLineSeries({
          color: isBull ? '#00ff00' : '#ff0000',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        }));
      line.applyOptions({ color: isBull ? '#00ff00' : '#ff0000' });
      line.setData([
        { time: sig.from.time, value: sig.from.rsi },
        { time: sig.to.time, value: sig.to.rsi },
      ]);
    }
  });

  // Same two bars, at the regression price levels. Solid, to match the RSI
  // line: as a dashed line the red projection read as a dotted rule rather
  // than the divergence it is measuring. Focus mode leaves the pool in place
  // and hides it, so leaving focus costs nothing.
  priced.forEach((sig, n) => {
    const isBull = sig.kind === 'bull';
    const line =
      divPriceLines[n] ||
      (divPriceLines[n] = priceChart.addLineSeries({
        color: isBull ? '#ff0000' : '#00ff00',
        lineWidth: 2,
        lineStyle: LWC.LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      }));
    line.applyOptions({ color: isBull ? '#ff0000' : '#00ff00', visible: !state.focus });
    line.setData([
      { time: sig.from.time, value: sig.priceFrom },
      { time: sig.to.time, value: sig.priceTo },
    ]);
  });
}

/**
 * Grow or shrink a pool of overlay lines to `n`.
 *
 * The chart library has no "hide a series", only remove or `visible: false`;
 * removing is what made every repaint expensive, so the pool keeps its series
 * and only trims the surplus when there are fewer signals than before.
 */
function trimLinePool(chart, pool, n) {
  while (pool.length > n) {
    const line = pool.pop();
    try {
      chart.removeSeries(line);
    } catch {
      /* already gone */
    }
  }
}

function renderPrice(momModel, { tail = false } = {}) {
  const candles = state.candles;
  const last = candles[candles.length - 1];
  const s0 = state.settings;
  // `vwapMode` is none | session | week (VWAP 1 / VWAP 2 in Settings).
  const vwapAnchor = VWAP_MODES[s0.vwapMode] ? s0.vwapMode : null;
  const barVolumeColor = (c) => (c.close >= c.open ? 'rgba(8,153,129,0.45)' : 'rgba(242,54,69,0.45)');

  if (tail && last) {
    /* The forming bar, in place: one point per series, nothing reallocated. */
    candleSeries.update(last);
    lineSeries.update({ time: last.time, value: last.close });
    volumeSeries.update({ time: last.time, value: last.volume, color: barVolumeColor(last) });
    if (vwapAnchor) {
      const pts = computeVwap({ candles, period: s0.vwapPeriod, anchor: vwapAnchor }).points;
      if (pts.length) vwapSeries.update(pts[pts.length - 1]);
    }
    if (momModel) {
      for (const [len, series] of Object.entries(emaOverlays)) {
        updatePoint(series, last.time, momModel.emas[`e${len}`][candles.length - 1]);
      }
      if (!s0.hideRangeBox) {
        const box = momModel.box;
        updatePoint(boxTopSeries, last.time, box.top[candles.length - 1]);
        updatePoint(boxMidSeries, last.time, box.mid[candles.length - 1]);
        updatePoint(boxBottomSeries, last.time, box.bottom[candles.length - 1]);
      }
    }
    return;
  }

  candleSeries.setData(candles);
  lineSeries.setData(candles.map((c) => ({ time: c.time, value: c.close })));

  // VWAP: the last `period` bars only, each point with its own colour.
  vwapSeries.setData(
    vwapAnchor ? computeVwap({ candles, period: s0.vwapPeriod, anchor: vwapAnchor }).points : [],
  );

  volumeSeries.setData(candles.map((c) => ({ time: c.time, value: c.volume, color: barVolumeColor(c) })));

  if (momModel) {
    for (const [len, series] of Object.entries(emaOverlays)) {
      series.setData(lineData(candles, momModel.emas[`e${len}`]));
      // Keep the price axis clean: no last-value pill, no price line.
      series.applyOptions({ lastValueVisible: false, priceLineVisible: false });
    }
    const box = momModel.box;
    const showBox = !state.settings.hideRangeBox;
    // "Highlight Box Breaks" decides whether a broken box takes the green /
    // red tint or stays neutral.
    const broken = state.settings.highlightBreak ? box.broken : null;
    const color = broken === 'up' ? 'rgba(8,153,119,0.95)' : broken === 'down' ? 'rgba(242,54,69,0.95)' : 'rgba(88,73,90,0.95)';
    boxTopSeries.applyOptions({ color });
    boxBottomSeries.applyOptions({ color });
    boxMidSeries.applyOptions({ color: color.replace(/0\.9\d\)/, '0.5)') });
    boxTopSeries.setData(showBox ? box.top : []);
    boxMidSeries.setData(showBox ? box.mid : []);
    boxBottomSeries.setData(showBox ? box.bottom : []);
  }

  // The price format follows the instrument's magnitude, not the tick, so it
  // only needs rewriting when the digit count actually changes (a symbol load
  // or a float past a decade boundary).
  if (last) {
    const digits = priceDigits(last.close);
    if (digits !== renderPrice._digits) {
      renderPrice._digits = digits;
      candleSeries.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: Math.pow(10, -digits) } });
    }
  }
}

/**
 * The price axis auto-sizes to its widest label ("58,000.00" is wider than
 * "500.00"), so the three plot areas would end at slightly different x and a
 * given bar would not sit in the same column across panes. Pin the two
 * oscillator axes to the price pane's width so the columns line up exactly.
 * Oscillator labels are far narrower, so the minimum is always the one that
 * wins there.
 */
function syncAxisWidth() {
  try {
    const w = priceChart.priceScale('right').width();
    if (!Number.isFinite(w) || w <= 0) return;
    const minimumWidth = Math.ceil(w);
    if (minimumWidth === syncAxisWidth._last) return;
    syncAxisWidth._last = minimumWidth;
    macdChart.applyOptions({ rightPriceScale: { minimumWidth } });
    regimeChart.applyOptions({ rightPriceScale: { minimumWidth } });
    divChart.applyOptions({ rightPriceScale: { minimumWidth } });
  } catch {
    /* layout not ready yet */
  }
}

function priceDigits(v) {
  const abs = Math.abs(v);
  if (abs < 0.0001) return 8;
  if (abs < 0.01) return 6;
  if (abs < 1) return 5;
  if (abs < 100) return 4;
  return 2;
}

function renderMacd(model, { tail = false } = {}) {
  const candles = state.candles;
  const s = state.settings;
  const last = candles[candles.length - 1];
  const i = candles.length - 1;

  if (tail && last) {
    /* The forming bar, in place (see renderPrice). */
    updatePoint(histSeries, last.time, model.hist[i], model.colors[i] ? { color: model.colors[i] } : null);
    updatePoint(macdSeries, last.time, model.macd[i]);
    updatePoint(signalSeries, last.time, model.signal[i]);
    updatePoint(
      emaHistSeries,
      last.time,
      model.ema[i],
      Number.isFinite(model.ema[i]) ? { color: model.ema[i] > 0 ? COLORS.emaUp : COLORS.emaDown } : null,
    );
    if (s.enableRangeOsc) {
      updatePoint(oscSeries, last.time, model.osc[i], { color: model.oscColor[i] || 'rgba(41,98,255,0.85)' });
    }
  } else {
    histSeries.setData(seriesData(candles, (c, j) => model.hist[j], (j) => ({ color: model.colors[j] })));
    macdSeries.setData(seriesData(candles, (c, j) => model.macd[j]));
    signalSeries.setData(seriesData(candles, (c, j) => model.signal[j]));

    // One point per bar with its own colour — the sign decides the colour but
    // the line never breaks, so it crosses zero instead of flattening at it.
    emaHistSeries.setData(
      candles.map((c, j) =>
        Number.isFinite(model.ema[j])
          ? { time: c.time, value: model.ema[j], color: model.ema[j] > 0 ? COLORS.emaUp : COLORS.emaDown }
          : { time: c.time },
      ),
    );
    oscSeries.setData(
      s.enableRangeOsc
        ? candles.map((c, j) =>
            Number.isFinite(model.osc[j])
              ? { time: c.time, value: model.osc[j], color: model.oscColor[j] || 'rgba(41,98,255,0.85)' }
              : { time: c.time },
          )
        : [],
    );
  }

  /* Pane decorations: the 15m background wash, the uptrend box, the
     oscillator body fill and the trendbox channel on the price pane. */

  macdLayers = [];
  // One full-height band per bar, only while the 15m TF is on.
  if (s.enableBackground && s.enable15m) {
    for (let i = 0; i < candles.length; i++) {
      const col = model.bgColors[i];
      if (!col) continue;
      const t2 = candles[i + 1] ? candles[i + 1].time : candles[i].time + (TF_SECONDS[state.tf] || 3600);
      macdLayers.push({ kind: 'vband', t1: candles[i].time, t2, color: col });
    }
  }

  /* Trade-result regions, drawn full height in the MACD pane (+100 … -100).
   *
   * These are the wide green / red bands behind the histogram, one per run of
   * the entry/exit state machine, each labelled with its percentage. They are
   * the *pane's* background, so "Enable background" owns them — the switch
   * used to gate only the 15m wash, which is off by default, so turning it off
   * appeared to do nothing. Turning it off now clears the pane completely; the
   * same regions on the price chart stay under "Draw buy / trade boxes". */
  if (s.drawBuyBox && s.enableBackground) {
    for (const b of model.upBoxes) {
      const left = candles[b.from];
      const right = candles[b.to];
      if (!left || !right) continue;
      const win = b.pct >= 0;
      macdLayers.push({
        kind: 'box',
        t1: left.time,
        t2: right.time,
        v1: 100,
        v2: -100,
        fill: win ? 'rgba(0,255,0,0.08)' : 'rgba(255,0,0,0.08)',
        border: win ? 'rgba(0,255,0,0.3)' : 'rgba(255,0,0,0.3)',
        label: Number.isFinite(b.pct) ? `${Math.round(b.pct)}%` : null,
        labelBg: 'rgba(0,0,0,0.55)',
      });
    }
  }

  // fill(osc_, zero_, …): one translucent body per run of equal colour.
  if (s.enableRangeOsc) {
    let run = null;
    for (let i = 0; i < candles.length; i++) {
      const col = Number.isFinite(model.osc[i]) ? model.oscColor[i] : null;
      if (!col) {
        if (run) {
          macdLayers.push(run);
          run = null;
        }
        continue;
      }
      if (run && run.color === toRgbaLocal(col, 0.3)) {
        run.points.push({ time: candles[i].time, value: model.osc[i] });
      } else {
        if (run) macdLayers.push(run);
        run = { kind: 'fill', base: 0, color: toRgbaLocal(col, 0.3), points: [{ time: candles[i].time, value: model.osc[i] }] };
      }
    }
    if (run) macdLayers.push(run);
  }

  macdShapes.redraw();
}

/**
 * Everything the MTF MACD indicator draws on the *price* pane: the trendbox
 * channel, its trade boxes, and the threshold dots on the top rails.
 *
 * This is separate from renderMacd() for one reason: a folded panel still
 * has to leave the price chart correct. The MACD pane can be folded and stay
 * suspended, while its output on the price pane is redrawn every frame like
 * the rest of the price overlays. SuperTrend is drawn here too — it is a
 * price-pane feature that happens to be computed elsewhere in this file.
 */
function renderPriceLayers(model) {
  const candles = state.candles;
  const s = state.settings;
  priceLayers = [];

  if (model && s.enableTrendbox) {
    const tb = model.trendbox;
    const mid = [];
    const up = [];
    const low = [];
    for (let i = 0; i < candles.length; i++) {
      if (!Number.isFinite(tb.trend[i])) continue;
      mid.push({ time: candles[i].time, value: tb.trend[i] });
      up.push({ time: candles[i].time, value: tb.upper[i] });
      low.push({ time: candles[i].time, value: tb.lower[i] });
    }
    if (s.trendChannelFill) {
      const alpha = Math.min(1, Math.max(0.05, (100 - s.trendboxTransparency * 1.5) / 100)) * 0.5;
      // Split the channel into per-direction runs so up and down keep their
      // own green / red tint, as the indicator's trendColor does.
      let start = 0;
      for (let i = 1; i <= candles.length; i++) {
        const same = i < candles.length && tb.dir[i] === tb.dir[start] && Number.isFinite(tb.trend[i]);
        if (!same) {
          if (tb.dir[start] !== 0) {
            const dirCol = tb.dir[start] === 1 ? '#00ff00' : '#ff0000';
            priceLayers.push({
              kind: 'band',
              color: toRgbaLocal(dirCol, alpha),
              upper: up.slice(start, i),
              lower: low.slice(start, i),
            });
          }
          start = i;
        }
      }
    }
    priceLayers.push({ kind: 'line', points: mid, color: 'rgba(120,123,134,0.85)', width: 1 });
  }

  if (model && s.drawBuyBox) {
    for (const b of model.tradeBoxes) {
      const left = candles[b.from];
      const right = candles[b.to];
      if (!left || !right) continue;
      const win = b.pct >= 0;
      priceLayers.push({
        kind: 'box',
        t1: left.time,
        t2: right.time,
        v1: b.top,
        v2: b.bottom,
        fill: win ? 'rgba(0,255,0,0.09)' : 'rgba(255,0,0,0.09)',
        border: win ? 'rgba(0,255,0,0.35)' : 'rgba(255,0,0,0.35)',
        label: Number.isFinite(b.pct) ? `${Math.round(b.pct)}%` : null,
        labelBg: 'rgba(0,0,0,0.6)',
      });
    }
  }

  /* SuperTrend: the stop line drawn as linebr runs, and the state
     fill between ohlc4 and the active stop (`highlightState`).
     Fixed green / red, not the skin's candle colours: the stop is a trend
     call, and it has to read as one even where the candles are teal / salmon. */
  if (s.enableSupertrend && stModel) {
    const upCol = ST_COLORS.up;
    const downCol = ST_COLORS.down;

    for (const run of stopRuns(candles, stModel)) {
      priceLayers.push({
        kind: 'line',
        id: run.dir === 1 ? 'st-long' : 'st-short',
        points: run.points,
        color: run.dir === 1 ? upCol : downCol,
        width: 2,
      });
    }

    if (s.stHighlight) {
      // The filled region is between the
      // stop and price, per direction, broken wherever the plot breaks.
      //
      // The reference chart fills from the stop to the high in a downtrend and
      // from the low to the stop in an uptrend — i.e. the side price is actually
      // trading on, not the ohlc4 mid-line, which floats in the middle of the
      // candles and reads as a ribbon rather than a trend state. So: short runs
      // fill from the stop up to each bar's high, long runs from each bar's low
      // up to the stop.
      let fill = null;
      for (let i = 0; i < candles.length; i++) {
        const v = stModel.line[i];
        const dir = stModel.dir[i];
        if (!Number.isFinite(v)) {
          if (fill) priceLayers.push(fill);
          fill = null;
          continue;
        }
        if (!fill || fill.dir !== dir) {
          if (fill) priceLayers.push(fill);
          fill = {
            kind: 'band',
            id: dir === 1 ? 'st-fill-long' : 'st-fill-short',
            dir,
            color: toRgbaLocal(dir === 1 ? upCol : downCol, 0.22),
            upper: [],
            lower: [],
          };
        }
        // upper must be the higher price on screen (lower y); keep it sorted.
        const edge = dir === 1 ? candles[i].low : candles[i].high;
        fill.upper.push({ time: candles[i].time, value: Math.max(v, edge) });
        fill.lower.push({ time: candles[i].time, value: Math.min(v, edge) });
      }
      if (fill) priceLayers.push(fill);
    }
  }

  /* Threshold plots, on two rails along the top edge of this pane.
     The indicator draws a 5px buy line at high+ATR×offset and a sell line at
     low−ATR×offset on every bar the bullish % is past a threshold. A line
     series would bridge the gaps, and markers carry label text that is already
     crowded, so they are drawn as dots: buys on the upper rail, sells on the
     lower one, both at the top so neither sits over the candles or the volume
     bars. The overlay is attached to the volume series so it paints above them. */
  edgeLayers = [];
  if (model && s.showThresholdShapes && s.showMtfMarkers) {
    for (let i = 0; i < candles.length; i++) {
      const col = model.colors[i];
      if (Number.isFinite(model.threshold.buy[i])) {
        edgeLayers.push({ kind: 'dot', id: 'thr-buy', time: candles[i].time, edge: 'top', color: col, r: 3.2 });
      }
      if (Number.isFinite(model.threshold.sell[i])) {
        edgeLayers.push({ kind: 'dot', id: 'thr-sell', time: candles[i].time, edge: 'top', color: col, r: 3.2, rail: 1 });
      }
    }
  }

  priceShapes.redraw();
  edgeShapes.redraw();
}

/**
 * Paint the Regime radar pane (panel 3).
 *
 * `tail: true` is the forming-bar path: each series gets its newest point via
 * `update`, and the overlay layers (wash, +DI/−DI ribbon, squeeze dots) are
 * rebuilt on the same 250 ms throttle as the price-pane overlays rather than
 * on every tick.
 */
function renderRegime(model, { tail = false } = {}) {
  if (!model) return;
  const candles = state.candles;
  const s = state.settings;
  const i = candles.length - 1;
  const last = candles[i];

  if (tail && last) {
    updatePoint(adxSeries, last.time, model.adx[i]);
    updatePoint(diPlusSeries, last.time, model.diPlus[i]);
    updatePoint(diMinusSeries, last.time, model.diMinus[i]);
    updatePoint(chopSeries, last.time, model.chop[i]);
    updatePoint(erSeries, last.time, model.er[i]);
    if (Date.now() - renderRegime._layersAt > 250) {
      renderRegime._layersAt = Date.now();
      buildRegimeLayers(model);
      regimeShapes.redraw();
    }
    return;
  }

  adxSeries.setData(s.showAdx ? lineData(candles, model.adx) : []);
  diPlusSeries.setData(s.showDi ? lineData(candles, model.diPlus) : []);
  diMinusSeries.setData(s.showDi ? lineData(candles, model.diMinus) : []);
  chopSeries.setData(s.showChop ? lineData(candles, model.chop) : []);
  erSeries.setData(s.showEr ? lineData(candles, model.er) : []);

  buildRegimeLayers(model);
  regimeShapes.redraw();
  renderRegime._layersAt = Date.now();
}

/**
 * Overlay layers for the regime pane: the background wash (one band per
 * regime run), the +DI/−DI ribbon and the squeeze dots on the top rail.
 */
function buildRegimeLayers(model) {
  const candles = state.candles;
  const s = state.settings;
  const n = candles.length;
  const layers = [];
  const span = TF_SECONDS[state.tf] || 3600;

  if (s.showRegimeWash) {
    for (const run of model.runs) {
      const a = candles[run.from];
      const b = candles[run.to];
      if (!a || !b) continue;
      layers.push({
        kind: 'vband',
        id: `regime-${run.kind}`,
        t1: a.time,
        t2: candles[run.to + 1] ? candles[run.to + 1].time : b.time + span,
        color: REGIME_COLORS.wash[run.kind] || REGIME_COLORS.wash.chop,
      });
    }
  }

  if (s.showDi) {
    // The +DI/−DI ribbon: filled between the two lines, green while buyers
    // lead, red while sellers do.
    let seg = null;
    const flush = () => {
      if (seg) {
        layers.push({
          kind: 'band',
          id: seg.up ? 'di-bull' : 'di-bear',
          upper: seg.upper,
          lower: seg.lower,
          color: seg.up ? 'rgba(8,153,129,0.12)' : 'rgba(242,54,69,0.12)',
        });
      }
      seg = null;
    };
    for (let j = 0; j < n; j++) {
      const p = model.diPlus[j];
      const m = model.diMinus[j];
      if (!Number.isFinite(p) || !Number.isFinite(m)) {
        flush();
        continue;
      }
      const up = p >= m;
      if (!seg || seg.up !== up) {
        flush();
        seg = { up, upper: [], lower: [] };
      }
      seg.upper.push({ time: candles[j].time, value: Math.max(p, m) });
      seg.lower.push({ time: candles[j].time, value: Math.min(p, m) });
    }
    flush();
  }

  if (s.showSqueeze) {
    for (let j = 0; j < n; j++) {
      if (model.squeezeOn[j]) {
        layers.push({ kind: 'dot', id: 'sqz-on', time: candles[j].time, edge: 'top', color: REGIME_COLORS.squeeze, r: 2.2 });
      }
      const fire = model.squeezeFire[j];
      if (fire) {
        layers.push({
          kind: 'dot',
          id: 'sqz-fire',
          time: candles[j].time,
          edge: 'top',
          color: fire === 'up' ? COLORS.up : COLORS.down,
          r: 3.4,
          rail: 1,
        });
      }
    }
  }

  regimeLayers = layers;
}

/* Blinking Buy / Sell markers.
 *
 * The chart library draws a marker as a fixed shape + text in one colour and
 * has no animation hook, so the pulse is done by swapping that colour between
 * the full tint and a dimmed one on a slow tick. The arrow and its label share
 * the marker colour, so both blink together. The tick is ~700 ms: fast enough
 * to catch the eye, slow enough not to strobe, and it is switched off entirely
 * for prefers-reduced-motion or when the Settings switch is off.
 */
let blinkPhase = true;
let blinkTimer = null;
let blinkActive = true;

/** The marker colour for this phase: bright, or dimmed to a pulse. */
function blinkDim(color, alpha) {
  if (blinkPhase || !blinkActive) return color;
  return toRgbaLocal(color, alpha);
}

function blinkingEnabled() {
  if (state.settings.stBlink === false) return false;
  try {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return true;
  }
}

/** Start or stop the pulse to match the setting and the motion preference. */
function syncBlink() {
  blinkActive = blinkingEnabled();
  if (!blinkActive) {
    if (blinkTimer) clearInterval(blinkTimer);
    blinkTimer = null;
    blinkPhase = true;
    return;
  }
  if (blinkTimer) return;
  blinkTimer = setInterval(() => {
    if (document.hidden || !model) return;
    blinkPhase = !blinkPhase;
    renderMarkers(model, momModel, divModel);
  }, 700);
  // Under the Node boot tests setInterval returns a Timeout; it must not keep
  // the process alive after the assertions are done.
  if (blinkTimer && typeof blinkTimer.unref === 'function') blinkTimer.unref();
}

/**
 * Everything the marker set depends on.
 *
 * `setMarkers` re-lays out the candle pane, and it was being called on every
 * repaint *and* on every blink — five times a second, whatever had changed.
 * The set only depends on the signal lists, the bar, the switches, the
 * language and the pulse, so those are what it is keyed on.
 */
function markerSignature(model, momModel, divModel) {
  const candles = state.candles;
  const last = candles[candles.length - 1];
  const s = state.settings;
  const tb = model && model.trendbox;
  const momSig = momModel && momModel.signals.length ? momModel.signals[momModel.signals.length - 1].text : '';
  return [
    state.focus ? 'focus' : 'show',
    blinkPhase ? 'b1' : 'b0',
    blinkActive ? 'on' : 'off',
    language(),
    candles.length,
    last ? last.time : 0,
    s.hideMomLabels ? 1 : 0,
    s.hideMomBuySell ? 1 : 0,
    s.enableSupertrend ? 1 : 0,
    s.stLabels ? 1 : 0,
    s.drawBuyBox ? 1 : 0,
    s.enableTrendbox ? 1 : 0,
    s.retestSignals ? 1 : 0,
    s.trendStepSignals ? 1 : 0,
    s.showMtfMarkers ? 1 : 0,
    momModel ? momModel.signals.length : -1,
    momSig,
    stModel ? `${stModel.buys.length}:${stModel.sells.length}` : '-',
    model ? `${model.entries.length}:${model.signals.length}` : '-',
    tb ? `${tb.retestDown.length}:${tb.retestUp.length}:${tb.stepUp.length}:${tb.stepDown.length}` : '-',
    divModel ? divModel.signals.length : -1,
  ].join('|');
}

/**
 * Price chart markers: buy/sell labels from the momentum indicator plus the
 * threshold signals from the MTF MACD indicator.
 */
function renderMarkers(model, momModel, divModel) {
  const candles = state.candles;
  const s = state.settings;
  // Focus mode is "candles only": a live tick would otherwise repaint the
  // labels this mode exists to hide.
  if (state.focus) {
    if (renderMarkers._sig === 'focus') return;
    renderMarkers._sig = 'focus';
    candleSeries.setMarkers([]);
    return;
  }
  const sig = markerSignature(model, momModel, divModel);
  if (sig === renderMarkers._sig) return;
  renderMarkers._sig = sig;
  const markers = [];

  // Momentum buy / sell labels (the indicator's label.new calls). "Hide Labels"
  // hides the price text, "Hide Buy/Sell Labels" removes the labels entirely.
  // The arrow and its text blink together: the marker colour drives both, so
  // the phase swaps a full colour for a dimmed one (see blinkMarkers()).
  if (momModel && !s.hideMomLabels && !s.hideMomBuySell) {
    for (const sig of momModel.signals.slice(-16)) {
      const bright = sig.kind === 'buy' ? '#00b400' : '#b40000';
      markers.push({
        time: candles[sig.index].time,
        position: sig.kind === 'buy' ? 'belowBar' : 'aboveBar',
        color: blinkDim(bright, 0.3),
        shape: sig.kind === 'buy' ? 'arrowUp' : 'arrowDown',
        text: sig.kind === 'buy' ? t('marker.buy') : sig.text.replace(/^Sell/, t('marker.sell')),
      });
    }
  }

  // SuperTrend flips: a dot on the stop, and a Buy / Sell label when the
  // indicator's "Show Buy/Sell Labels" is on. These blink too — a flip is the
  // one moment the overlay is asking to be looked at.
  if (s.enableSupertrend && stModel) {
    for (const sig of stModel.buys.slice(-10)) {
      markers.push({
        time: candles[sig.index].time,
        position: 'belowBar',
        color: blinkDim(ST_COLORS.up, 0.25),
        shape: 'circle',
        size: 1,
        text: s.stLabels ? t('marker.buy') : '',
      });
    }
    for (const sig of stModel.sells.slice(-10)) {
      markers.push({
        time: candles[sig.index].time,
        position: 'aboveBar',
        color: blinkDim(ST_COLORS.down, 0.25),
        shape: 'circle',
        size: 1,
        text: s.stLabels ? t('marker.sell') : '',
      });
    }
  }

  // BUY labels from the entry/exit block ("Draw Buy Box").
  if (model && s.drawBuyBox) {
    for (const e of model.entries.slice(-8)) {
      markers.push({ time: candles[e.index].time, position: 'belowBar', color: 'rgba(50,150,255,0.9)', shape: 'arrowUp', text: 'BUY' });
    }
  }

  // Trendbox retests / steps, from the trend channel.
  if (model && s.enableTrendbox) {
    if (s.retestSignals) {
      for (const i of model.trendbox.retestDown.slice(-12)) markers.push({ time: candles[i].time, position: 'belowBar', color: '#00ff00', shape: 'arrowUp', size: 1, text: '' });
      for (const i of model.trendbox.retestUp.slice(-12)) markers.push({ time: candles[i].time, position: 'aboveBar', color: '#ff0000', shape: 'arrowDown', size: 1, text: '' });
    }
    if (s.trendStepSignals) {
      for (const i of model.trendbox.stepUp.slice(-16)) markers.push({ time: candles[i].time, position: 'aboveBar', color: 'rgba(0,255,0,0.5)', shape: 'circle', size: 1, text: '' });
      for (const i of model.trendbox.stepDown.slice(-16)) markers.push({ time: candles[i].time, position: 'belowBar', color: 'rgba(255,0,0,0.5)', shape: 'circle', size: 1, text: '' });
    }
  }

  // model.signals come from scripts-nikko with English placeholder text; the
  // label is looked up here so it follows the interface language. These are the
  // "MTF Bull" / "MTF Bear" markers, and the same switch clears the threshold
  // dots on the rails (see renderPrice's edgeLayers).
  if (model && s.showMtfMarkers) {
    for (const sig of model.signals.slice(-10)) {
      markers.push({
        time: candles[sig.index].time,
        position: sig.kind === 'buy' ? 'belowBar' : 'aboveBar',
        color: sig.kind === 'buy' ? 'rgba(8,153,129,0.8)' : 'rgba(242,54,69,0.8)',
        shape: 'circle',
        text: sig.kind === 'buy' ? t('marker.mtfBull') : t('marker.mtfBear'),
      });
    }
  }
  // Divergence labels from panel 4 (v1.1's "Bullish"/"Bearish" labels).
  if (divModel) {
    for (const d of divModel.signals.slice(-6)) {
      markers.push({
        time: candles[d.index].time,
        position: d.kind === 'bull' ? 'belowBar' : 'aboveBar',
        color: d.kind === 'bull' ? COLORS.bull : COLORS.bear,
        shape: d.kind === 'bull' ? 'arrowUp' : 'arrowDown',
        text: d.kind === 'bull' ? t('marker.bullish') : t('marker.bearish'),
      });
    }
  }
  // One marker per bar — a divergence label is the most informative, so it wins.
  const rank = (m) => (m.text === 'Bullish' || m.text === 'Bearish' ? 3 : m.text === 'Buy' || m.text.startsWith('Sell') ? 2 : 1);
  const byTime = new Map();
  for (const m of markers) {
    const prev = byTime.get(m.time);
    if (!prev || rank(m) > rank(prev)) byTime.set(m.time, m);
  }
  const unique = [...byTime.values()].sort((a, b) => a.time - b.time);
  candleSeries.setMarkers(unique);
}

function renderMtfStrip() {
  // The strip lives in panel 2: while it is folded there is nothing to paint.
  if (state.layout.folded && state.layout.folded.macd) return;
  const el = $('#mtf-strip');
  const tfs = state.settings.mtf;
  const cells = tfs.map((tf) => {
    const snap = state.mtfData[tf];
    if (!snap) return `<div class="mtf-cell"><span class="mtf-tf">${tf}</span><span class="mtf-rsi">—</span></div>`;
    const bull = snap.hist >= 0;
    return `<div class="mtf-cell ${bull ? 'is-bull' : 'is-bear'}" title="${tf} · MACD ${snap.macd.toFixed(4)} · hist ${snap.hist.toFixed(4)} · RSI ${snap.rsi.toFixed(1)}">
      <span class="mtf-tf">${tf}</span>
      <span class="mtf-arrow">${bull ? '▲' : '▼'}</span>
      <span class="mtf-rsi">${snap.rsi.toFixed(0)}</span>
    </div>`;
  });
  const html = cells.join('') || '<div class="mtf-empty">multi-timeframe matrix</div>';
  // The matrix is refetched once a minute, so most repaints would rewrite the
  // identical markup and throw the old nodes away.
  if (html === renderMtfStrip._html) return;
  renderMtfStrip._html = html;
  el.innerHTML = html;
}

/**
 * The SuperTrend chip in the price pane header.
 *
 * The overlay is a line on the price chart, with no pane and no legend row of
 * its own, so without this it is one quiet line among the EMAs, the VWAP and
 * the profile — hard to find and impossible to read a level from. The chip
 * carries the stop's value and direction, and disappears whenever the overlay
 * is switched off, which doubles as the answer to "is SuperTrend on?".
 */
function updateStChip() {
  const el = $('#st-chip');
  if (!el) return;
  const s = state.settings;
  const on = s.enableSupertrend && stModel && !state.focus;
  if (!on) {
    el.hidden = true;
    return;
  }
  const i = state.candles.length - 1;
  const level = stModel.line[i];
  if (i < 0 || !Number.isFinite(level)) {
    el.hidden = true;
    return;
  }
  const long = stModel.dir[i] === 1;
  el.hidden = false;
  el.classList.toggle('is-up', long);
  el.classList.toggle('is-down', !long);
  const price = formatPrice(level);
  // The chip follows a live stop, which moves with every tick; rewriting it
  // when neither the number nor the side changed is wasted nodes.
  const key = `${price}|${long ? 'up' : 'down'}`;
  if (key === updateStChip._key) return;
  updateStChip._key = key;
  el.innerHTML =
    `<span class="st-name">ST</span>${price}` +
    `<span aria-hidden="true">${long ? '▲' : '▼'}</span>`;
  el.title = t('st.chip.tip', {
    side: long ? t('st.side.long') : t('st.side.short'),
    level: price,
    period: s.stAtrPeriod,
    mult: s.stMult,
    wicks: s.stWicks ? t('st.wicks') : '',
  });
}

function updateLegends(model, divModel, regimeModel) {
  const i = state.candles.length - 1;
  if (i < 0) return;
  const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  // Each panel's legend is updated independently: a folded panel keeps its
  // last model, and a panel whose model is missing must not blank the others.
  if (model) {
    const histEl = document.querySelector('#macd-legend .lg-hist i');
    const macdEl = document.querySelector('#macd-legend .lg-macd i');
    const sigEl = document.querySelector('#macd-legend .lg-signal i');
    if (histEl) {
      histEl.textContent = fmt(model.hist[i]);
      histEl.parentElement.classList.toggle('is-negative', model.hist[i] < 0);
    }
    if (macdEl) macdEl.textContent = fmt(model.macd[i]);
    if (sigEl) sigEl.textContent = fmt(model.signal[i]);

    const pct = model.bullishPct[i];
    const params = $('#macd-params');
    const pctTxt = Number.isFinite(pct) ? ` · <b>${pct.toFixed(0)}% bull</b>` : '';
    const html = `${state.settings.fast} ${state.settings.slow} ${state.settings.signalLength} · RSI ${state.settings.rsiLength}${pctTxt}`;
    if (params.innerHTML !== html) params.innerHTML = html;
  }

  if (regimeModel) updateRegimeLegends(regimeModel, i);
  if (divModel) updateDivLegends(divModel, i);
}

function updateRegimeLegends(reg, i) {
  const s = state.settings;
  const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
  const textOf = (sel, text) => {
    const el = document.querySelector(sel);
    if (el) el.textContent = text;
    return el;
  };

  textOf('#regime-legend .lg-adx i', fmt(reg.adx[i], 1));
  const pEl = textOf('#regime-legend .lg-diplus i', fmt(reg.diPlus[i], 1));
  const mEl = textOf('#regime-legend .lg-diminus i', fmt(reg.diMinus[i], 1));
  const both = Number.isFinite(reg.diPlus[i]) && Number.isFinite(reg.diMinus[i]);
  const bullLeads = both && reg.diPlus[i] > reg.diMinus[i];
  if (pEl) pEl.parentElement.classList.toggle('is-up', bullLeads);
  if (mEl) mEl.parentElement.classList.toggle('is-down', both && !bullLeads);
  textOf('#regime-legend .lg-chop i', fmt(reg.chop[i], 1));
  textOf('#regime-legend .lg-er i', fmt(reg.er[i], 1));
  textOf('#regime-legend .lg-sqz i', reg.squeezeOn[i] ? t('regime.on') : t('regime.off'));

  const params = $('#regime-params');
  if (params) {
    const html =
      `ADX ${s.adxLen} · CI ${s.chopLen} · ` +
      `BB ${s.sqzBbLen}/${s.sqzBbMult} · KC ${s.sqzKcLen}/${s.sqzKcMult}`;
    if (params.textContent !== html) params.textContent = html;
  }

  const kind = reg.regime[i];
  const badge = $('#regime-badge');
  if (badge) {
    if (kind) {
      const meta =
        {
          trendUp: ['is-bull', 'regime.badge.trendUp'],
          trendDown: ['is-bear', 'regime.badge.trendDown'],
          chop: ['is-chop', 'regime.badge.chop'],
          squeeze: ['is-sqz', 'regime.badge.squeeze'],
        }[kind] || ['is-chop', 'regime.badge.chop'];
      badge.hidden = false;
      badge.className = `div-badge ${meta[0]}`;
      badge.textContent = t(meta[1]);
      badge.title = `ADX ${fmt(reg.adx[i])} · +DI ${fmt(reg.diPlus[i])} · −DI ${fmt(reg.diMinus[i])} · Chop ${fmt(reg.chop[i])}`;
    } else {
      badge.hidden = true;
    }
  }
}

function updateDivLegends(divModel, i) {
  const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
  const rsiEl = document.querySelector('#div-legend .lg-rsi i');
  const stochEl = document.querySelector('#div-legend .lg-srsi i');
  if (rsiEl) {
    rsiEl.textContent = fmt(divModel.rsi[i], 1);
    const v = divModel.rsi[i];
    rsiEl.parentElement.classList.toggle('is-up', Number.isFinite(v) && v >= 70);
    rsiEl.parentElement.classList.toggle('is-down', Number.isFinite(v) && v <= 30);
  }
  if (stochEl) stochEl.textContent = fmt(divModel.stochK[i], 1);

  const divParams = $('#div-params');
  if (divParams) {
    divParams.textContent = `RSI ${state.settings.rsiLength} · SMA ${state.settings.smaLength} · len ${state.settings.divLen}`;
  }

  const lastDiv = divModel.signals[divModel.signals.length - 1];
  const divBadge = $('#div-badge');
  if (divBadge) {
    if (lastDiv && i - lastDiv.index <= 60) {
      divBadge.hidden = false;
      divBadge.className = `div-badge ${lastDiv.kind === 'bull' ? 'is-bull' : 'is-bear'}`;
      divBadge.textContent = `${lastDiv.kind === 'bull' ? 'Bullish' : 'Bearish'} · ${state.tf}`;
    } else {
      divBadge.hidden = true;
    }
  }
}

function updateHeaderFromCandle(time) {
  const candles = state.candles;
  if (!candles.length) return;
  let c = candles[candles.length - 1];
  if (time !== null) {
    const found = candles.find((x) => x.time === time);
    if (found) c = found;
  }
  // Five lookups, five text writes and five class toggles, several times a
  // second for numbers that only change when the bar does.
  const key = `${c.time}|${c.open}|${c.high}|${c.low}|${c.close}|${c.volume}`;
  if (key === updateHeaderFromCandle._key) return;
  updateHeaderFromCandle._key = key;

  const box = $('#ohlc');
  const up = c.close >= c.open;
  const digits = priceDigits(c.close);
  const set = (k, v) => {
    const el = box.querySelector(`[data-k="${k}"] i`);
    if (el) el.textContent = v;
  };
  set('O', c.open.toFixed(digits));
  set('H', c.high.toFixed(digits));
  set('L', c.low.toFixed(digits));
  set('C', c.close.toFixed(digits));
  set('V', compactNumber(c.volume));
  box.querySelectorAll('span').forEach((el) => {
    el.classList.toggle('is-up', up && el.dataset.k !== 'V');
    el.classList.toggle('is-down', !up && el.dataset.k !== 'V');
  });
}

/** `#rrggbb` or `rgb(...)` to `rgba(...)`, for the overlay fills. */
function toRgbaLocal(color, alpha) {
  if (!color) return `rgba(120,123,134,${alpha})`;
  const hex = /^#?([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const v = parseInt(hex[1], 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
  }
  const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(color);
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})`;
  return color;
}

function compactNumber(v) {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return v.toFixed(2);
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

const seriesCache = new Map(); // `${symbol}|${tf}` -> { at, promise }
const SERIES_TTL = 45000;
/**
 * Entries hold whole candle arrays (up to 20 000 bars at the top setting), so
 * the cache is capped. A session that clicks through twenty symbols used to
 * keep every one of their timeframes in memory forever; now the oldest entries
 * fall out, and switching symbol drops the ones that can never be read again.
 */
const SERIES_CACHE_MAX = 24;

/** Drop the least recently fetched entries until the cache fits. */
function trimSeriesCache() {
  if (seriesCache.size <= SERIES_CACHE_MAX) return;
  const oldest = [...seriesCache.entries()].sort((a, b) => a[1].at - b[1].at);
  for (let i = 0; i < oldest.length - SERIES_CACHE_MAX; i++) seriesCache.delete(oldest[i][0]);
}

function findWatchItem(symbol) {
  return state.watchlist.find((w) => w.symbol === symbol);
}

function itemFor(symbol) {
  const w = findWatchItem(symbol);
  if (w) return w;
  if (CATALOG[symbol]) return { symbol, kind: CATALOG[symbol].kind, td: CATALOG[symbol].td };
  return { symbol, kind: 'crypto' };
}

async function getSeries(symbol, tf, { limit = 600, force = false } = {}) {
  const item = itemFor(symbol);
  const key = `${symbol}|${tf}`;
  const hit = seriesCache.get(key);
  if (!force && hit && Date.now() - hit.at < SERIES_TTL) return hit.promise;

  const promise = (async () => {
    if (item.kind === 'crypto') {
      const { candles, exchangeUsed } = await fetchCandles(symbol, tf, { exchange: state.exchange, limit });
      return { candles, exchangeUsed };
    }
    if (!getTwelveKey()) throw new Error('NO_KEY');
    const candles = await fetchTwelveCandles(item.td || symbol, tf, limit);
    return { candles, exchangeUsed: 'twelve' };
  })();

  seriesCache.set(key, { at: Date.now(), promise });
  trimSeriesCache();
  promise.catch(() => seriesCache.delete(key));
  return promise;
}

let model = null;
let momModel = null;
let regimeModel = null;
let divModel = null;
/** SuperTrend — null while the Settings switch is off. */
let stModel = null;
let loadToken = 0;

function showChartMessage(title, body) {
  const el = $('#price-msg');
  el.hidden = false;
  el.innerHTML = `<div><strong>${title}</strong>${body}</div>`;
}
function hideChartMessage() {
  $('#price-msg').hidden = true;
}

async function loadSymbol() {
  const token = ++loadToken;
  const item = itemFor(state.symbol);
  state.kind = item.kind;
  hideChartMessage();
  setFeedStatus({ state: 'connecting' });
  setStatus(t('status.loading'));

  try {
    const { candles, exchangeUsed } = await getSeries(state.symbol, state.tf, { limit: state.settings.historyBars, force: true });
    if (token !== loadToken) return;
    state.candles = candles;
    state.dataExchange = exchangeUsed;
    // The series still hold the previous symbol's history until the full
    // rebuild below; a tail paint must not run in between.
    seriesPrimed = false;
    cacheBarCount = 0;
    renderPrice._digits = 0;
    state.htf = await loadHigherTimeframes();
    if (token !== loadToken) return;
    const venueLabel = exchangeUsed === 'twelve' ? 'Twelve Data' : exchangeUsed.toUpperCase();
    $('#sym-venue').textContent = venueLabel;
    $('#status-venue').textContent = `${venueLabel} · ${state.kind === 'crypto' ? 'spot' : state.kind}`;
    updateTitles();
    loadDrawingsForView();
    renderAll({ fresh: true });
    // Fit the last ~300 bars rather than every loaded bar: with thousands of
    // candles fitContent would compress them into an unreadable smear.
    const total = state.candles.length;
    priceChart.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - 300), to: total + 8 });
    setStatus('');
    saveState();
    startFeed();
    loadMtf();
  } catch (err) {
    if (token !== loadToken) return;
    handleLoadError(err);
  }
}

function clearChartData() {
  state.candles = [];
  model = null;
  momModel = null;
  regimeModel = null;
  for (const s of [
    candleSeries,
    lineSeries,
    volumeSeries,
    histSeries,
    macdSeries,
    signalSeries,
    emaHistSeries,
    oscSeries,
    adxSeries,
    diPlusSeries,
    diMinusSeries,
    chopSeries,
    erSeries,
    boxTopSeries,
    boxMidSeries,
    boxBottomSeries,
    ...Object.values(emaOverlays),
  ]) {
    s.setData([]);
  }
  regimeLayers = [];
  regimeShapes.redraw();
  candleSeries.setMarkers([]);
}

function handleLoadError(err) {
  stopFeed();
  clearChartData();
  const msg = String(err && err.message ? err.message : err);
  setFeedStatus({ state: 'offline' });
  if (msg === 'NO_KEY') {
    showChartMessage(
      t('status.noKey', { symbol: state.symbol }),
      t('status.noKeyBody').replace('{settings}', `<button class="linklike" id="msg-settings">${t('settings.button')}</button>`),
    );
    const btn = document.getElementById('msg-settings');
    if (btn) btn.addEventListener('click', () => openSettings());
  } else {
    showChartMessage(t('status.loadFailed'), msg);
  }
  setStatus(msg.slice(0, 80), msg);
}

/** Status-bar message. `title` keeps a truncated error readable on hover. */
function setStatus(text, title = '') {
  const el = $('#status-msg');
  if (!el) return;
  el.textContent = text;
  el.title = title || text;
}

function updateTitles() {
  $('#sym-name').textContent = state.symbol;
  $('#price-title').textContent = `${state.symbol} · ${state.tf}`;
  $('#price-sub').textContent = state.kind === 'crypto' ? `${state.dataExchange.toUpperCase()} ${t('price.spot')}` : state.kind;
  document.title = `${state.symbol} ${state.tf} — MyTrading`;
  document.querySelectorAll('#tfbar button').forEach((b) => b.classList.toggle('is-active', b.dataset.tf === state.tf));
}

async function loadMtf() {
  // Folded away: the matrix is invisible, so its timeframes are not fetched.
  // setFolded() calls this again the moment the panel is opened.
  if (state.layout.folded && state.layout.folded.macd) return;
  const tfs = state.settings.mtf;
  const results = {};
  await Promise.all(
    tfs.map(async (tf) => {
      try {
        const { candles } = await getSeries(state.symbol, tf, { limit: 400 });
        const snap = timeframeSnapshot(candles, {
          fast: state.settings.fast,
          slow: state.settings.slow,
          signalLength: state.settings.signalLength,
          rsiLength: state.settings.rsiLength,
        });
        if (snap) results[tf] = snap;
      } catch {
        /* one timeframe failing should not blank the matrix */
      }
    }),
  );
  state.mtfData = results;
  renderMtfStrip();
}

/**
 * Load the timeframes the MACD branch reads: 1H / 1D / 1W for the mixed
 * colour and bullish %, plus 15m, which the indicator's background wash and its
 * "short confirmation" both use.
 */
async function loadHigherTimeframes() {
  const htf = {};
  await Promise.all(
    ['15m', '1h', '1d', '1w'].map(async (tf) => {
      try {
        const { candles } = await getSeries(state.symbol, tf, { limit: 400 });
        htf[tf] = candles;
      } catch {
        /* leave missing */
      }
    }),
  );
  return htf;
}

/** The candle time the indicator models were last built for. */
let modelBarTime = 0;
/** false until a full repaint has primed every series with real data. */
let seriesPrimed = false;
/** The bar count the crosshair cache maps were last built for. */
let cacheBarCount = 0;

/**
 * Update only the newest point of a series.
 *
 * `setData` replaces a series' entire dataset: the chart library re-reads
 * thousands of rows, invalidates the pane's canvas and leaves the previous
 * array for the garbage collector. `update` replaces the last bar in place,
 * which is all a forming candle needs.
 */
function updatePoint(series, time, value, extra) {
  // A bar without a value (a heat tint that lapsed, a warm-up bar) keeps
  // whatever it had until the next full rebuild, rather than pushing a
  // whitespace point into `update`.
  if (!Number.isFinite(value)) return;
  series.update({ time, value, ...(extra || null) });
}

/**
 * Paint everything.
 *
 * `tail: true` is the between-bars path: the models are rebuilt, but the
 * series receive one point each instead of their whole history. That is what
 * keeps a live tick from allocating a few hundred thousand objects a second;
 * a full rebuild happens when a bar closes, a setting changes, the window
 * comes back from being hidden, or the slow safety repaint fires.
 */
function renderAll({ fresh = false, tail = false } = {}) {
  if (!state.candles.length) return;
  // A tail paint is only meaningful on top of a full one.
  if (tail && !seriesPrimed) tail = false;
  const folded = state.layout.folded || {};
  const barTime = state.candles[state.candles.length - 1].time;
  const newBar = barTime !== modelBarTime;
  // A folded panel is suspended: none of its series are written and none of
  // its maths runs tick by tick. Its model is still rebuilt once per closed
  // bar (and whenever `fresh` is set: a settings change, an unfold, a load),
  // because its output is also drawn on the price chart — the EMAs, the range
  // box, the trade boxes and the threshold dots.
  const run = (id, current) => !folded[id] || fresh || newBar || !current;

  if (run('macd', model)) model = computeMtfMacd({ candles: state.candles, htf: state.htf || {}, settings: state.settings });
  // The momentum box-range panel is gone, but its EMAs, compression box and
  // buy/sell labels still draw on the price pane, so its model is rebuilt
  // every render like the price overlays themselves.
  momModel = computeMomentum({ candles: state.candles, settings: state.settings });
  if (run('regime', regimeModel)) regimeModel = computeRegimeRadar({ candles: state.candles, settings: state.settings });
  if (run('div', divModel)) {
    divModel = computeRsiDivergence({
      candles: state.candles,
      settings: {
        rsiLength: state.settings.rsiLength,
        smaLength: state.settings.smaLength,
        len: state.settings.divLen,
        stochLength: state.settings.divStochLength,
        smoothK: state.settings.divSmoothK,
        smoothD: state.settings.divSmoothD,
      },
    });
  }
  if (newBar || fresh) modelBarTime = barTime;
  // Only while its Settings switch is on: a hidden overlay should not cost a
  // pass over the bars on every tick.
  stModel = state.settings.enableSupertrend
    ? computeSupertrend({
      candles: state.candles,
      atrPeriod: state.settings.stAtrPeriod,
      mult: state.settings.stMult,
      wicks: state.settings.stWicks,
    })
    : null;
  // Three 3000-entry Maps rebuilt on every tick was pure garbage: the crosshair
  // only reads them while hovering, and their keys are bar times, which change
  // only when the bar set does.
  if (fresh || newBar || cacheBarCount !== state.candles.length) {
    cacheBarCount = state.candles.length;
    rebuildCacheMaps(model, regimeModel);
  }
  renderPrice(momModel, { tail });
  // The price pane's own overlays, including whatever the MACD indicator draws
  // there, are drawn whether its panel is folded or not. Describing them is a
  // pass over every bar (two point arrays per SuperTrend fill), so during a
  // tail paint — where only the newest point can have moved — they are
  // refreshed four times a second rather than on every tick.
  if (!tail || Date.now() - renderPriceLayers._at > 250) {
    renderPriceLayers._at = Date.now();
    renderPriceLayers(model);
  }
  if (!folded.macd) renderMacd(model, { tail });
  if (!folded.regime && regimeModel) renderRegime(regimeModel, { tail });
  if (divModel) renderDivergence(divModel, { pane: !folded.div, tail });
  syncBlink();
  renderMarkers(model, momModel, divModel);
  updateLegends(model, divModel, regimeModel);
  updateStChip();
  updateHeaderFromCandle(null);
  updateQuoteLine();
  renderMtfStrip();

  seriesPrimed = true;
  // After the next paint the price axis has its final width.
  requestAnimationFrame(syncAxisWidth);
  // Drawings are anchored to bars, so a new bar or a rescaled price axis needs
  // a repaint even though the shapes themselves did not change.
  drawingLayer.redraw();
}

/* ------------------------------------------------------------------ */
/* Live feed                                                           */
/* ------------------------------------------------------------------ */

let feed = null;
let quoteTimer = null;
let renderTimer = null;
let countdownTimer = null;
/** Pending cheap repaint of the forming bar (see scheduleTailRender). */
let tailTimer = null;

/**
 * Paint the forming bar in place: one `series.update` per series instead of a
 * full `setData`. Cheap enough to run several times a second while focused.
 */
function scheduleTailRender() {
  // Hidden pages paint nothing; resumeRendering() rebuilds once on return.
  if (pageHidden()) return;
  if (renderTimer || tailTimer) return;
  tailTimer = setTimeout(() => {
    tailTimer = null;
    if (!pageHidden()) renderAll({ tail: true });
  }, tailDelay());
}

/**
 * Rebuild every pane from scratch. Collapses repeats, and never runs while
 * hidden — resumeRendering() does one full rebuild when the window is back.
 */
function scheduleRender() {
  if (pageHidden()) return;
  if (renderTimer) return;
  clearTimeout(tailTimer);
  tailTimer = null;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    if (!pageHidden()) renderAll();
  }, fullDelay());
}

function cancelRenderTimers() {
  clearTimeout(renderTimer);
  renderTimer = null;
  clearTimeout(tailTimer);
  tailTimer = null;
}

/**
 * The window is visible again after being hidden: one full rebuild from the
 * state the feed kept updating, plus the pulse. Everything that was skipped
 * while hidden happens here, once.
 */
function resumeRendering() {
  if (pageHidden()) return;
  cancelRenderTimers();
  if (state.candles.length) renderAll();
  syncBlink();
  // The clock and the tick chip stopped while hidden; print them now rather
  // than waiting up to a second for their timers.
  tickClock();
  updateLiveChip();
  // Rates were paused while hidden, so one cycle is allowed as soon as the
  // window is back; refreshQuotes() itself keeps the one-a-minute floor.
  refreshQuotes();
}

let lastWasHidden = pageHidden();

onActivityChange(() => {
  const hidden = pageHidden();
  if (hidden) {
    lastWasHidden = true;
    // Stop even the timers while nothing can be seen: Chromium throttles them
    // anyway, and a timer that fires to find itself hidden is pure heat.
    cancelRenderTimers();
    if (blinkTimer) {
      clearInterval(blinkTimer);
      blinkTimer = null;
    }
    // The chip's rate window restarts with the window, so it does not report
    // a day of hidden ticks as a fraction of a tick per second.
    tickStats.count = 0;
    tickStats.windowStart = Date.now();
    return;
  }
  // A window that merely lost focus needs no repaint — the panes catch up on
  // the next tick — but one that was hidden needs its full rebuild.
  if (lastWasHidden) {
    lastWasHidden = false;
    resumeRendering();
  } else {
    syncBlink();
  }
});

/** Rolling tick statistics, shown in the status bar as proof of liveness. */
const tickStats = { count: 0, windowStart: Date.now(), rate: 0, latency: NaN, lastAt: 0 };

function cryptoWatchlistSymbols() {
  return state.watchlist.filter((w) => w.kind === 'crypto').map((w) => w.symbol);
}

function startFeed() {
  stopFeed();
  if (state.kind !== 'crypto') {
    setFeedStatus({ state: 'live', label: 'snapshot' });
    refreshQuotes();
    quoteTimer = setInterval(refreshQuotes, 60000);
    return;
  }
  feed = new LiveFeed({
    exchange: state.dataExchange,
    symbol: state.symbol,
    tf: state.tf,
    tickers: cryptoWatchlistSymbols(),
    onCandle: handleLiveCandle,
    onTicker: handleTicker,
    onTrade: handleTrade,
    onStatus: (s) => setFeedStatus(s),
  });
  feed.start();
}

function stopFeed() {
  if (feed) {
    feed.stop();
    feed = null;
  }
  clearInterval(quoteTimer);
  quoteTimer = null;
  cancelRenderTimers();
}

let lastBarTime = 0;

/**
 * Full-history repairs and the multi-timeframe matrix are housekeeping, not
 * live data. Doing both on every bar close means a ten-request history walk
 * and five timeframe fetches a minute on a 1m chart, all of it thrown away;
 * they are worth doing when something may have drifted, not every sixty
 * seconds. One repair every five minutes, one matrix refresh a minute.
 */
const REPAIR_EVERY = 5 * 60 * 1000;
const MTF_EVERY = 60 * 1000;
let lastRepairAt = 0;
let lastMtfAt = 0;

function handleLiveCandle(candle, closed) {
  const candles = state.candles;
  if (!candles.length) return;
  const last = candles[candles.length - 1];
  if (candle.time === last.time) {
    candles[candles.length - 1] = { ...last, ...candle };
  } else if (candle.time > last.time) {
    candles.push(candle);
    const cap = Math.max(2000, (state.settings.historyBars || 600) + 500);
    if (candles.length > cap) candles.shift();
    if (!pageHidden()) priceChart.timeScale().scrollToRealTime();
  } else {
    return;
  }
  lastBarTime = candles[candles.length - 1].time;

  if (closed) {
    // The bar just closed: a folded panel takes its one recompute of the bar,
    // so this is a full rebuild rather than a tail paint.
    scheduleRender();
    const now = Date.now();
    if (now - lastMtfAt > MTF_EVERY) {
      lastMtfAt = now;
      loadMtf();
    }
    if (now - lastRepairAt > REPAIR_EVERY) {
      lastRepairAt = now;
      getSeries(state.symbol, state.tf, { limit: state.settings.historyBars, force: true }).catch(() => {});
    }
  } else {
    scheduleTailRender();
  }
  updateQuoteLine();
}

/**
 * A trade tick. Updates the forming candle's close/high/low and the header
 * price immediately (this is what "real time" means on a trading chart),
 * while indicator maths stays throttled to a few times per second.
 */
function handleTrade(trade) {
  if (trade.symbol !== state.symbol || !Number.isFinite(trade.price) || trade.price <= 0) return;
  if (!Number.isFinite(trade.ts)) return;

  tickStats.count++;
  tickStats.latency = trade.latency;
  tickStats.lastAt = Date.now();
  state.lastTick = trade;

  const span = TF_SECONDS[state.tf] || 3600;
  const bucket = Math.floor(trade.ts / 1000 / span) * span;
  const candles = state.candles;
  const last = candles[candles.length - 1];
  if (!last) return;

  if (bucket === last.time) {
    last.close = trade.price;
    if (trade.price > last.high) last.high = trade.price;
    if (trade.price < last.low) last.low = trade.price;
    if (!pageHidden()) candleSeries.update(last);
  } else if (bucket > last.time) {
    const fresh = { time: bucket, open: last.close, high: trade.price, low: trade.price, close: trade.price, volume: 0 };
    fresh.high = Math.max(fresh.open, fresh.close);
    fresh.low = Math.min(fresh.open, fresh.close);
    candles.push(fresh);
    // The same cap the socket's own candles get: a trade whose timestamp runs
    // ahead of the venue clock must not be able to grow the series forever.
    const cap = Math.max(2000, (state.settings.historyBars || 600) + 500);
    if (candles.length > cap) candles.shift();
    if (!pageHidden()) candleSeries.update(fresh);
  } else {
    return;
  }

  updateQuoteLine();
  scheduleTailRender();
}

/**
 * Watchlist rows are repainted from a queue rather than straight from the
 * socket. A venue pushes one ticker message per subscribed symbol several
 * times a second, and every row write also reads layout to restart the flash
 * animation — inline, that was dozens of forced reflows a second for numbers
 * the eye cannot resolve. One flush every 250 ms is indistinguishable.
 */
const pendingRows = new Set();
let rowTimer = null;

function queueQuoteRow(symbol) {
  if (pageHidden()) return;
  pendingRows.add(symbol);
  if (rowTimer) return;
  rowTimer = setTimeout(() => {
    rowTimer = null;
    const rows = [...pendingRows];
    pendingRows.clear();
    if (pageHidden()) return;
    for (const s of rows) updateQuoteRow(s);
  }, 250);
}

function handleTicker(q) {
  state.quotes.set(q.symbol, q);
  queueQuoteRow(q.symbol);
  if (q.symbol === state.symbol) updateQuoteLine();
}

/**
 * Spend the Twelve Data credit budget deliberately.
 *
 * The free plan allows 8 credits a minute and charges one credit per symbol in
 * a request, so a markets list of ten or more cannot be refreshed in a single
 * cycle — which is exactly how rows used to sit on "—" forever. Cycles now
 * rotate: the least recently quoted symbols go first, the chart's own symbol
 * always takes a slot, and anything outside the batch keeps its last known
 * price instead of blanking. A paid plan changes the number here, not the shape
 * of the code.
 */
const TD_SYMBOL_LIMIT = 8;
/** One retry past the rolling minute, so a partial cycle completes itself. */
const TD_QUOTE_BACKOFF = 65000;
/* Per profile, so one visitor's cached prices never paint another's rows. */
const TD_QUOTES_KEY = profileKey('quotes.v2');

let quoteRefreshing = false;
let quoteBackoffUntil = 0;
let quoteRetryTimer = null;

/** provider symbol -> { quote, at }. Survives a reload through localStorage. */
const quoteCache = new Map();

const providerFor = (w) => w.td || w.symbol;

function loadQuoteCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(TD_QUOTES_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    for (const [provider, row] of Object.entries(saved)) {
      if (!row || !Number.isFinite(row.last)) continue;
      quoteCache.set(provider, { quote: row, at: Number(row.at) || 0 });
    }
  } catch {
    /* corrupt cache */
  }
}

function saveQuoteCache() {
  try {
    const out = {};
    for (const [provider, { quote, at }] of quoteCache) out[provider] = { ...quote, at };
    localStorage.setItem(TD_QUOTES_KEY, JSON.stringify(out));
  } catch {
    /* private mode */
  }
}

/** Show the last known price for every markets row, before any request. */
function paintCachedQuotes(list = state.watchlist.filter((w) => w.kind !== 'crypto')) {
  for (const w of list) {
    const hit = quoteCache.get(providerFor(w));
    if (hit) state.quotes.set(w.symbol, { symbol: w.symbol, ...hit.quote, stale: true });
  }
}

/**
 * The provider symbols this cycle can afford.
 *
 * Least recently quoted first, so a list longer than eight catches up over a
 * couple of minutes and never starves the tail; the chart's own symbol takes a
 * slot whether or not it is on the watchlist, because the quote line beside the
 * price is the one number that must never be stale.
 */
function quoteBatch(list, chartProvider, limit = TD_SYMBOL_LIMIT) {
  const age = (p) => (quoteCache.get(p) ? quoteCache.get(p).at : 0);
  const queue = [...new Set(list.map(providerFor))].sort((a, b) => age(a) - age(b));
  const ordered = chartProvider ? [chartProvider, ...queue.filter((p) => p !== chartProvider)] : queue;
  return ordered.slice(0, limit);
}

/** The note under the list: only speaks when something is genuinely waiting. */
function updateQuoteNote(message = '') {
  const el = $('#quote-note');
  if (!el) return;
  if (message) {
    el.textContent = message;
    el.hidden = false;
    return;
  }
  const markets = state.watchlist.filter((w) => w.kind !== 'crypto');
  const missing = markets.filter((w) => !state.quotes.get(w.symbol));
  if (!markets.length || !getTwelveKey() || !missing.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = `${missing.length} of ${markets.length} markets still loading — Twelve Data's free plan allows 8 quotes a minute, so the rest fill on the next cycle.`;
}

/** Minimum gap between quote cycles: the free plan's minute, anyway. */
const QUOTE_EVERY = 55000;
let lastQuoteAt = 0;

async function refreshQuotes({ force = false } = {}) {
  // Nothing is painted while hidden, and every cycle spends the plan's
  // eight-a-minute budget — so a hidden window does not spend it.
  if (pageHidden()) return;
  if (!force && Date.now() - lastQuoteAt < QUOTE_EVERY) return;
  lastQuoteAt = Date.now();
  const nonCrypto = state.watchlist.filter((w) => w.kind !== 'crypto');
  if (!nonCrypto.length || !getTwelveKey()) {
    updateQuoteNote();
    if (state.kind !== 'crypto') updateQuoteLine();
    return;
  }
  paintCachedQuotes(nonCrypto);
  if (quoteRefreshing || Date.now() < quoteBackoffUntil) return;
  quoteRefreshing = true;
  try {
    const chartItem = itemFor(state.symbol);
    const chartProvider = chartItem.kind === 'crypto' ? null : providerFor(chartItem);
    const batch = quoteBatch(nonCrypto, chartProvider);

    const quotes = await fetchTwelveQuotes(batch);
    const at = Date.now();
    for (const [provider, quote] of Object.entries(quotes)) quoteCache.set(provider, { quote, at });
    if (Object.keys(quotes).length) saveQuoteCache();

    for (const w of nonCrypto) {
      const hit = quoteCache.get(providerFor(w));
      if (!hit) continue;
      state.quotes.set(w.symbol, { symbol: w.symbol, ...hit.quote, stale: !quotes[providerFor(w)] });
      updateQuoteRow(w.symbol);
    }
    if (chartProvider) {
      const hit = quoteCache.get(chartProvider);
      if (hit) state.quotes.set(state.symbol, { symbol: state.symbol, ...hit.quote, stale: !quotes[chartProvider] });
    }
    quoteBackoffUntil = 0;
    updateQuoteNote();
  } catch (err) {
    const quota = Number(err.code) === 429 || /429|credits/i.test(err.message || '');
    if (quota) {
      // The window rolls, so a single retry just past the minute picks up the
      // rows this cycle could not afford.
      quoteBackoffUntil = Date.now() + TD_QUOTE_BACKOFF;
      clearTimeout(quoteRetryTimer);
      quoteRetryTimer = setTimeout(refreshQuotes, TD_QUOTE_BACKOFF + 500);
      if (quoteRetryTimer && typeof quoteRetryTimer.unref === 'function') quoteRetryTimer.unref();
      updateQuoteNote(`Twelve Data's minute is used up — the remaining rows load in about a minute.`);
    } else {
      updateQuoteNote(`Quote refresh failed: ${err.message}`);
    }
  } finally {
    quoteRefreshing = false;
  }
  if (state.kind !== 'crypto') updateQuoteLine();
}

function setFeedStatus(s) {
  const dot = $('#feed-dot');
  const text = $('#feed-text');
  dot.className = 'dot';
  if (s.state === 'live') {
    dot.classList.add('is-live');
    text.textContent = 'live';
  } else if (s.state === 'connecting') {
    text.textContent = 'connecting…';
  } else if (s.state === 'reconnecting') {
    dot.classList.add('is-degraded');
    text.textContent = `reconnecting (${s.attempt || 1})`;
  } else if (s.state === 'degraded') {
    dot.classList.add('is-degraded');
    text.textContent = 'polling fallback';
  } else if (s.state === 'offline') {
    dot.classList.add('is-offline');
    text.textContent = 'offline';
  } else {
    text.textContent = 'idle';
  }
}

/**
 * Restart a price-flash animation, at most once per animation.
 *
 * The usual trick for restarting a CSS animation is to read `offsetWidth`,
 * which forces a synchronous layout of the whole document. At tick rate (the
 * venues push tens of messages a second) that was the single most expensive
 * thing on the page. The animation is 260 ms on the quote line and 700 ms in
 * the rail, so a restart that arrives sooner than that would be invisible
 * anyway: the element is already flashing.
 */
const flashAt = new WeakMap();

function flashPrice(el, up, minGap = 260) {
  const now = Date.now();
  if (now - (flashAt.get(el) || 0) < minGap) return;
  flashAt.set(el, now);
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth;
  el.classList.add(up ? 'flash-up' : 'flash-down');
}

function updateQuoteLine() {
  if (pageHidden()) return;
  const q = state.quotes.get(state.symbol);
  const candles = state.candles;
  const tick = state.lastTick;
  let last;
  let change;
  if (tick && Number.isFinite(tick.price)) {
    // Newest trade wins — this is the number that changes tick by tick.
    last = tick.price;
    if (q && Number.isFinite(q.open24h) && q.open24h > 0) change = last / q.open24h - 1;
    else change = q ? q.change : NaN;
  } else if (q && Number.isFinite(q.last)) {
    last = q.last;
    change = q.change;
  } else if (candles.length > 1) {
    last = candles[candles.length - 1].close;
    const prev = candles[candles.length - 2].close;
    change = prev ? last / prev - 1 : NaN;
  }
  if (!Number.isFinite(last)) return;

  const priceEl = $('#ql-price');
  const prevText = priceEl.textContent;
  const newText = formatPrice(last);
  priceEl.textContent = newText;
  const prevNum = Number(String(prevText).replace(/,/g, ''));
  if (Number.isFinite(prevNum) && prevNum !== last) flashPrice(priceEl, last > prevNum);
  const chg = $('#ql-change');
  chg.textContent = formatPercent(change);
  chg.classList.toggle('is-up', Number.isFinite(change) && change >= 0);
  chg.classList.toggle('is-down', Number.isFinite(change) && change < 0);
  $('#sym-dot').classList.toggle('is-down', Number.isFinite(change) && change < 0);
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

/**
 * Two blocks, the way the list was specified: everything that is not crypto
 * under "Markets" (indices, stocks, commodities, FX) and the coins below it.
 * An item without a `group` falls back to its kind, so a hand-added symbol
 * still lands somewhere sensible.
 */
const GROUPS = [
  { id: 'markets', label: 'Markets' },
  { id: 'crypto', label: 'Crypto' },
];

function groupOf(item) {
  if (item.group) return item.group;
  return item.kind === 'crypto' ? 'crypto' : 'markets';
}

/** Row tooltip: the instrument behind the ticker, plus the feed's delay. */
function rowTitle(w) {
  const name = w.name || (CATALOG[w.symbol] && CATALOG[w.symbol].name);
  const q = state.quotes.get(w.symbol);
  const parts = [name || w.symbol];
  if (w.kind !== 'crypto') parts.push(`Twelve Data · ${w.td || w.symbol} · delayed`);
  else parts.push(`${state.dataExchange.toUpperCase()} spot · live`);
  if (q && q.stale) parts.push('last known quote');
  return parts.join(' — ');
}

function renderWatchlist() {
  const wrap = $('#wl-scroll');
  const parts = [];
  $('#wl-count').textContent = String(state.watchlist.length);

  for (const group of GROUPS) {
    const items = state.watchlist.filter((w) => groupOf(w) === group.id);
    if (!items.length) continue;
    const ordered = [...items.filter((w) => w.star), ...items.filter((w) => !w.star)];
    parts.push(`<div class="wl-group-head">${escapeHtml(t(`wl.group.${group.id}`))}</div>`);
    for (const w of ordered) {
      const q = state.quotes.get(w.symbol);
      const last = q && Number.isFinite(q.last) ? formatPrice(q.last) : '—';
      const chg = q && Number.isFinite(q.change) ? formatPercent(q.change) : '—';
      const chgClass = q && Number.isFinite(q.change) ? (q.change >= 0 ? 'is-up' : 'is-down') : '';
      const active = w.symbol === state.symbol ? 'is-active' : '';
      const unavailable = q ? '' : 'is-unavailable';
      parts.push(`
        <div class="wl-row wl-kind-${w.kind} ${active} ${unavailable}" data-symbol="${escapeAttr(w.symbol)}" draggable="${state.editing}" tabindex="0" title="${escapeAttr(rowTitle(w))}" aria-label="${escapeAttr(t('wl.open', { symbol: w.symbol }))}">
          <span class="wl-grip" aria-hidden="true">⠿</span>
          <button class="wl-star ${w.star ? 'is-on' : ''}" data-action="star" aria-label="${escapeAttr(t('wl.pin', { symbol: w.symbol }))}">${w.star ? '★' : '☆'}</button>
          <span class="wl-sym"><span class="wl-kind-dot"></span>${escapeHtml(w.symbol)}</span>
          <span class="wl-last">${last}</span>
          <span class="wl-chg ${chgClass}">${chg}</span>
          <button class="wl-remove" data-action="remove" aria-label="${escapeAttr(t('wl.remove', { symbol: w.symbol }))}">✕</button>
        </div>`);
    }
  }
  wrap.innerHTML = parts.join('') || `<div class="wl-group-head">${escapeHtml(t('wl.empty'))}</div>`;
  // New nodes: every row's next quote must be painted even if its numbers did
  // not move since the last paint of the old node.
  rowSignatures.clear();
  $('#rail').classList.toggle('is-editing', state.editing);
  $('#wl-edit-btn').setAttribute('aria-pressed', String(state.editing));
  $('#rail-note').hidden = Boolean(getTwelveKey()) || !state.watchlist.some((w) => w.kind !== 'crypto');
  updateQuoteNote();
}

/** What each rail row currently shows, so an unchanged tick costs nothing. */
const rowSignatures = new Map();

function updateQuoteRow(symbol) {
  const q = state.quotes.get(symbol);
  if (!q) return;
  const sig = `${q.last}|${q.change}|${q.stale ? 1 : 0}`;
  if (rowSignatures.get(symbol) === sig) return;
  rowSignatures.set(symbol, sig);
  const row = document.querySelector(`.wl-row[data-symbol="${cssEscape(symbol)}"]`);
  if (!row) return;
  const lastEl = row.querySelector('.wl-last');
  const chgEl = row.querySelector('.wl-chg');
  if (!lastEl || !chgEl) return;
  const prevText = lastEl.textContent;
  const newText = Number.isFinite(q.last) ? formatPrice(q.last) : '—';
  if (prevText !== newText) {
    const prevNum = Number(prevText.replace(/,/g, ''));
    lastEl.textContent = newText;
    if (Number.isFinite(prevNum) && Number.isFinite(q.last)) flashPrice(lastEl, q.last >= prevNum, 700);
  }
  const chgText = Number.isFinite(q.change) ? formatPercent(q.change) : '—';
  if (chgEl.textContent !== chgText) chgEl.textContent = chgText;
  chgEl.classList.toggle('is-up', Number.isFinite(q.change) && q.change >= 0);
  chgEl.classList.toggle('is-down', Number.isFinite(q.change) && q.change < 0);
  row.classList.remove('is-unavailable');
  row.title = rowTitle(state.watchlist.find((w) => w.symbol === symbol) || { symbol });
}

function addWatchItem(symbol, kind, td) {
  const clean = resolveAlias(symbol);
  if (!clean) return false;
  if (state.watchlist.some((w) => w.symbol === clean)) return false;
  const cat = CATALOG[clean];
  const entry = {
    symbol: clean,
    kind: cat ? cat.kind : kind || guessKind(clean),
    td: td || (cat && cat.td) || clean,
    name: cat ? cat.name : undefined,
    star: false,
  };
  state.watchlist.push(entry);
  saveState();
  renderWatchlist();
  if (entry.kind === 'crypto' && feed) {
    feed.restart({ tickers: cryptoWatchlistSymbols() });
  }
  refreshQuotes();
  return true;
}

function guessKind(requested) {
  const symbol = resolveAlias(requested);
  if (CATALOG[symbol]) return CATALOG[symbol].kind;
  if (/^[A-Z0-9]{2,10}[\/-](USDT|USDC|USD|BTC|ETH)$/.test(symbol)) return 'crypto';
  if (/^[A-Z]{3}\/[A-Z]{3}$/.test(symbol)) return 'forex';
  return 'stock';
}

function removeWatchItem(symbol) {
  state.watchlist = state.watchlist.filter((w) => w.symbol !== symbol);
  saveState();
  renderWatchlist();
  if (feed) feed.restart({ tickers: cryptoWatchlistSymbols() });
}

function toggleStar(symbol) {
  const item = state.watchlist.find((w) => w.symbol === symbol);
  if (!item) return;
  item.star = !item.star;
  saveState();
  renderWatchlist();
}

function selectSymbol(requested) {
  const symbol = resolveAlias(requested);
  const item = itemFor(symbol);
  // This symbol's timeframes stay warm for the multi-timeframe matrix; every
  // other symbol's candle arrays are unreachable now.
  for (const key of seriesCache.keys()) {
    if (!key.startsWith(`${symbol}|`)) seriesCache.delete(key);
  }
  state.symbol = symbol;
  state.kind = item.kind;
  saveState();
  renderWatchlist();
  updateTitles();
  loadSymbol();
}

function setTimeframe(tf) {
  if (!TF_SECONDS[tf] || tf === state.tf) return;
  state.tf = tf;
  updateTitles();
  saveState();
  seriesCache.clear();
  loadSymbol();
}

/* Watchlist events (delegated) */
$('#wl-scroll').addEventListener('click', (e) => {
  const row = e.target.closest('.wl-row');
  if (!row) return;
  const symbol = row.dataset.symbol;
  const action = e.target.closest('[data-action]');
  if (action) {
    e.stopPropagation();
    if (action.dataset.action === 'star') toggleStar(symbol);
    if (action.dataset.action === 'remove') removeWatchItem(symbol);
    return;
  }
  selectSymbol(symbol);
});

$('#wl-scroll').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const row = e.target.closest('.wl-row');
  if (!row) return;
  e.preventDefault();
  selectSymbol(row.dataset.symbol);
});

/* Drag & drop reordering */
let dragSymbol = null;
$('#wl-scroll').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.wl-row');
  if (!row || !state.editing) return;
  dragSymbol = row.dataset.symbol;
  row.classList.add('is-dragging');
  e.dataTransfer.effectAllowed = 'move';
  try {
    e.dataTransfer.setData('text/plain', dragSymbol);
  } catch {
    /* Safari quirk */
  }
});
$('#wl-scroll').addEventListener('dragover', (e) => {
  if (!dragSymbol) return;
  const row = e.target.closest('.wl-row');
  if (!row) return;
  e.preventDefault();
  document.querySelectorAll('.wl-row.is-drop-target').forEach((r) => r.classList.remove('is-drop-target'));
  row.classList.add('is-drop-target');
});
$('#wl-scroll').addEventListener('drop', (e) => {
  const row = e.target.closest('.wl-row');
  if (!row || !dragSymbol) return;
  e.preventDefault();
  const target = row.dataset.symbol;
  if (target === dragSymbol) return;
  const from = state.watchlist.findIndex((w) => w.symbol === dragSymbol);
  const to = state.watchlist.findIndex((w) => w.symbol === target);
  if (from < 0 || to < 0) return;
  const [moved] = state.watchlist.splice(from, 1);
  state.watchlist.splice(to, 0, moved);
  saveState();
  renderWatchlist();
});
$('#wl-scroll').addEventListener('dragend', () => {
  dragSymbol = null;
  document.querySelectorAll('.wl-row.is-dragging, .wl-row.is-drop-target').forEach((r) => {
    r.classList.remove('is-dragging', 'is-drop-target');
  });
});

$('#wl-edit-btn').addEventListener('click', () => {
  state.editing = !state.editing;
  $('#rail').classList.toggle('is-editing', state.editing);
  $('#wl-edit-btn').setAttribute('aria-pressed', String(state.editing));
  document.querySelectorAll('.wl-row').forEach((r) => r.setAttribute('draggable', String(state.editing)));
  setStatus(state.editing ? t('status.edit') : '');
});

$('#wl-refresh-btn').addEventListener('click', () => {
  refreshQuotes();
  seriesCache.clear();
  loadMtf();
  setStatus(t('status.refreshed'));
  setTimeout(() => setStatus(''), 1500);
});

/* Add-symbol box */
const addBtn = $('#wl-add-btn');
const addBox = $('#wl-add');
const wlSearch = $('#wl-search');
const wlSuggest = $('#wl-suggest');
let universe = [];

addBtn.addEventListener('click', async () => {
  const open = addBox.hidden;
  addBox.hidden = !open;
  addBtn.setAttribute('aria-pressed', String(open));
  if (open) {
    wlSearch.focus();
    if (!universe.length) universe = await fetchUniverse(state.exchange);
    renderSuggestions('');
  }
});

function suggestionPool() {
  const crypto = universe.map((s) => ({ symbol: s, kind: 'crypto' }));
  const others = Object.entries(CATALOG).map(([symbol, v]) => ({ symbol, kind: v.kind }));
  return [...crypto, ...others];
}

function renderSuggestions(query) {
  const q = query.trim().toUpperCase();
  const pool = suggestionPool();
  const matches = (q ? pool.filter((p) => p.symbol.includes(q)) : pool).slice(0, 40);
  if (!matches.length) {
    wlSuggest.hidden = true;
    return;
  }
  wlSuggest.innerHTML = matches
    .map((m) => {
      const added = state.watchlist.some((w) => w.symbol === m.symbol);
      return `<button class="wl-sug ${added ? 'is-added' : ''}" data-symbol="${escapeAttr(m.symbol)}" data-kind="${m.kind}" role="option">
        <b>${escapeHtml(m.symbol)}</b><span class="sug-kind">${m.kind}${added ? ' · added' : ''}</span>
      </button>`;
    })
    .join('');
  wlSuggest.hidden = false;
}

wlSearch.addEventListener('input', () => renderSuggestions(wlSearch.value));
wlSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    addBox.hidden = true;
    addBtn.setAttribute('aria-pressed', 'false');
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const first = wlSuggest.querySelector('.wl-sug');
    if (first && !first.classList.contains('is-added')) {
      addWatchItem(first.dataset.symbol, first.dataset.kind);
    } else if (wlSearch.value.trim()) {
      const sym = wlSearch.value.trim().toUpperCase();
      addWatchItem(sym, guessKind(sym));
    }
    wlSearch.value = '';
    wlSuggest.hidden = true;
  }
});
wlSuggest.addEventListener('click', (e) => {
  const btn = e.target.closest('.wl-sug');
  if (!btn) return;
  if (!btn.classList.contains('is-added')) addWatchItem(btn.dataset.symbol, btn.dataset.kind);
  wlSearch.value = '';
  wlSuggest.hidden = true;
  wlSearch.focus();
});

/* ------------------------------------------------------------------ */
/* Symbol dialog                                                       */
/* ------------------------------------------------------------------ */

const symbolDialog = $('#symbol-dialog');
const symbolInput = $('#symbol-input');
const symbolResults = $('#symbol-results');
let dialogSelection = 0;
let dialogMatches = [];

function openSymbolDialog() {
  symbolDialog.hidden = false;
  $('#symbol-btn').setAttribute('aria-expanded', 'true');
  symbolInput.value = '';
  renderSymbolResults('');
  setTimeout(() => symbolInput.focus(), 0);
  if (!universe.length) fetchUniverse(state.exchange).then((list) => {
    universe = list;
    renderSymbolResults(symbolInput.value);
  });
}

function closeSymbolDialog() {
  symbolDialog.hidden = true;
  $('#symbol-btn').setAttribute('aria-expanded', 'false');
}

function renderSymbolResults(query) {
  const q = query.trim().toUpperCase();
  const pool = suggestionPool();
  dialogMatches = (q ? pool.filter((p) => p.symbol.includes(q)) : pool).slice(0, 60);
  dialogSelection = 0;
  symbolResults.innerHTML = dialogMatches
    .map((m, i) => {
      const q2 = state.quotes.get(m.symbol);
      const price = q2 && Number.isFinite(q2.last) ? formatPrice(q2.last) : '';
      return `<button class="sym-result" role="option" data-symbol="${escapeAttr(m.symbol)}" aria-selected="${i === 0}">
        <span>${escapeHtml(m.symbol)}</span><span class="sug-kind">${m.kind}</span><span class="res-price">${price}</span>
      </button>`;
    })
    .join('');
}

function moveDialogSelection(delta) {
  const items = [...symbolResults.querySelectorAll('.sym-result')];
  if (!items.length) return;
  dialogSelection = (dialogSelection + delta + items.length) % items.length;
  items.forEach((el, i) => el.setAttribute('aria-selected', String(i === dialogSelection)));
  items[dialogSelection].scrollIntoView({ block: 'nearest' });
}

symbolInput.addEventListener('input', () => renderSymbolResults(symbolInput.value));
symbolInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    moveDialogSelection(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    moveDialogSelection(-1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const sym = dialogMatches[dialogSelection] ? dialogMatches[dialogSelection].symbol : symbolInput.value.trim().toUpperCase();
    if (sym) {
      closeSymbolDialog();
      selectSymbol(sym);
    }
  }
});
symbolResults.addEventListener('click', (e) => {
  const btn = e.target.closest('.sym-result');
  if (!btn) return;
  closeSymbolDialog();
  selectSymbol(btn.dataset.symbol);
});
$('#symbol-btn').addEventListener('click', () => (symbolDialog.hidden ? openSymbolDialog() : closeSymbolDialog()));

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

const settingsDialog = $('#settings-dialog');

/**
 * The indicator switches are numerous and uniform, so they are declared once:
 * booleans by name, numbers with their range and default. The dialog markup
 * and this table must agree on the names — they are the settings keys.
 */
const SETTINGS_BOOLS = [
  'showDivBoxes', 'showDivLabels', 'showStochAreas', 'showDivOverlays',
  'enable15m', 'enable1h', 'enable1d', 'enable1w', 'enableBackground',
  'drawBuyBox', 'showThresholdShapes', 'showMtfMarkers', 'enableTrendbox', 'trendChannelFill',
  'retestSignals', 'trendFilter', 'trendStepSignals', 'enableRangeOsc',
  'showSrsig', 'enableRsiSma', 'hideRsiHeatmap', 'showRsiDiv',
  'enableSupertrend', 'stWicks', 'stLabels', 'stHighlight', 'stBlink',
  'enableVolumeProfile', 'vpSplit', 'vpPoc',
  'hideMomBuySell', 'hideMomLabels', 'hideRangeBox', 'highlightBreak',
  'showRegimeWash', 'showAdx', 'showDi', 'showChop', 'showEr', 'showSqueeze',
];

const SETTINGS_NUMBERS = {
  backgroundTransparency: [0, 100, 75],
  buysellOffset: [0, 10, 1.5],
  rangeLength: [2, 500, 50],
  rangeMult: [0.1, 10, 2],
  tpPct: [0.1, 100, 3],
  slPct: [0.1, 100, 1.5],
  trailAtrMult: [0, 20, 2],
  entryOffset: [0, 10, 1.5],
  exitEmaThreshold: [-50, 50, 0],
  trendboxTransparency: [0, 100, 50],
  flipMult: [0.1, 20, 2.86],
  maxStepAtr: [-5, 20, -0.034],
  bandMult: [0.1, 20, 2.02],
  holdBars: [0, 500, 0],
  stAtrPeriod: [1, 500, 22],
  stMult: [0.1, 20, 3],
  vpRows: [8, 200, 48],
  vpWidth: [40, 420, 110],
  vpValueArea: [10, 99, 70],
  vwapPeriod: [10, 1000, 250],
  historyBars: [200, 20000, 3000],
  adxLen: [2, 100, 14],
  chopLen: [2, 100, 14],
  erLen: [2, 200, 14],
  adxThreshold: [5, 60, 25],
  chopLevel: [30, 90, 61.8],
  sqzBbLen: [5, 100, 20],
  sqzBbMult: [0.5, 5, 2],
  sqzKcLen: [5, 100, 20],
  sqzKcMult: [0.5, 5, 1.5],
};

const formField = (f, name) => (f.elements && f.elements[name]) || f[name] || null;

/**
 * Settings are grouped by the panel that owns them, and the dialog opens on
 * one group at a time: the gear in a panel header shows only that panel's
 * inputs, the toolbar gear shows everything.
 *
 * `all` is the whole dialog. `data` is the chart-history and quote-key group,
 * which no single indicator owns — the watchlist's "Twelve Data key" link
 * opens straight to it.
 */
const SETTINGS_SCOPES = {
  all: null,
  price: 'set.scope.price',
  macd: 'set.scope.macd',
  regime: 'set.scope.regime',
  div: 'set.scope.div',
  data: 'set.scope.data',
};

let settingsScope = 'all';

function applySettingsScope(scope) {
  settingsScope = Object.prototype.hasOwnProperty.call(SETTINGS_SCOPES, scope) ? scope : 'all';
  const f = $('#settings-form');
  for (const fs of f.querySelectorAll?.('fieldset[data-scope]') || []) {
    fs.hidden = settingsScope !== 'all' && fs.dataset.scope !== settingsScope;
  }
  // The scope name rides on the title, so the dialog says which panel it is
  // showing rather than leaving the reader to infer it from the fields.
  const key = SETTINGS_SCOPES[settingsScope];
  const title = $('#settings-title');
  if (title) title.textContent = key ? `${t('set.title')} · ${t(key)}` : t('set.title');
  const all = $('#settings-all');
  if (all) all.hidden = settingsScope === 'all';
}

function openSettings(scope = 'all') {
  const f = $('#settings-form');
  for (const k of SETTINGS_BOOLS) {
    const el = formField(f, k);
    if (el) el.checked = Boolean(state.settings[k]);
  }
  for (const [k, [, , dflt]] of Object.entries(SETTINGS_NUMBERS)) {
    const el = formField(f, k);
    if (el) el.value = Number.isFinite(state.settings[k]) ? state.settings[k] : dflt;
  }
  f.macdFast.value = state.settings.fast;
  f.macdSlow.value = state.settings.slow;
  f.macdSignal.value = state.settings.signalLength;
  f.maxGap.value = state.settings.lookback;
  f.rsiLength.value = state.settings.rsiLength;
  f.rsiSmaLength.value = state.settings.smaLength;
  f.divLen.value = state.settings.divLen;
  f.divStochLength.value = state.settings.divStochLength;
  f.divSmoothK.value = state.settings.divSmoothK;
  f.divSmoothD.value = state.settings.divSmoothD;
  f.vortexLength.value = state.settings.vortexLength;
  f.stochLength.value = state.settings.stochLength;
  f.smoothK.value = state.settings.smoothK;
  f.smoothD.value = state.settings.smoothD;
  f.momRsiLength.value = state.settings.momRsiLength;
  f.momMacdFast.value = state.settings.momMacdFast;
  f.momMacdSlow.value = state.settings.momMacdSlow;
  f.momMacdSignal.value = state.settings.momMacdSignal;
  f.boxLength.value = state.settings.boxLength;
  f.boxMult.value = state.settings.boxMult;
  f.buyThreshold.value = state.settings.buyThreshold;
  f.sellProfit.value = state.settings.sellProfit;
  f.mtfList.value = state.settings.mtf.join(',');
  f.showDivBoxes.checked = Boolean(state.settings.showDivBoxes);
  f.showDivLabels.checked = Boolean(state.settings.showDivLabels);
  f.showStochAreas.checked = Boolean(state.settings.showStochAreas);
  f.showDivOverlays.checked = Boolean(state.settings.showDivOverlays);
  for (const radio of f.querySelectorAll?.('input[name="vwapMode"]') || []) {
    radio.checked = radio.value === (state.settings.vwapMode || 'session');
  }
  f.tdKey.value = getTwelveKey();
  f.tdKey.type = 'password';
  applySettingsScope(scope);
  settingsDialog.hidden = false;
  $('#settings-btn').setAttribute('aria-expanded', 'true');
}

function closeSettings() {
  settingsDialog.hidden = true;
  $('#settings-btn').setAttribute('aria-expanded', 'false');
}

/* The toolbar gear is the whole dialog; each panel's gear is its own group. */
$('#settings-btn').addEventListener('click', () => openSettings('all'));
$('#price-settings').addEventListener('click', () => openSettings('price'));
$('#macd-settings').addEventListener('click', () => openSettings('macd'));
$('#regime-settings').addEventListener('click', () => openSettings('regime'));
$('#div-settings').addEventListener('click', () => openSettings('div'));
$('#td-open').addEventListener('click', () => openSettings('data'));
$('#settings-all').addEventListener('click', () => applySettingsScope('all'));

$('#settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const historyBefore = state.settings.historyBars;
  const clampInt = (v, lo, hi, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  state.settings = {
    ...state.settings,
    fast: clampInt(f.macdFast.value, 2, 200, 12),
    slow: clampInt(f.macdSlow.value, 3, 400, 26),
    signalLength: clampInt(f.macdSignal.value, 2, 200, 9),
    lookback: clampInt(f.maxGap.value, 10, 500, 50),
    vortexLength: clampInt(f.vortexLength.value, 2, 100, 14),
    stochLength: clampInt(f.stochLength.value, 2, 100, 14),
    smoothK: clampInt(f.smoothK.value, 1, 50, 3),
    smoothD: clampInt(f.smoothD.value, 1, 50, 3),
    momRsiLength: clampInt(f.momRsiLength.value, 2, 200, 12),
    momMacdFast: clampInt(f.momMacdFast.value, 2, 100, 4),
    momMacdSlow: clampInt(f.momMacdSlow.value, 3, 200, 28),
    momMacdSignal: clampInt(f.momMacdSignal.value, 2, 100, 12),
    boxLength: clampInt(f.boxLength.value, 5, 300, 50),
    boxMult: Math.min(10, Math.max(0.2, Number(f.boxMult.value) || 2)),
    buyThreshold: Math.min(0, Math.max(-3, Number(f.buyThreshold.value) || -1)),
    sellProfit: Math.min(50, Math.max(0.1, Number(f.sellProfit.value) || 3)),
    mtf: f.mtfList.value
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => TF_SECONDS[s]),
    rsiLength: clampInt(f.rsiLength.value, 2, 200, 14),
    smaLength: clampInt(f.rsiSmaLength.value, 2, 200, 14),
    divLen: clampInt(f.divLen.value, 5, 500, 25),
    divStochLength: clampInt(f.divStochLength.value, 2, 100, 14),
    divSmoothK: clampInt(f.divSmoothK.value, 1, 50, 3),
    divSmoothD: clampInt(f.divSmoothD.value, 1, 50, 3),
    showDivBoxes: f.showDivBoxes.checked,
    showDivLabels: f.showDivLabels.checked,
    showStochAreas: f.showStochAreas.checked,
    showDivOverlays: f.showDivOverlays.checked,
  };
  // The indicator switches, read through the same table the dialog is filled from.
  for (const k of SETTINGS_BOOLS) {
    const el = formField(f, k);
    if (el) state.settings[k] = Boolean(el.checked);
  }
  for (const [k, [lo, hi, dflt]] of Object.entries(SETTINGS_NUMBERS)) {
    const el = formField(f, k);
    if (!el) continue;
    const n = Number(el.value);
    state.settings[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }
  const vwapRadio = f.querySelector?.('input[name="vwapMode"]:checked');
  if (vwapRadio && VWAP_MODES[vwapRadio.value] !== undefined) state.settings.vwapMode = vwapRadio.value;
  if (!state.settings.mtf.length) state.settings.mtf = [...DEFAULT_SETTINGS.mtf];
  if (f.tdKey.value.trim()) setTwelveKey(f.tdKey.value);
  saveState();
  closeSettings();
  seriesCache.clear();
  $('#rail-note').hidden = true;
  updateQuoteNote();
  refreshQuotes();
  // More (or fewer) bars means a new request: changing the count while 600
  // bars are on screen would otherwise do nothing until the next reload.
  const historyChanged = state.settings.historyBars !== historyBefore;
  if (historyChanged) seriesCache.clear();
  // `fresh`: new settings must reach a folded panel's model too, not just the
  // ones on screen.
  if (state.candles.length && !historyChanged) renderAll({ fresh: true });
  // Rows, width and the value area live in the same dialog.
  volumeProfile.setSettings();
  syncBlink();
  loadMtf();
  // A history change reloads any symbol; the other settings only need a full
  // reload for the non-crypto feeds, whose symbol mapping can change.
  if (historyChanged || state.kind !== 'crypto') loadSymbol();
});

/* Overlay close buttons / backdrop / escape */
document.querySelectorAll('.overlay').forEach((ov) => {
  ov.addEventListener('mousedown', (e) => {
    if (e.target === ov) {
      ov.hidden = true;
      $('#symbol-btn').setAttribute('aria-expanded', 'false');
      $('#settings-btn').setAttribute('aria-expanded', 'false');
    }
  });
});
document.addEventListener('click', (e) => {
  const close = e.target.closest('[data-close-dialog]');
  if (close) close.closest('.overlay').hidden = true;
});

/* ------------------------------------------------------------------ */
/* Toolbar                                                             */
/* ------------------------------------------------------------------ */

/* Interface size */
$('#ui-minus').addEventListener('click', () => stepUiScale(-1));
$('#ui-plus').addEventListener('click', () => stepUiScale(1));
$('#ui-value').addEventListener('click', () => applyUiScale(1));

/* ------------------------------------------------------------------ */
/* Skins                                                               */
/* ------------------------------------------------------------------ */

/**
 * The palettes from NikPak's skin table (see assets/css/skins.css). The two
 * Nikkoid finishes lead because they are the house look; the rest are a few
 * built-ins that survive at a glance on a chart.
 */
const SKINS = [
  { id: 'nikkoid', name: 'Nikkoid Blue', theme: 'dark', swatch: ['#04091C', '#1E9BFF'] },
  { id: 'nikkoid-light', name: 'Nikkoid Bright', theme: 'light', swatch: ['#EEF5FF', '#1E9BFF'] },
  // 8-Bit and Matrix sit here, beside the Nikkoid pair, rather than at the end
  // of the list (Nicol, 2026-11-28): they are the two he switches to, and the
  // menu scrolls once it holds nineteen rows, so anything at the tail was off
  // the bottom of the dropdown and looked absent.
  { id: '8bit', name: '8-Bit Game', theme: 'dark', swatch: ['#000000', '#3D7BFF'] },
  { id: 'matrix', name: 'Matrix', theme: 'dark', swatch: ['#000000', '#00FF41'] },
  // Platform skins, beside the favourites: each is the look of that system,
  // which is what someone switching to it is after (Nicol, 2026-11-28).
  { id: 'mac', name: 'Mac', theme: 'light', swatch: ['#F2F2F7', '#007AFF'] },
  { id: 'unix', name: 'Unix', theme: 'dark', swatch: ['#0F0F10', '#FF8C1A'] },
  { id: 'windows', name: 'Windows', theme: 'dark', swatch: ['#202020', '#4CC2FF'] },
  { id: 'usa', name: 'USA', theme: 'dark', swatch: ['#0B1B3A', '#B22234'] },
  // Nikkomander's gallery, curated for a chart (see README, "Skins").
  { id: 'tcblack', name: 'Black Skin', theme: 'dark', swatch: ['#181818', '#8AB4F8'] },
  { id: 'terminal', name: 'Phosphor', theme: 'dark', swatch: ['#020A02', '#33FF66'] },
  { id: 'highvis', name: 'High Visibility', theme: 'dark', swatch: ['#000000', '#FFE700'] },
  { id: 'harbor', name: 'Harbor', theme: 'dark', swatch: ['#0B1E28', '#35B8D6'] },
  { id: 'classic', name: 'Classic Blue', theme: 'dark', swatch: ['#0000A8', '#22D3EE'] },
  { id: 'solarized', name: 'Solarized Dark', theme: 'dark', swatch: ['#002B36', '#268BD2'] },
  { id: 'aquamarine', name: 'Aquamarine', theme: 'dark', swatch: ['#001E24', '#2FD4C8'] },
  { id: 'mars', name: 'Mars Explorer', theme: 'dark', swatch: ['#170B04', '#FF7A3D'] },
  { id: 'purplerain', name: 'Purple Rain', theme: 'dark', swatch: ['#0B0220', '#B26CFF'] },
  { id: 'moon', name: 'Moon', theme: 'dark', swatch: ['#000A16', '#8FB4F5'] },
  { id: 'iceland', name: 'Cold Iceland', theme: 'light', swatch: ['#F3F9FC', '#1E7FB8'] },
  { id: 'tropical', name: 'Tropical', theme: 'light', swatch: ['#F2FBF7', '#0E9F86'] },
  // The other built-ins, kept from the original set.
  { id: 'nord', name: 'Nord', theme: 'dark', swatch: ['#2e3440', '#88c0d0'] },
  { id: 'dracula', name: 'Dracula', theme: 'dark', swatch: ['#282a36', '#bd93f9'] },
  { id: 'amber', name: 'Amber', theme: 'dark', swatch: ['#120d06', '#ffb040'] },
];

const skinMenu = $('#skin-menu');
const skinBtn = $('#skin-btn');

function currentSkin() {
  return SKINS.find((s) => s.id === state.skin) || SKINS[0];
}

/** Read a skin's live custom properties so the canvas matches the CSS. */
function skinColors() {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  return {
    bg: pick('--bg', '#04091C'),
    deep: pick('--bg-deep', '#020610'),
    text: pick('--text-dim', '#8FA9CC'),
    grid: pick('--line-soft', 'rgba(95,196,255,0.11)'),
    border: pick('--line', 'rgba(95,196,255,0.22)'),
    up: pick('--up', '#3DDC97'),
    down: pick('--down', '#FF6B7A'),
    accent: pick('--accent', '#1E9BFF'),
    ink: pick('--text', '#EAF4FF'),
  };
}

/** Re-colour the three chart instances to the active skin. */
function applyChartTheme() {
  const c = skinColors();
  const opts = {
    layout: { background: { type: 'solid', color: c.bg }, textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.border },
    timeScale: { borderColor: c.border },
  };
  for (const chart of [priceChart, macdChart, regimeChart, divChart]) chart.applyOptions(opts);

  // The overlay canvas paints its own pixels, so keep its palette in step.
  chartPalette = { up: c.up, down: c.down, accent: c.accent };
  drawingLayer.redraw();

  candleSeries.applyOptions({
    upColor: c.up, downColor: c.down,
    borderUpColor: c.up, borderDownColor: c.down,
    wickUpColor: c.up, wickDownColor: c.down,
  });
  macdSeries.applyOptions({ color: c.accent });
  // ADX is the pane's main line: follow the skin's strongest text colour so
  // it stays legible on both dark and light themes.
  adxSeries.applyOptions({ color: c.ink });

  // Pane overlays bake their colours into the layers, so the SuperTrend line
  // and fill (which follow the skin's up/down) need a fresh render to change.
  if (state.candles && state.candles.length) renderAll();
}

function setSkin(id, { persist = true } = {}) {
  const skin = SKINS.find((s) => s.id === id) || SKINS[0];
  state.skin = skin.id;
  document.documentElement.setAttribute('data-skin', skin.id);
  document.documentElement.setAttribute('data-theme', skin.theme);

  const label = $('#skin-name');
  if (label) label.textContent = skin.name;
  const dot = $('#skin-dot');
  if (dot) dot.style.setProperty('--skin-preview', skin.swatch[1]);

  const moon = $('#dn-moon');
  const sun = $('#dn-sun');
  if (moon && sun) {
    moon.style.display = skin.theme === 'dark' ? '' : 'none';
    sun.style.display = skin.theme === 'dark' ? 'none' : '';
  }

  skinMenu.querySelectorAll('.skin-row').forEach((row) => {
    row.setAttribute('aria-checked', String(row.dataset.skin === skin.id));
  });

  applyChartTheme();
  if (persist) saveState();
}

function renderSkinMenu() {
  skinMenu.innerHTML = SKINS.map(
    (s) => `<button class="skin-row" role="menuitemradio" aria-checked="false" data-skin="${s.id}">
      <span class="skin-swatch" style="--sw-a:${s.swatch[0]};--sw-b:${s.swatch[1]}"></span>
      <span>${escapeHtml(s.name)}</span>
      <span class="skin-hint">${s.theme === 'light' ? 'bright' : 'dark'}</span>
    </button>`,
  ).join('');
}

function openSkinMenu() {
  skinMenu.hidden = false;
  skinBtn.setAttribute('aria-expanded', 'true');
  const active = skinMenu.querySelector('[aria-checked="true"]');
  if (active) active.focus();
}

function closeSkinMenu({ focusButton = false } = {}) {
  skinMenu.hidden = true;
  skinBtn.setAttribute('aria-expanded', 'false');
  if (focusButton) skinBtn.focus();
}

renderSkinMenu();

skinBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (skinMenu.hidden) openSkinMenu();
  else closeSkinMenu();
});

skinMenu.addEventListener('click', (e) => {
  const row = e.target.closest('.skin-row');
  if (!row) return;
  setSkin(row.dataset.skin);
  closeSkinMenu();
});

document.addEventListener('click', (e) => {
  if (!skinMenu.hidden && !e.target.closest('.skin-picker')) closeSkinMenu();
});

/* One button for the two house finishes, like the apps' sun / moon. */
/* The sun/moon button flips between light and dark, read from the *active*
   skin rather than assumed to be one of the two Nikkoid finishes: with Cold
   Iceland or Tropical chosen, the old test saw "not nikkoid-light" and
   switched to the light Nikkoid, so the button appeared to do nothing. It now
   goes to the opposite brightness, whichever skin you are on. */
$('#daynight-btn').addEventListener('click', () => {
  setSkin(currentSkin().theme === 'light' ? 'nikkoid' : 'nikkoid-light');
});

$('#tfbar').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-tf]');
  if (btn) setTimeframe(btn.dataset.tf);
});

$('#venue-select').addEventListener('change', (e) => {
  state.exchange = e.target.value;
  seriesCache.clear();
  saveState();
  loadSymbol();
});

$('#theme-btn').addEventListener('click', () => {
  state.candleStyle = state.candleStyle === 'candles' ? 'line' : 'candles';
  candleSeries.applyOptions({ visible: state.candleStyle === 'candles' });
  lineSeries.applyOptions({ visible: state.candleStyle === 'line' });
  saveState();
});

/* ------------------------------------------------------------------ */
/* Focus mode — candles only                                           */
/* ------------------------------------------------------------------ */

/**
 * "Hide everything but the candles" (F, or the eye in the top bar).
 *
 * Unlike the Settings switches this is a view state, not a preference: it is
 * remembered for the session and applied again on reload, but it never edits
 * your indicator settings. What it hides is everything drawn *over* the price
 * chart — EMAs, VWAP, SuperTrend, the volume profile, threshold dots, range
 * box, trendbox, buy/sell labels, divergence markers and drawings — while the
 * candles, the time axis, the crosshair, the four panels and the watchlist stay
 * exactly as they were.
 */
function applyFocus() {
  const on = Boolean(state.focus);
  document.body.classList.toggle('is-focus', on);

  // Series the app owns: hidden rather than detached, so switching back is
  // instant and needs no recompute of the models.
  for (const [len, series] of Object.entries(emaOverlays)) series.applyOptions({ visible: !on });
  for (const series of [lineSeries, vwapSeries]) series.applyOptions({ visible: !on });
  for (const series of [boxTopSeries, boxMidSeries, boxBottomSeries]) series.applyOptions({ visible: !on });
  // Divergence projections live on this pane too, in their own line series.
  for (const series of divPriceLines) series.applyOptions({ visible: !on });

  // The pane overlay primitive paints every price-pane shape in one pass; in
  // focus mode it is detached, which also stops it drawing on each frame.
  priceShapes.setVisible(!on);
  edgeShapes.setVisible(!on);
  // The divergence boxes/labels on this pane are their own primitive, not part
  // of priceLayers, so they need the same treatment.
  divPriceOverlay.setVisible(!on);
  volumeProfile.setVisible(!on);
  // Both directions go through renderMarkers so its change signature stays
  // honest: clearing the markers by hand here would leave the signature
  // claiming they were still painted, and leaving focus would skip the
  // rebuild.
  if (model) renderMarkers(model, momModel, divModel);
  else if (on) candleSeries.setMarkers([]);

  // Drawings have their own visibility switch (H). Focus hides them without
  // losing that state, so leaving focus restores whatever it was.
  drawingLayer.setFocusHidden(on);

  const btn = $('#focus-btn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Show indicators (F)' : 'Candles only (F)';
  }
  if (!on && model) {
    const folded = state.layout.folded || {};
    renderPrice(momModel);
    renderPriceLayers(model);
    // A folded panel is still suspended here: leaving focus repaints what is
    // on screen, not what is folded away.
    if (!folded.macd) renderMacd(model);
    if (!folded.regime && regimeModel) renderRegime(regimeModel);
    // Re-attach the divergence overlay with its signals, and let the chip
    // reappear, only once focus is over.
    if (divModel) renderDivergence(divModel, { pane: !folded.div });
    if (divModel) divPriceOverlay.setSignals(divModel.signals.slice(-8));
  }
  updateStChip();
  setStatus(on ? t('status.focus') : '');
  if (!on) setTimeout(() => setStatus(''), 1200);
}

function setFocus(on, { persist = true } = {}) {
  state.focus = Boolean(on);
  applyFocus();
  if (persist) saveState();
}

function toggleFocus() {
  setFocus(!state.focus);
}

/* ------------------------------------------------------------------ */
/* Keyboard shortcuts                                                  */
/* ------------------------------------------------------------------ */

/**
 * The one list from which both the handler's tool keys and the help sheet are
 * built — adding a shortcut here is enough to document it.
 */
const SHORTCUT_GROUPS = [
  {
    key: 'sc.markets',
    items: [
      { key: 'sc.symbol', keys: ['/'] },
      { key: 'sc.timeframe', keys: ['1', '–', '7'] },
      { key: 'sc.settings', keys: ['S'] },
      { key: 'sc.guide', keys: ['G'] },
      { key: 'sc.focus', keys: ['F'] },
      { key: 'sc.size', keys: ['Ctrl', '+ / − / 0'] },
    ],
  },
  {
    key: 'sc.panels',
    items: [
      { key: 'sc.fold', keys: ['Alt', '2 / 3 / 4'] },
      { key: 'sc.resize', keys: ['↑', '↓'] },
      { key: 'sc.reset', keys: ['Double-click', 'divider'] },
    ],
  },
  {
    key: 'sc.drawing',
    items: [
      { key: 'sc.cursor', keys: ['Alt', 'X'] },
      { key: 'sc.lines', keys: ['Alt', 'T / H / V / R'] },
      { key: 'sc.measure', keys: ['Alt', 'M'] },
      { key: 'sc.undo', keys: ['Ctrl', 'Z / Shift+Z'] },
      { key: 'sc.constrain', keys: ['Shift', 'while dragging'] },
      { key: 'sc.copy', keys: ['Ctrl', 'C / V'] },
      { key: 'sc.delete', keys: ['Del'] },
      { key: 'sc.hide', keys: ['H'] },
      { key: 'sc.cancel', keys: ['Esc'] },
    ],
  },
  {
    key: 'sc.dialogs',
    items: [
      { key: 'sc.move', keys: ['↑', '↓'] },
      { key: 'sc.enter', keys: ['Enter'] },
      { key: 'sc.close', keys: ['Esc'] },
      { key: 'sc.sheet', keys: ['?'] },
    ],
  },
];

const shortcutsDialog = $('#shortcuts-dialog');

function renderShortcuts() {
  const grid = $('#shortcuts-grid');
  if (!grid) return;
  const parts = [];
  for (const group of SHORTCUT_GROUPS) {
    parts.push(`<div class="sc-group">${escapeHtml(t(group.key))}</div>`);
    for (const item of group.items) {
      parts.push(
        `<div class="sc-label">${escapeHtml(t(item.key))}</div>` +
          `<div class="sc-keys">${item.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</div>`,
      );
    }
  }
  grid.innerHTML = parts.join('');
}

function openShortcuts() {
  renderShortcuts();
  shortcutsDialog.hidden = false;
  $('#shortcuts-btn').setAttribute('aria-expanded', 'true');
}

/* ------------------------------------------------------------------ */
/* Language                                                            */
/* ------------------------------------------------------------------ */

const langMenu = $('#lang-menu');
const langBtn = $('#lang-btn');

function setLanguage(code, { persist = true } = {}) {
  state.lang = LANGS.some((l) => l.code === code) ? code : 'en';
  applyLanguage(state.lang);
  renderLanguageMenu(langMenu, langBtn, setLanguage);
  if (persist) saveState();
  // Everything the app writes at run time is rebuilt in the new language:
  // statuses, the watchlist chrome, the guide's contents and the chart labels.
  renderWatchlist();
  renderMtfStrip();
  renderProfileMenu();
  updateTitles();
  updateStChip();
  rebuildGuideContents();
  if (typeof updateVisitChip === 'function') updateVisitChip();
  // The dialog title is rewritten by applyLanguage; put the scope name back.
  if (!settingsDialog.hidden) applySettingsScope(settingsScope);
  if (state.candles.length) renderAll();
}

function closeLangMenu({ focusButton = false } = {}) {
  if (!langMenu) return;
  langMenu.hidden = true;
  if (langBtn) langBtn.setAttribute('aria-expanded', 'false');
  if (focusButton && langBtn) langBtn.focus();
}

if (langBtn && langMenu) {
  langBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = langMenu.hidden;
    langMenu.hidden = !open;
    langBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!langMenu.hidden && !e.target.closest('.lang-picker')) closeLangMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !langMenu.hidden) closeLangMenu({ focusButton: true });
  });
}

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

/**
 * The profile chip. No accounts: a visitor picks a name, and their pairs,
 * settings, drawings and layout are saved under it (store.js keeps the id in a
 * cookie and the data in localStorage). Two people sharing a browser each open
 * their own profile and never see the other's chart.
 *
 * Switching reloads the page. Every module reads its state once, at import, so
 * a reload is both the simplest and the safest way to hand the app a different
 * visitor's data — and it is instant, since nothing has to be fetched to do it.
 */
const profileBtn = $('#profile-btn');
const profileMenu = $('#profile-menu');
const profileNameEl = $('#profile-name');
const profileDialog = $('#profile-dialog');
const profileForm = $('#profile-form');
const profileTitle = $('#profile-dialog-title');
const profileNameRow = $('#profile-name-row');
const profileNameInput = $('#profile-name-input');
const profileNote = $('#profile-note');
const profileSaveBtn = $('#profile-save');

let profileDialogMode = 'new'; // new | rename | delete

function renderProfileMenu() {
  if (!profileMenu) return;
  const list = listProfiles();
  const activeId = activeProfileId();
  const active = list.find((p) => p.id === activeId) || list[0];
  if (profileNameEl) profileNameEl.textContent = active.name;

  profileMenu.innerHTML =
    list
      .map(
        (p) =>
          `<button type="button" class="menu-item" role="menuitemradio" aria-checked="${p.id === activeId}" data-profile="${escapeAttr(p.id)}">` +
          `<span class="profile-check" aria-hidden="true">${p.id === activeId ? '✓' : ''}</span>` +
          `<span>${escapeHtml(p.name)}</span>` +
          `</button>`,
      )
      .join('') +
    '<div class="menu-sep"></div>' +
    `<button type="button" class="menu-item" role="menuitem" data-profile-action="new">${escapeHtml(t('prof.new'))}</button>` +
    `<button type="button" class="menu-item" role="menuitem" data-profile-action="rename">${escapeHtml(t('prof.rename'))}</button>` +
    `<button type="button" class="menu-item" role="menuitem" data-profile-action="delete"${list.length <= 1 ? ' disabled' : ''}>${escapeHtml(t('prof.delete'))}</button>`;
}

function closeProfileMenu({ focusButton = false } = {}) {
  if (!profileMenu || profileMenu.hidden) return;
  profileMenu.hidden = true;
  if (profileBtn) {
    profileBtn.setAttribute('aria-expanded', 'false');
    if (focusButton) profileBtn.focus();
  }
}

function openProfileDialog(mode) {
  if (!profileDialog) return;
  profileDialogMode = mode;
  const active = activeProfile();
  profileNote.hidden = mode !== 'delete';
  profileNameRow.hidden = mode === 'delete';
  profileNameInput.value = mode === 'rename' ? active.name : '';
  profileTitle.textContent = t(mode === 'new' ? 'prof.new' : mode === 'rename' ? 'prof.rename' : 'prof.delete');
  profileSaveBtn.textContent = t(mode === 'delete' ? 'prof.deleteConfirm' : 'prof.save');
  if (mode === 'delete') profileNote.textContent = t('prof.deleteBody', { name: active.name });
  profileDialog.hidden = false;
  if (mode !== 'delete') setTimeout(() => profileNameInput.focus(), 0);
}

function closeProfileDialog() {
  if (profileDialog) profileDialog.hidden = true;
}

function applyProfileDialog() {
  if (profileDialogMode === 'delete') {
    const result = deleteProfile(activeProfileId());
    if (!result.ok) {
      profileNote.hidden = false;
      profileNote.textContent = t(result.reason === 'last' ? 'prof.deleteLast' : 'prof.deleteGone');
      return;
    }
    // The deleted profile may have been the active one: reload into whichever
    // profile is now current.
    location.reload();
    return;
  }

  const name = profileNameInput.value.trim();
  if (!name) {
    profileNameInput.focus();
    return;
  }
  const activeId = activeProfileId();
  if (profileDialogMode === 'rename') {
    renameProfile(activeId, name);
    renderProfileMenu();
    closeProfileDialog();
    setStatus(t('prof.renamed', { name }));
    setTimeout(() => setStatus(''), 1600);
    return;
  }
  const created = createProfile(name);
  switchProfile(created.id);
  location.reload();
}

if (profileBtn && profileMenu) {
  profileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = profileMenu.hidden;
    renderProfileMenu();
    profileMenu.hidden = !open;
    profileBtn.setAttribute('aria-expanded', String(open));
  });

  profileMenu.addEventListener('click', (e) => {
    const row = e.target.closest('[data-profile]');
    if (row) {
      closeProfileMenu();
      const id = row.dataset.profile;
      if (id && id !== activeProfileId() && switchProfile(id)) location.reload();
      return;
    }
    const action = e.target.closest('[data-profile-action]');
    if (!action || action.disabled) return;
    closeProfileMenu();
    openProfileDialog(action.dataset.profileAction);
  });

  document.addEventListener('click', (e) => {
    if (!profileMenu.hidden && !e.target.closest('.profile-picker')) closeProfileMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!profileMenu.hidden) closeProfileMenu({ focusButton: true });
    else if (profileDialog && !profileDialog.hidden) closeProfileDialog();
  });
}

if (profileForm) {
  profileForm.addEventListener('submit', (e) => {
    e.preventDefault();
    applyProfileDialog();
  });
}
for (const btn of document.querySelectorAll('[data-close-profile]')) {
  btn.addEventListener('click', () => closeProfileDialog());
}
if (profileDialog) {
  profileDialog.addEventListener('mousedown', (e) => {
    if (e.target === profileDialog) closeProfileDialog();
  });
}

/* ------------------------------------------------------------------ */
/* Visit counter                                                       */
/* ------------------------------------------------------------------ */

/**
 * The little "N visits" chip in the status bar.
 *
 * The number is the site-wide page-load total from a free public counter (one
 * increment per browser per day, so reloading does not inflate it). Offline,
 * or if that service ever disappears, the last figure seen is shown and this
 * browser's own load count backs it up — the chip never goes blank or blocks
 * the app.
 */
async function updateVisitChip() {
  const el = $('#status-visits');
  if (!el) return;
  const paint = (n) => {
    el.hidden = false;
    el.textContent = t('visits.chip', { n: Number(n).toLocaleString() });
    el.title = t('visits.tip');
  };
  const cached = cachedGlobalVisits();
  if (cached.value > 0) paint(cached.value);
  const result = await recordVisit();
  if (result.global > 0) paint(result.global);
  else if (result.local > 0) paint(result.local);
}

/* ------------------------------------------------------------------ */
/* New builds                                                          */
/* ------------------------------------------------------------------ */

/**
 * The page is a static file on an FTP host, so there is no server to push an
 * update to an open tab. Instead the built page carries its own build id (the
 * <meta name="build"> tag bundle.mjs fills in) and a deploy writes the same id
 * into a version.json beside it. Polling that file is how a tab left open all
 * day learns a new build exists.
 *
 * **It waits for a click.** The notice is a modal in the middle of the window
 * (Nicol, 2026-11-28) and Continue is the only way out: it reloads into the new
 * build. There is no timer and no Escape, because the point is that everyone
 * ends up on the new page - a notice that could be dismissed without reloading
 * would leave people on the old build for good, which is exactly the problem
 * this exists to solve.
 */
const BUILD_ID = document.querySelector('meta[name="build"]')?.getAttribute('content') || '';
const BUILD_POLL_MS = 60 * 1000;

let buildOfferMade = false;

function bootWatchable() {
  // A served page has version.json beside it. file:// (the double-clickable
  // single file) and the Electron shell's mytrading:// scheme do not, and
  // "dev" is a multi-file serve where the id would never match.
  return /^https?:$/.test(location.protocol) && BUILD_ID && BUILD_ID !== 'dev';
}

function watchForNewBuild() {
  if (!bootWatchable()) return;
  const modal = $('#update-overlay');
  const button = $('#update-continue');
  if (!modal || !button) return;

  button.addEventListener('click', () => location.reload());

  // A modal that lets Tab wander into the page behind it is not modal. There is
  // one control, so keep the focus on it; Escape does nothing, deliberately.
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); button.focus(); }
    else if (e.key === 'Escape') e.preventDefault();
  });

  const offer = () => {
    if (buildOfferMade) return;
    buildOfferMade = true;
    modal.hidden = false;
    button.focus();
  };

  const poll = async () => {
    if (buildOfferMade || pageHidden()) return;
    try {
      const res = await fetch('version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (info && info.build && info.build !== BUILD_ID) offer();
    } catch {
      /* offline, or the file is not there: try again on the next poll */
    }
  };

  setInterval(poll, BUILD_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!pageHidden()) poll();
  });
  poll();
}

/* ------------------------------------------------------------------ */
/* User guide                                                          */
/* ------------------------------------------------------------------ */

const guideDialog = $('#guide-dialog');
let guideBuilt = false;

/**
 * The guide's contents list is built from the sections themselves, so a new
 * section needs no second edit, and the shortcut table is rendered from the
 * same SHORTCUT_GROUPS the ? sheet uses.
 */
/** The guide's contents list, rebuilt whenever the language changes. */
function rebuildGuideContents() {
  const body = $('#guide-body');
  const toc = $('#guide-toc');
  if (!body || !toc) return;
  const sections = [...body.querySelectorAll('section[id]')];
  toc.innerHTML =
    `<span class="guide-toc-title">${escapeHtml(t('guide.contents'))}</span>` +
    sections
      .map((s) => `<button type="button" class="guide-toc-link" data-guide-target="${s.id}">${escapeHtml(s.querySelector('h3')?.textContent || s.id)}</button>`)
      .join('');
  if (!toc.dataset.bound) {
    toc.dataset.bound = '1';
    toc.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-guide-target]');
      if (!btn) return;
      body.querySelector(`#${btn.dataset.guideTarget}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
}

/** The shortcut table, rendered from the one list the handler also uses. */
function renderShortcutTable() {
  const keys = $('#guide-keys');
  if (!keys) return;
  const parts = [];
  for (const group of SHORTCUT_GROUPS) {
    parts.push(`<div class="sc-group">${escapeHtml(t(group.key))}</div>`);
    for (const item of group.items) {
      parts.push(
        `<div class="sc-label">${escapeHtml(t(item.key))}</div>` +
          `<div class="sc-keys">${item.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</div>`,
      );
    }
  }
  keys.innerHTML = parts.join('');
}

function buildGuide() {
  if (guideBuilt) return;
  const body = $('#guide-body');
  if (!body) return;
  rebuildGuideContents();
  renderShortcutTable();
  guideBuilt = true;
}

function openGuide() {
  buildGuide();
  renderShortcutTable();
  rebuildGuideContents();
  if (guideDialog) guideDialog.hidden = false;
  const btn = $('#guide-btn');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  // A guide opens at the top, not where it was left.
  const body = $('#guide-body');
  if (body) body.scrollTop = 0;
}

function closeGuide() {
  if (guideDialog) guideDialog.hidden = true;
  const btn = $('#guide-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function closeShortcuts() {
  shortcutsDialog.hidden = true;
  $('#shortcuts-btn').setAttribute('aria-expanded', 'false');
}

/** Close every modal and put the toolbar buttons back to rest. */
function closeOverlays() {
  for (const ov of document.querySelectorAll('.overlay')) ov.hidden = true;
  $('#symbol-btn').setAttribute('aria-expanded', 'false');
  $('#settings-btn').setAttribute('aria-expanded', 'false');
  $('#shortcuts-btn').setAttribute('aria-expanded', 'false');
  closeGuide();
}

$('#shortcuts-btn').addEventListener('click', () => (shortcutsDialog.hidden ? openShortcuts() : closeShortcuts()));
$('#guide-btn').addEventListener('click', () => (guideDialog && guideDialog.hidden ? openGuide() : closeGuide()));
$('#focus-btn').addEventListener('click', () => toggleFocus());

/* The terminal replaces the browser's right-click menu.
   A context menu one slip away from "Save image as" is noise on a chart, and
   nothing here needs one. Text fields keep theirs so paste, spell-check and
   autofill still work. */
document.addEventListener('contextmenu', (e) => {
  const el = e.target;
  const tag = (el && el.tagName ? el.tagName : '').toLowerCase();
  const editable = tag === 'input' || tag === 'textarea' || (el && el.isContentEditable);
  if (!editable) e.preventDefault();
});

/* Fold buttons, and a double-click on an indicator header. */
document.querySelectorAll('.fold-btn').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanel(btn.dataset.fold);
  });
});
document.querySelectorAll('.pane-head--ind').forEach((head) => {
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    // The pane's key ("regime" for #pane-regime) lives on its fold button,
    // which is the only place it is guaranteed to match the layout's pane ids.
    const key = head.querySelector('.fold-btn')?.dataset.fold;
    if (key) togglePanel(key);
  });
});

const TOOL_KEYS = { t: 'trend', h: 'hline', v: 'vline', r: 'rect', m: 'measure', x: 'cursor' };

document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || e.target.nodeName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;

  // Interface size: Ctrl/Cmd with +, − or 0 (browser zoom is left untouched).
  if (mod && ['+', '=', '-', '_', '0'].includes(e.key)) {
    e.preventDefault();
    if (e.key === '0') applyUiScale(1);
    else stepUiScale(e.key === '+' || e.key === '=' ? 1 : -1);
    return;
  }

  if (e.key === 'Escape') {
    const open = [...document.querySelectorAll('.overlay')].some((ov) => !ov.hidden);
    if (open) {
      closeOverlays();
      return;
    }
    // Abandon the draft / measure / selection, then fall back to the tool.
    if (drawingLayer.cancel()) return;
    setToolPassthrough('cursor');
    return;
  }

  if (typing) return;

  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      if (e.shiftKey) drawingLayer.redo();
      else drawingLayer.undo();
      return;
    }
    if (k === 'y') {
      e.preventDefault();
      drawingLayer.redo();
      return;
    }
    if (k === 'c' && drawingLayer.hasSelection()) {
      e.preventDefault();
      drawingLayer.copy();
      setStatus(t('status.copied'));
      setTimeout(() => setStatus(''), 1200);
      return;
    }
    if (k === 'v' && drawingLayer.paste()) {
      e.preventDefault();
      return;
    }
    return;
  }

  if (e.key === '?') {
    e.preventDefault();
    if (shortcutsDialog.hidden) openShortcuts();
    else closeShortcuts();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    openSymbolDialog();
    return;
  }
  if (e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (settingsDialog.hidden) openSettings();
    else closeSettings();
    return;
  }
  if (e.key.toLowerCase() === 'f') {
    e.preventDefault();
    toggleFocus();
    return;
  }
  if (e.key.toLowerCase() === 'g') {
    e.preventDefault();
    if (guideDialog && guideDialog.hidden) openGuide();
    else closeGuide();
    return;
  }

  // Alt: tools and panel folding. (Chosen to match the charting convention.)
  if (e.altKey) {
    const k = e.key.toLowerCase();
    if (TOOL_KEYS[k]) {
      e.preventDefault();
      drawingLayer.setTool(TOOL_KEYS[k]);
      return;
    }
    const panelNo = Number(k);
    if (panelNo >= 2 && panelNo <= PANE_IDS.length) {
      e.preventDefault();
      togglePanel(PANE_IDS[panelNo - 1]);
      return;
    }
    return;
  }

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (drawingLayer.hasSelection()) {
      e.preventDefault();
      drawingLayer.deleteSelected();
    }
    return;
  }

  if (e.key.toLowerCase() === 'h') {
    e.preventDefault();
    drawingLayer.toggleHidden();
    return;
  }

  const digits = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];
  const idx = Number(e.key) - 1;
  if (idx >= 0 && idx < digits.length) setTimeframe(digits[idx]);
});

/** Escape fallback: dropping a tool without touching a selection. */
function setToolPassthrough(tool) {
  if (drawingLayer.getTool() !== tool) drawingLayer.setTool(tool);
}

/* Live tick rate + latency readout — the on-screen proof the feed is real. */
function updateLiveChip() {
  const el = $('#status-live');
  if (!el || pageHidden()) return;
  const now = Date.now();
  const elapsed = now - tickStats.windowStart;
  if (elapsed >= 1000) {
    tickStats.rate = (tickStats.count * 1000) / elapsed;
    tickStats.count = 0;
    tickStats.windowStart = now;
  }
  if (!tickStats.lastAt) {
    el.textContent = '';
    return;
  }
  const idle = now - tickStats.lastAt;
  if (idle > 15000) {
    el.textContent = 'no ticks';
    el.classList.add('is-stale');
    return;
  }
  el.classList.remove('is-stale');
  const lat = Number.isFinite(tickStats.latency) ? `${tickStats.latency} ms` : '—';
  el.textContent = `${tickStats.rate.toFixed(1)} tick/s · ${lat} lag`;
  el.title =
    `Trades received in the last second, and the gap between the exchange's ` +
    `trade timestamp and this browser. ${state.dataExchange.toUpperCase()} WebSocket.`;
}

/* Clock + countdown */
function tickClock() {
  // A clock nobody can see is four DOM writes a second, forever. The values
  // are derived, so showing the window again prints the right time at once.
  if (pageHidden()) return;
  const now = new Date();
  $('#status-time').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });
  const last = state.candles[state.candles.length - 1];
  const el = $('#countdown');
  if (!last) {
    el.textContent = '—';
    return;
  }
  const span = TF_SECONDS[state.tf] || 3600;
  const next = last.time + span;
  const secs = Math.max(0, Math.floor(next - Date.now() / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  el.textContent = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
countdownTimer = setInterval(tickClock, 1000);
setInterval(updateLiveChip, 1000);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const escapeAttr = escapeHtml;

function cssEscape(s) {
  if (window.CSS && CSS.escape) return CSS.escape(s);
  return String(s).replace(/["\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  loadState();
  // Last known markets quotes paint immediately; the refresh below replaces
  // them symbol by symbol as the credit budget allows.
  loadQuoteCache();
  paintCachedQuotes();
  if (!state.uiScale) state.uiScale = defaultUiScale();
  initSplitters();
  initDrawingTools();
  applyLayout();
  applyLanguage(state.lang);
  renderLanguageMenu(langMenu, langBtn, setLanguage);
  renderProfileMenu();
  updateVisitChip();
  volumeProfile.setVisible(state.settings.enableVolumeProfile !== false);
  syncBlink();
  applyFocus();
  setSkin(state.skin, { persist: false });
  applyUiScale(state.uiScale, { persist: false });
  startDrawLoop();
  $('#venue-select').value = state.exchange;
  candleSeries.applyOptions({ visible: state.candleStyle === 'candles' });
  lineSeries.applyOptions({ visible: state.candleStyle === 'line' });
  updateTitles();
  renderWatchlist();
  renderMtfStrip();
  updateQuoteLine();
  await loadSymbol();
  try {
    universe = await fetchUniverse(state.exchange);
  } catch {
    /* offline — picker falls back to seed list */
  }
  if (getTwelveKey()) refreshQuotes();
  tickClock();
  watchForNewBuild();
}

boot();

/* Expose a small debug surface for the console and for tests. */
window.MyTrading = {
  state,
  charts: { price: priceChart, macd: macdChart, regime: regimeChart, div: divChart },
  series: { candles: candleSeries, volume: volumeSeries, macd: macdSeries, vwap: vwapSeries },
  /* who is using this browser, for the tests and for console poking */
  profiles: {
    list: listProfiles,
    active: activeProfile,
    activeId: activeProfileId,
    create: createProfile,
    rename: renameProfile,
    remove: deleteProfile,
    switch: switchProfile,
    storageKey: () => STORAGE_KEY,
  },
  get model() {
    return model;
  },
  get momModel() {
    return momModel;
  },
  get regimeModel() {
    return regimeModel;
  },
  get divModel() {
    return divModel;
  },
  get stModel() {
    return stModel;
  },
  volumeProfile,
  openGuide,
  closeGuide,
  setLanguage,
  setSkin,
  skins: SKINS,
  languages: LANGS,
  get language() {
    return language();
  },
  /* advance the pulse one half-step, for the boot test */
  blink: () => {
    blinkPhase = !blinkPhase;
    if (model) renderMarkers(model, momModel, divModel);
    return blinkPhase;
  },
  loadSymbol,
  selectSymbol,
  renderAll,
  applyUiScale,
  /* watchlist plumbing, for the boot tests and console poking */
  resolveAlias,
  migrateWatchlist,
  quoteBatch,
  quotes: quoteCache,
  /* layout + drawings, for the boot tests and console poking */
  layout: {
    get state() {
      return state.layout;
    },
    apply: applyLayout,
    reset: resetLayout,
    togglePanel,
    rows: () => rowTemplate(state.layout),
  },
  drawings: drawingLayer,
  /* focus mode, for the boot tests and console poking */
  setFocus,
  toggleFocus,
  isFocus: () => state.focus,
  get drawingStore() {
    return drawingsStore;
  },
  get layers() {
    return { price: priceLayers, macd: macdLayers, regime: regimeLayers, div: divLayers, edge: edgeLayers };
  },
  get edgeLayers() {
    return edgeLayers;
  },
};
