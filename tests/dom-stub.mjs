/**
 * Minimal DOM + Lightweight Charts stub shared by the boot tests.
 * Installs globals as a side effect and returns handles for assertions.
 *
 * The stub keeps event listeners and style custom properties on every element,
 * so a test can dispatch a pointerdown on the chart host and inspect what the
 * drawing layer did with it — the same path a real browser takes.
 */

const classList = () => {
  const set = new Set();
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : force;
      if (on) set.add(c);
      else set.delete(c);
      return on;
    },
    contains: (c) => set.has(c),
  };
};

/** A 2D context that swallows every call and reports text widths. */
function fakeContext() {
  return {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    fillRect() {},
    strokeRect() {},
    rect() {},
    clip() {},
    setLineDash() {},
    fillText() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    font: '',
    shadowBlur: 0,
    shadowColor: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
}

export function installStubs() {
  const registry = new Map();
  const makeElement = (sel) => {
    const listeners = new Map();
    const styleVars = new Map();
    const el = {
      _sel: sel,
      classList: classList(),
      dataset: {},
      style: {
        setProperty: (k, v) => styleVars.set(k, String(v)),
        getPropertyValue: (k) => styleVars.get(k) || '',
        removeProperty: (k) => styleVars.delete(k),
      },
      hidden: false,
      disabled: false,
      textContent: '',
      innerHTML: '',
      value: '',
      title: '',
      offsetWidth: 120,
      clientWidth: 900,
      clientHeight: 400,
      parentElement: null,
      setAttribute(name, value) {
        this.attrs = this.attrs || {};
        this.attrs[name] = String(value);
      },
      getAttribute(name) {
        return this.attrs ? this.attrs[name] ?? null : null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      /** Test helper: fire a synthetic event at this element. */
      dispatch(type, event = {}) {
        const base = {
          target: el,
          currentTarget: el,
          type,
          preventDefault() {},
          stopPropagation() {},
          ...event,
        };
        for (const fn of [...(listeners.get(type) || [])]) fn(base);
        return base;
      },
      hasListener: (type) => (listeners.get(type) || []).length > 0,
      focus() {},
      scrollIntoView() {},
      setPointerCapture() {},
      releasePointerCapture() {},
      hasPointerCapture: () => false,
      appendChild() {},
      remove() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 400, width: 900, height: 400 }),
      getContext: () => fakeContext(),
      width: 0,
      height: 0,
      querySelector: (child) => makeElement(`${sel} ${child}`),
      querySelectorAll: () => [],
      closest: () => null,
    };
    el.parentElement = { classList: classList(), parentElement: { classList: classList() } };
    return el;
  };
  const q = (sel) => {
    if (!registry.has(sel)) registry.set(sel, makeElement(sel));
    return registry.get(sel);
  };

  const rootVars = new Map();
  const docListeners = new Map();
  /* A real cookie jar, so store.js behaves as it does in a browser: the active
     profile id is read back from `document.cookie`. */
  const cookieJar = new Map();
  globalThis.document = {
    get cookie() {
      return [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(text) {
      const [pair, ...attrs] = String(text).split(';');
      const eq = pair.indexOf('=');
      if (eq < 0) return;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /max-age=0|expires=thu, 01 jan 1970/i.test(a.trim()));
      if (expired || value === '') cookieJar.delete(name);
      else cookieJar.set(name, value);
    },
    querySelector: q,
    querySelectorAll: () => [],
    getElementById: (id) => q('#' + id),
    createElement: (tag) => makeElement(`<${tag}>`),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
    /** Test helper: fire a document-level key event. */
    dispatch(type, event = {}) {
      const base = { target: { tagName: 'BODY' }, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(docListeners.get(type) || [])]) fn(base);
      return base;
    },
    hidden: false,
    title: '',
    body: q('body'),
    documentElement: {
      style: {
        setProperty: (k, v) => rootVars.set(k, v),
        getPropertyValue: (k) => rootVars.get(k) || '',
        removeProperty: (k) => rootVars.delete(k),
      },
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      getAttribute(name) {
        return this.attrs[name] ?? null;
      },
      removeAttribute(name) {
        delete this.attrs[name];
      },
    },
  };
  const windowListeners = new Map();
  globalThis.window = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener() {},
    /** Test helper: fire a window-level event (pointerup lives here). */
    dispatch(type, event = {}) {
      const base = { target: globalThis.document.body, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(windowListeners.get(type) || [])]) fn(base);
      return base;
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CSS: { escape: (s) => s },
    getComputedStyle: () => ({ getPropertyValue: (k) => rootVars.get(k) || '' }),
  };
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
  globalThis.CSS = globalThis.window.CSS;
  globalThis.location = { hash: '' };
  globalThis.history = { replaceState() {} };
  globalThis.localStorage = (() => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear(),
      // store.js enumerates keys to delete a whole profile.
      get length() {
        return m.size;
      },
      key: (i) => [...m.keys()][i] ?? null,
    };
  })();
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  const sockets = [];
  globalThis.WebSocket = class {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    send(payload) {
      this.sent.push(payload);
    }
    close() {
      this.readyState = 3;
    }
    /* test helpers */
    open() {
      this.readyState = 1;
      if (this.onopen) this.onopen({});
    }
    emit(message) {
      if (this.onmessage) this.onmessage({ data: typeof message === 'string' ? message : JSON.stringify(message) });
    }
  };

  /* A chart stub with a *consistent* coordinate system, so the drawing layer
     can convert a pixel to a bar time and a price and back again. */
  const seriesList = [];
  const charts = [];
  const priceToY = (p) => 300 - p * 0.5;
  const yToPrice = (y) => (300 - y) / 0.5;
  const timeToX = (l) => 50 + l * 10;
  const xToTime = (x) => (x - 50) / 10;

  const makeSeries = (kind, options) => {
    const s = {
      kind,
      options: options || {},
      data: [],
      markers: null,
      setData(d) {
        this.data = d;
      },
      update(d) {
        const i = this.data.findIndex((x) => x.time === d.time);
        if (i >= 0) this.data[i] = d;
        else this.data.push(d);
      },
      applyOptions(o) {
        if (o && typeof o === 'object') this.options = { ...this.options, ...o };
      },
      createPriceLine: () => ({}),
      setMarkers(m) {
        this.markers = m;
      },
      priceToCoordinate: (price) => priceToY(price),
      coordinateToPrice: (y) => yToPrice(y),
      priceScale: () => ({ applyOptions() {}, setVisibleRange() {}, width: () => 64 }),
    };
    seriesList.push(s);
    return s;
  };

  globalThis.window.LightweightCharts = {
    CrosshairMode: { Normal: 0, Hidden: 2 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 },
    createChart() {
      const chartIndex = charts.length;
      const chart = {
        series: [],
        addCandlestickSeries: (o) => add('candle', o),
        addLineSeries: (o) => add('line', o),
        addAreaSeries: (o) => add('area', o),
        addHistogramSeries: (o) => add('histogram', o),
        removeSeries(s) {
          this.series = this.series.filter((x) => x !== s);
        },
        timeScale: () => ({
          subscribeVisibleLogicalRangeChange() {},
          setVisibleLogicalRange() {},
          fitContent() {},
          scrollToVisibleTimeRange() {},
          scrollToRealTime() {},
          logicalToCoordinate: (l) => timeToX(l),
          coordinateToLogical: (x) => xToTime(x),
          getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
          height: () => 22,
          width: () => 836,
        }),
        priceScale: () => ({ applyOptions() {}, setVisibleRange() {}, width: () => 64 }),
        subscribeCrosshairMove() {},
        setCrosshairPosition() {},
        clearCrosshairPosition() {},
        applyOptions(o) {
        if (o && typeof o === 'object') this.options = { ...this.options, ...o };
      },
      };
      function add(kind, o) {
        const s = makeSeries(kind, o);
        s._chart = chartIndex;
        chart.series.push(s);
        return s;
      }
      charts.push(chart);
      return chart;
    },
  };

  return { q, seriesList, charts, sockets, rootVars };
}

/** Poll until the app has loaded candles, or time out. */
export async function waitForApp({ ms = 45000 } = {}) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const nv = globalThis.window.MyTrading;
    if (nv && nv.model && nv.state.candles.length > 100) return nv;
    await new Promise((r) => setTimeout(r, 250));
  }
  return globalThis.window.MyTrading;
}
