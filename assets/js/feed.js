/**
 * Market data layer.
 *
 * Three spot exchanges with public, CORS-enabled REST + WebSocket APIs.
 * OKX is the default because its `bar` codes and candle shape map cleanly
 * onto the timeframes this terminal uses; Binance and Bybit act as fallbacks
 * for regions where a venue is blocked.
 *
 * Everything is plain browser JS — no build step and no API key for crypto.
 */

import { isFirstProfile, profileKey } from './store.js';

const REST = {
  okx: 'https://www.okx.com',
  binance: 'https://api.binance.com',
  bybit: 'https://api.bybit.com',
};

const WS = {
  okx: 'wss://ws.okx.com:8443/ws/v5/public',
  binance: 'wss://stream.binance.com:9443/stream',
  bybit: 'wss://stream.bybit.com/v5/public/spot',
};

const OKX_BAR = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D', '1w': '1W' };
const BINANCE_IV = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d', '1w': '1w' };
const BYBIT_IV = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D', '1w': 'W' };

export const EXCHANGES = [
  { id: 'okx', label: 'OKX' },
  { id: 'binance', label: 'Binance' },
  { id: 'bybit', label: 'Bybit' },
];

/** "BTC/USDT" -> venue specific instrument ids. */
export function instrumentIds(symbol, exchange) {
  const [base, quote = 'USDT'] = symbol.split('/');
  if (exchange === 'okx') return `${base}-${quote}`;
  return `${base}${quote}`;
}

async function getJSON(url, { timeout = 12000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalize(candles) {
  // Deduplicate by time and sort ascending, dropping malformed rows.
  const byTime = new Map();
  for (const c of candles) {
    if (!c || !Number.isFinite(c.time)) continue;
    byTime.set(c.time, c);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

const toCandle = (t, o, h, l, c, v) => ({
  time: Math.floor(Number(t) / 1000),
  open: Number(o),
  high: Number(h),
  low: Number(l),
  close: Number(c),
  volume: Number(v) || 0,
});

/* ------------------------------------------------------------------ */
/* REST candles                                                        */
/* ------------------------------------------------------------------ */

/* How many round trips a single load may make. Exchange history is finite
   (and asking for more than a venue holds simply stops early), but this keeps
   a bad `limit` from turning into a request storm. */
const MAX_PAGES = 40;

async function fetchOKX(symbol, tf, limit) {
  const instId = instrumentIds(symbol, 'okx');
  const bar = OKX_BAR[tf];
  const pageSize = 300;
  let rows = [];
  let url = `${REST.okx}/api/v5/market/candles?instId=${instId}&bar=${bar}&limit=${pageSize}`;
  let res = await getJSON(url);
  if (res.code !== '0') throw new Error(res.msg || 'OKX error');
  rows = rows.concat(res.data);
  // Paginate back in time until we have enough bars.
  for (let page = 0; page < MAX_PAGES && rows.length < limit; page++) {
    const oldest = rows.reduce((min, r) => Math.min(min, Number(r[0])), Infinity);
    const next = `${REST.okx}/api/v5/market/history-candles?instId=${instId}&bar=${bar}&after=${oldest}&limit=${pageSize}`;
    const pageRes = await getJSON(next);
    if (pageRes.code !== '0' || !pageRes.data || pageRes.data.length === 0) break;
    rows = rows.concat(pageRes.data);
  }
  return normalize(rows.map((r) => toCandle(r[0], r[1], r[2], r[3], r[4], r[5])));
}

/**
 * Binance caps one reply at 1000 klines, so history is walked backwards with
 * `endTime`: each page ends just before the oldest bar already loaded.
 */
async function fetchBinance(symbol, tf, limit) {
  const sym = instrumentIds(symbol, 'binance');
  const want = Math.max(1, Math.floor(limit));
  let rows = [];
  let endTime = null;
  for (let page = 0; page < MAX_PAGES && rows.length < want; page++) {
    const size = Math.min(1000, want - rows.length);
    const cursor = endTime ? `&endTime=${endTime}` : '';
    const url = `${REST.binance}/api/v3/klines?symbol=${sym}&interval=${BINANCE_IV[tf]}&limit=${size}${cursor}`;
    const batch = await getJSON(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows = batch.concat(rows);
    if (batch.length < size) break; // the venue has no older history
    endTime = Number(batch[0][0]) - 1;
  }
  return normalize(rows.map((r) => toCandle(r[0], r[1], r[2], r[3], r[4], r[5])));
}

/**
 * Bybit also caps a reply at 1000 bars and walks back with `end` (exclusive,
 * in ms). Its list arrives newest-first, so pages are prepended.
 */
async function fetchBybit(symbol, tf, limit) {
  const sym = instrumentIds(symbol, 'bybit');
  const want = Math.max(1, Math.floor(limit));
  let rows = [];
  let end = null;
  for (let page = 0; page < MAX_PAGES && rows.length < want; page++) {
    const size = Math.min(1000, want - rows.length);
    const cursor = end ? `&end=${end}` : '';
    const url = `${REST.bybit}/v5/market/kline?category=spot&symbol=${sym}&interval=${BYBIT_IV[tf]}&limit=${size}${cursor}`;
    const res = await getJSON(url);
    if (res.retCode !== 0) throw new Error(res.retMsg || 'Bybit error');
    const list = (res.result && res.result.list) || [];
    if (!list.length) break;
    rows = list.concat(rows);
    if (list.length < size) break;
    const oldest = list.reduce((min, r) => Math.min(min, Number(r[0])), Infinity);
    end = oldest - 1;
  }
  return normalize(rows.map((r) => toCandle(r[0], r[1], r[2], r[3], r[4], r[5])));
}

const FETCHERS = { okx: fetchOKX, binance: fetchBinance, bybit: fetchBybit };

/**
 * Fetch candles, walking through the fallback chain starting at `exchange`.
 * Resolves with { candles, exchangeUsed }.
 */
export async function fetchCandles(symbol, tf, { exchange = 'okx', limit = 500, fallback = true } = {}) {
  const order = [exchange, ...EXCHANGES.map((e) => e.id).filter((e) => e !== exchange)];
  const tried = [];
  for (const id of fallback ? order : [exchange]) {
    try {
      const candles = await FETCHERS[id](symbol, tf, limit);
      if (candles.length === 0) throw new Error('No candles returned');
      if (candles.length < 30) throw new Error('Not enough history');
      return { candles, exchangeUsed: id };
    } catch (err) {
      tried.push(`${id}: ${err.message}`);
    }
  }
  throw new Error(`All data sources failed — ${tried.join(' · ')}`);
}

/* ------------------------------------------------------------------ */
/* Symbol universe (for the picker)                                    */
/* ------------------------------------------------------------------ */

const UNIVERSE_KEY = 'nv.universe.v1';

export async function fetchUniverse(exchange = 'okx') {
  try {
    const cached = JSON.parse(localStorage.getItem(UNIVERSE_KEY) || 'null');
    if (cached && Date.now() - cached.at < 24 * 3600 * 1000 && cached.exchange === exchange) {
      return cached.list;
    }
  } catch {
    /* ignore corrupt cache */
  }
  let list = [];
  try {
    if (exchange === 'okx') {
      const res = await getJSON(`${REST.okx}/api/v5/public/instruments?instType=SPOT`);
      if (res.code === '0') {
        list = res.data
          .filter((i) => i.quoteCcy === 'USDT' && i.state === 'live')
          .map((i) => `${i.baseCcy}/${i.quoteCcy}`);
      }
    } else if (exchange === 'binance') {
      const res = await getJSON(`${REST.binance}/api/v3/exchangeInfo?permissions=SPOT`);
      list = res.symbols
        .filter((s) => s.quoteAsset === 'USDT' && s.status === 'TRADING' && s.isSpotTradingAllowed !== false)
        .map((s) => `${s.baseAsset}/${s.quoteAsset}`);
    } else {
      const res = await getJSON(`${REST.bybit}/v5/market/instruments-info?category=spot&limit=1000`);
      list = res.result.list
        .filter((s) => s.quoteCoin === 'USDT' && s.status === 'Trading')
        .map((s) => `${s.baseCoin}/${s.quoteCoin}`);
    }
  } catch {
    /* offline: fall through to seed list */
  }
  list = [...new Set(list)].sort();
  if (list.length === 0) {
    list = ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT', 'DOGE/USDT'];
  }
  try {
    localStorage.setItem(UNIVERSE_KEY, JSON.stringify({ at: Date.now(), exchange, list }));
  } catch {
    /* private mode */
  }
  return list;
}

/* ------------------------------------------------------------------ */
/* Live feed                                                           */
/* ------------------------------------------------------------------ */

/**
 * One WebSocket carrying both the active candle stream and tickers for the
 * whole watchlist. Reconnects with exponential backoff, and after three
 * consecutive failures falls back to REST polling so the terminal never
 * goes stale silently.
 */
export class LiveFeed {
  constructor({ exchange = 'binance', symbol, tf, tickers = [], onCandle, onTicker, onTrade, onStatus }) {
    this.exchange = exchange;
    this.symbol = symbol;
    this.tf = tf;
    this.tickers = tickers;
    this.onCandle = onCandle || (() => {});
    this.onTicker = onTicker || (() => {});
    this.onTrade = onTrade || (() => {});
    this.onStatus = onStatus || (() => {});
    this.ws = null;
    this.closed = false;
    this.attempt = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.pollTimer = null;
  }

  start() {
    this.closed = false;
    this.connect();
    this.startPollingFallback();
  }

  stop() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.pollTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* already closed */
      }
      this.ws = null;
    }
    this.onStatus({ state: 'idle' });
  }

  restart({ symbol, tf, tickers, exchange }) {
    this.stop();
    if (symbol) this.symbol = symbol;
    if (tf) this.tf = tf;
    if (tickers) this.tickers = tickers;
    if (exchange) this.exchange = exchange;
    this.attempt = 0;
    this.start();
  }

  connect() {
    if (this.closed) return;
    let url;
    let onOpen = () => {};
    // Every venue subscribes to three things for the active symbol — trades
    // (tick level, for the forming candle), service candles (authoritative
    // close/repair) and tickers — plus 24h tickers for the watchlist.
    if (this.exchange === 'binance') {
      const sym = instrumentIds(this.symbol, 'binance').toLowerCase();
      const streams = [`${sym}@aggTrade`, `${sym}@kline_${BINANCE_IV[this.tf]}`];
      for (const t of this.tickers) streams.push(`${instrumentIds(t, 'binance').toLowerCase()}@miniTicker`);
      url = `${WS.binance}?streams=${streams.join('/')}`;
    } else if (this.exchange === 'bybit') {
      url = WS.bybit;
      const sym = instrumentIds(this.symbol, 'bybit');
      const args = [`publicTrade.${sym}`, `kline.${BYBIT_IV[this.tf]}.${sym}`];
      for (const t of this.tickers) args.push(`tickers.${instrumentIds(t, 'bybit')}`);
      onOpen = () => this.send({ op: 'subscribe', args });
    } else {
      url = WS.okx;
      const inst = instrumentIds(this.symbol, 'okx');
      const args = [
        { channel: 'trades', instId: inst },
        { channel: `candle${OKX_BAR[this.tf]}`, instId: inst },
        ...this.tickers.map((t) => ({ channel: 'tickers', instId: instrumentIds(t, 'okx') })),
      ];
      onOpen = () => {
        this.send({ op: 'subscribe', args });
        this.pingTimer = setInterval(() => this.send('ping'), 20000);
      };
    }

    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      this.onStatus({ state: 'live' });
      onOpen();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.handleMessage(msg);
    };
    ws.onerror = () => {
      /* onclose handles retry */
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      this.ws = null;
      if (!this.closed) this.scheduleReconnect();
    };
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    }
  }

  scheduleReconnect() {
    if (this.closed) return;
    this.attempt++;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.attempt, 5));
    this.onStatus({ state: this.attempt >= 3 ? 'degraded' : 'reconnecting', attempt: this.attempt });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  handleMessage(msg) {
    if (this.exchange === 'okx') {
      if (msg.event) return;
      const arg = msg.arg || {};
      const data = msg.data || [];
      if (arg.channel && arg.channel.startsWith('candle')) {
        for (const row of data) {
          const c = toCandle(row[0], row[1], row[2], row[3], row[4], row[5]);
          this.onCandle(c, row[8] === '1');
        }
      } else if (arg.channel === 'trades') {
        for (const t of data) {
          const ts = Number(t.ts);
          this.onTrade({
            symbol: this.symbol,
            price: Number(t.px),
            size: Number(t.sz),
            side: t.side,
            ts,
            latency: Date.now() - ts,
          });
        }
      } else if (arg.channel === 'tickers') {
        for (const t of data) {
          const open24h = Number(t.open24h);
          this.onTicker({
            symbol: t.instId.replace('-', '/'),
            last: Number(t.last),
            open24h,
            change: open24h ? Number(t.last) / open24h - 1 : 0,
            high24h: Number(t.high24h),
            low24h: Number(t.low24h),
            volume24h: Number(t.volCcy24h) || Number(t.vol24h),
          });
        }
      }
    } else if (this.exchange === 'binance') {
      const d = msg.data || {};
      if (msg.stream && msg.stream.includes('@kline')) {
        const k = d.k || {};
        this.onCandle(
          { time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v },
          !!k.x,
        );
      } else if (msg.stream && msg.stream.includes('@aggTrade')) {
        const ts = Number(d.T) || Number(d.E);
        this.onTrade({
          symbol: this.symbol,
          price: Number(d.p),
          size: Number(d.q),
          side: d.m ? 'sell' : 'buy',
          ts,
          latency: Date.now() - ts,
        });
      } else if (msg.stream && msg.stream.includes('@miniTicker')) {
        this.onTicker({
          symbol: d.s.replace('USDT', '/USDT'),
          last: Number(d.c),
          open24h: Number(d.o),
          change: Number(d.o) ? Number(d.c) / Number(d.o) - 1 : 0,
          high24h: Number(d.h),
          low24h: Number(d.l),
          volume24h: Number(d.v),
        });
      }
    } else if (this.exchange === 'bybit') {
      const topic = msg.topic || '';
      if (topic.startsWith('kline')) {
        for (const k of msg.data || []) {
          this.onCandle(
            { time: Math.floor(Number(k.start) / 1000), open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume },
            !!k.confirm,
          );
        }
      } else if (topic.startsWith('publicTrade')) {
        for (const t of msg.data || []) {
          const ts = Number(t.T);
          this.onTrade({
            symbol: this.symbol,
            price: Number(t.p),
            size: Number(t.v),
            side: String(t.S || '').toLowerCase(),
            ts,
            latency: Date.now() - ts,
          });
        }
      } else if (topic.startsWith('tickers') && msg.data) {
        const d = msg.data;
        this.onTicker({
          symbol: topic.split('.').pop().replace('USDT', '/USDT'),
          last: Number(d.lastPrice),
          open24h: Number(d.prevPrice24h),
          change: Number(d.prevPrice24h) ? Number(d.lastPrice) / Number(d.prevPrice24h) - 1 : 0,
          high24h: Number(d.highPrice24h),
          low24h: Number(d.lowPrice24h),
          volume24h: Number(d.volume24h),
        });
      }
    }
  }

  /** Safety net: if the socket is down, poll the last two candles every 5s. */
  startPollingFallback() {
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(async () => {
      const down = !this.ws || this.ws.readyState !== WebSocket.OPEN;
      // A hidden window has nobody to show polled candles to; the socket's own
      // reconnect loop keeps running, and the next visible poll repairs any gap.
      const hidden = typeof document !== 'undefined' && document.hidden === true;
      if (!down || this.closed || hidden) return;
      try {
        const { candles } = await fetchCandles(this.symbol, this.tf, {
          exchange: this.exchange,
          limit: 5,
          fallback: false,
        });
        const latest = candles[candles.length - 1];
        if (latest) this.onCandle(latest, true);
      } catch {
        /* keep waiting for the socket */
      }
    }, 5000);
  }
}

/* ------------------------------------------------------------------ */
/* Non-crypto quotes (Twelve Data, optional key)                       */
/* ------------------------------------------------------------------ */

/* The key belongs to the visitor, not the browser: two people sharing a
   machine can use different Twelve Data keys. */
const TD_KEY_STORAGE = () => profileKey('twelvedata.key');
const TD_KEY_LEGACY = 'nv.twelvedata.key';

/**
 * Built-in Twelve Data key so the terminal quotes stocks, commodities and FX
 * on first open. A key entered in Settings overrides it.
 *
 * This key is visible to anyone who opens the page — that is unavoidable for a
 * keyless-backend static site. It is on the free plan (800 requests/day), so
 * rotate it at twelvedata.com if it ever gets exhausted.
 */
const TD_DEFAULT_KEY = '705810bb7bea4cff97d05d634b35ab06';

export function getTwelveKey() {
  try {
    const legacy = isFirstProfile() ? localStorage.getItem(TD_KEY_LEGACY) : null;
    return localStorage.getItem(TD_KEY_STORAGE()) || legacy || TD_DEFAULT_KEY;
  } catch {
    return TD_DEFAULT_KEY;
  }
}

export function setTwelveKey(apiKey) {
  try {
    localStorage.setItem(TD_KEY_STORAGE(), String(apiKey).trim());
  } catch {
    /* private mode */
  }
}

const TD_INTERVAL = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1day',
  '1w': '1week',
};

/** Parse Twelve Data's UTC datetime strings without local-timezone drift. */
function parseTDTime(dt) {
  if (!dt) return NaN;
  const iso = dt.includes(' ') ? dt.replace(' ', 'T') + 'Z' : dt + 'T00:00:00Z';
  return Math.floor(Date.parse(iso) / 1000);
}

/**
 * OHLC candles for stocks / commodities / FX from Twelve Data's free tier.
 * Requires a user-supplied API key.
 */
export async function fetchTwelveCandles(symbol, tf, limit = 400) {
  const key = getTwelveKey();
  if (!key) throw new Error('NO_KEY');
  const url =
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${TD_INTERVAL[tf]}&outputsize=${Math.min(limit, 5000)}&apikey=${encodeURIComponent(key)}`;
  const res = await getJSON(url, { timeout: 20000 });
  if (res.status === 'error' || !Array.isArray(res.values)) {
    throw new Error(res.message || 'Twelve Data error');
  }
  const candles = res.values
    .map((v) => ({
      time: parseTDTime(v.datetime),
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
      volume: Number(v.volume) || 0,
    }))
    .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
  if (candles.length < 30) throw new Error('Not enough history');
  return candles.sort((a, b) => a.time - b.time);
}

/**
 * Batch quotes for stocks / commodities / FX.
 *
 * The free tier charges one credit per symbol and allows eight a minute, so a
 * caller that asks for more than eight gets a 429 for the whole request. That
 * error is thrown rather than swallowed: the caller needs it to know the
 * window is spent and to rotate the list instead of retrying into the wall.
 * Per-symbol errors inside a batch (an unknown ticker, say) are still skipped.
 */
export async function fetchTwelveQuotes(symbols) {
  const key = getTwelveKey();
  if (!key || symbols.length === 0) return {};
  const url =
    `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(symbols.join(','))}` +
    `&apikey=${encodeURIComponent(key)}`;
  const res = await getJSON(url, { timeout: 15000 });
  const topLevelError =
    res && res.status === 'error' && !Object.values(res).some((v) => v && typeof v === 'object' && 'close' in v);
  if (topLevelError) {
    const err = new Error(res.message || 'Twelve Data error');
    err.code = Number(res.code) || 0;
    throw err;
  }
  const out = {};
  const rows = symbols.length === 1 ? { [symbols[0]]: res } : res;
  for (const [sym, q] of Object.entries(rows || {})) {
    if (!q || q.status === 'error' || q.code) continue;
    const last = Number(q.close);
    const prev = Number(q.previous_close);
    if (!Number.isFinite(last)) continue;
    out[sym] = {
      last,
      change: Number.isFinite(prev) && prev ? last / prev - 1 : NaN,
      changeAbs: Number.isFinite(prev) ? last - prev : NaN,
      name: q.name,
    };
  }
  return out;
}
