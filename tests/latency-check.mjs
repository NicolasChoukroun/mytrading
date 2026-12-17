/**
 * Measures live feed latency and message rate for each supported venue.
 * Run: node tests/latency-check.mjs [seconds]
 *
 * Prints, per venue: ticks received, ticks/second, and the exchange-timestamp
 * lag (min / median / max) so you can see the data is genuinely live rather
 * than cached or synthesised.
 */
const DURATION = Number(process.argv[2] || 15) * 1000;
const SYMBOL = 'BTC-USDT';

const venues = [
  {
    name: 'OKX',
    url: 'wss://ws.okx.com:8443/ws/v5/public',
    subscribe: (send) =>
      send({ op: 'subscribe', args: [{ channel: 'trades', instId: SYMBOL }, { channel: 'tickers', instId: SYMBOL }] }),
    parse: (msg) => {
      if (!msg.arg || !msg.data) return [];
      if (msg.arg.channel === 'trades') return msg.data.map((d) => ({ ts: Number(d.ts), price: Number(d.px) }));
      if (msg.arg.channel === 'tickers') return msg.data.map((d) => ({ ts: Number(d.ts), price: Number(d.last) }));
      return [];
    },
  },
  {
    name: 'Binance',
    url: 'wss://stream.binance.com:9443/stream?streams=btcusdt@trade/btcusdt@bookTicker',
    subscribe: () => {},
    parse: (msg) => {
      const d = msg.data || {};
      if (msg.stream && msg.stream.includes('@trade') && d.p) return [{ ts: Number(d.T), price: Number(d.p) }];
      if (msg.stream && msg.stream.includes('bookTicker') && d.b) return [{ ts: Number(d.E) || Date.now(), price: Number(d.b) }];
      return [];
    },
  },
  {
    name: 'Bybit',
    url: 'wss://stream.bybit.com/v5/public/spot',
    subscribe: (send) => send({ op: 'subscribe', args: [`publicTrade.BTCUSDT`, `tickers.BTCUSDT`] }),
    parse: (msg) => {
      if (msg.topic && msg.topic.startsWith('publicTrade') && msg.data)
        return msg.data.map((d) => ({ ts: Number(d.T), price: Number(d.p) }));
      if (msg.topic && msg.topic.startsWith('tickers') && msg.data)
        return [{ ts: Number(msg.ts), price: Number(msg.data.lastPrice) }];
      return [];
    },
  },
];

const median = (a) => (a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);

async function probe(venue) {
  return new Promise((resolve) => {
    const samples = [];
    let messages = 0;
    let firstSeen = null;
    const ws = new WebSocket(venue.url);
    let timer;

    const finish = () => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      const lags = samples.map((s) => s.lag).filter(Number.isFinite);
      const prices = new Set(samples.map((s) => s.price));
      resolve({
        name: venue.name,
        messages,
        ticks: samples.length,
        rate: samples.length / (DURATION / 1000),
        min: Math.min(...lags),
        med: median(lags),
        max: Math.max(...lags),
        prices: prices.size,
        firstSeen,
        lastPrice: samples.length ? samples[samples.length - 1].price : NaN,
      });
    };

    ws.onopen = () => {
      venue.subscribe((p) => ws.send(JSON.stringify(p)));
      // OKX needs a heartbeat
      setInterval(() => {
        try {
          ws.send(venue.name === 'OKX' ? 'ping' : JSON.stringify({ op: 'ping' }));
        } catch {
          /* closed */
        }
      }, 15000);
      timer = setTimeout(finish, DURATION);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      messages++;
      const now = Date.now();
      for (const tick of venue.parse(msg)) {
        if (!Number.isFinite(tick.price) || !Number.isFinite(tick.ts)) continue;
        if (!firstSeen) firstSeen = new Date(tick.ts).toISOString();
        samples.push({ lag: now - tick.ts, price: tick.price });
      }
    };
    ws.onerror = () => finish();
    setTimeout(finish, DURATION + 8000);
  });
}

console.log(`Probing live feeds for ${DURATION / 1000}s…\n`);
const results = await Promise.all(venues.map(probe));
let ok = true;
for (const r of results) {
  const live = r.ticks > 0 && Number.isFinite(r.med);
  if (!live) ok = false;
  console.log(
    `${r.name.padEnd(8)} ${live ? 'LIVE' : 'NO DATA'}  msgs=${String(r.messages).padStart(5)}  ` +
      `ticks=${String(r.ticks).padStart(5)} (${r.rate.toFixed(1)}/s)  ` +
      `lag ms min=${r.min?.toFixed(0) ?? '-'} med=${r.med?.toFixed(0) ?? '-'} max=${r.max?.toFixed(0) ?? '-'}  ` +
      `distinct prices=${r.prices}  last=${r.lastPrice}`,
  );
}
console.log(`\nfirst exchange timestamp seen: ${results.find((r) => r.firstSeen)?.firstSeen}`);
process.exit(ok ? 0 : 1);
