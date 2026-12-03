// Live prices for forex, commodities, indices, bonds, ETFs and futures (models/Instrument.js).
// Source: Yahoo Finance chart API (no key). Quotes are cached for 15 seconds per symbol;
// a market counts as open while Yahoo's current trading session is running, so trades
// can't be opened on stale weekend or after-hours prices.
import axios from 'axios';
import Instrument, { ensureInstrumentCatalog, CATEGORIES } from '../models/Instrument.js';

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'application/json' };
const QUOTE_TTL = 15 * 1000;
const CATALOG_TTL = 60 * 1000;

const quoteCache = new Map();   // sourceSymbol -> { at, data }
const inflight = new Map();
let catalog = { at: 0, bySymbol: new Map(), all: new Map() };

async function yahooChart(sourceSymbol, params) {
  let lastErr;
  for (const host of HOSTS) {
    try {
      const { data } = await axios.get(`${host}/v8/finance/chart/${encodeURIComponent(sourceSymbol)}`, { params, headers: UA, timeout: 8000 });
      const r = data?.chart?.result?.[0];
      if (r?.meta?.regularMarketPrice > 0) return r;
      lastErr = new Error(data?.chart?.error?.description || 'No price');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('No price');
}

/** Enabled instruments by symbol (cached for a minute). */
/** Instruments by symbol, cached for a minute. Switched-off ones are included only on request
 *  (they still need prices so open positions on them can be valued and closed). */
export async function instrumentMap({ includeDisabled = false } = {}) {
  if (Date.now() - catalog.at >= CATALOG_TTL) {
    await ensureInstrumentCatalog();
    const rows = await Instrument.find({}).sort({ category: 1, sortOrder: 1 }).lean();
    const all = new Map(rows.map((r) => [r.symbol, r]));
    catalog = { at: Date.now(), all, bySymbol: new Map(rows.filter((r) => r.enabled).map((r) => [r.symbol, r])) };
  }
  return includeDisabled ? catalog.all : catalog.bySymbol;
}
export const clearInstrumentCache = () => { catalog = { at: 0, bySymbol: new Map(), all: new Map() }; };

const sessionOpen = (meta, now = Date.now() / 1000) => {
  const p = meta?.currentTradingPeriod?.regular;
  if (!p?.start || !p?.end) return true;
  return now >= p.start && now <= p.end && now - (meta.regularMarketTime || 0) < 60 * 60;
};

/** A quote from Yahoo's chart/spark "meta" block. */
function metaToQuote(m) {
  const prev = m.chartPreviousClose || m.previousClose;
  return {
    price: m.regularMarketPrice,
    change: prev ? Math.round(((m.regularMarketPrice - prev) / prev) * 10000) / 100 : null,
    high: m.regularMarketDayHigh ?? null,
    low: m.regularMarketDayLow ?? null,
    marketOpen: sessionOpen(m),
    opensAt: m.currentTradingPeriod?.regular?.start ? m.currentTradingPeriod.regular.start * 1000 : null,
    at: (m.regularMarketTime || Date.now() / 1000) * 1000
  };
}

async function quoteFor(sourceSymbol) {
  const hit = quoteCache.get(sourceSymbol);
  if (hit && Date.now() - hit.at < QUOTE_TTL) return hit.data;
  if (inflight.has(sourceSymbol)) return inflight.get(sourceSymbol);
  const p = (async () => {
    const r = await yahooChart(sourceSymbol, { range: '1d', interval: '5m' });
    const data = metaToQuote(r.meta);
    quoteCache.set(sourceSymbol, { at: Date.now(), data });
    return data;
  })().finally(() => inflight.delete(sourceSymbol));
  inflight.set(sourceSymbol, p);
  return p;
}

// Many markets at once: Yahoo's spark endpoint returns up to 20 symbols per call, so a full
// list (e.g. 56 markets) is 3 requests instead of 56. Anything it misses falls back to quoteFor.
const SPARK_BATCH = 20;
async function prefetchQuotes(sourceSymbols) {
  const stale = [...new Set(sourceSymbols)].filter((sym) => {
    const hit = quoteCache.get(sym);
    return !(hit && Date.now() - hit.at < QUOTE_TTL) && !inflight.has(sym);
  });
  const batches = [];
  for (let i = 0; i < stale.length; i += SPARK_BATCH) batches.push(stale.slice(i, i + SPARK_BATCH));
  await Promise.all(batches.map(async (batch) => {
    for (const host of HOSTS) {
      try {
        const { data } = await axios.get(`${host}/v7/finance/spark`, { params: { symbols: batch.join(','), range: '1d', interval: '5m' }, headers: UA, timeout: 8000 });
        for (const r of data?.spark?.result || []) {
          const m = r?.response?.[0]?.meta;
          if (r?.symbol && m?.regularMarketPrice > 0) quoteCache.set(r.symbol, { at: Date.now(), data: metaToQuote(m) });
        }
        return;
      } catch { /* try the other host, then per-symbol */ }
    }
  }));
}

/** Quotes for the given display symbols that are catalog instruments: { 'XAU/USD': {...} }. */
export async function getInstrumentQuotes(symbols) {
  const map = await instrumentMap({ includeDisabled: true });
  const wanted = symbols.map((s) => map.get(String(s).toUpperCase())).filter(Boolean);
  const out = {};
  if (wanted.length > 1) await prefetchQuotes(wanted.map((ins) => ins.sourceSymbol)).catch(() => {});
  await Promise.all(wanted.map(async (ins) => {
    try {
      const q = await quoteFor(ins.sourceSymbol);
      out[ins.symbol] = {
        symbol: ins.symbol, base: ins.symbol, quote: ins.currency, kind: ins.category, name: ins.name,
        maxLeverage: ins.maxLeverage, enabled: ins.enabled, source: 'yahoo', ...q
      };
    } catch { /* no price right now: left out, like an unknown symbol */ }
  }));
  return out;
}

const RANGES = { '1H': ['1d', '1m', 60], '1D': ['1d', '5m', 0], '1W': ['5d', '30m', 0], '1M': ['1mo', '1d', 0] };
/** Chart points [time, close] for an instrument, plus the day's high / low. */
export async function getInstrumentCandles(symbol, range = '1D') {
  const ins = (await instrumentMap()).get(String(symbol).toUpperCase());
  if (!ins) return null;
  const [r, interval, last] = RANGES[range] || RANGES['1D'];
  const res = await yahooChart(ins.sourceSymbol, { range: r, interval });
  const ts = res.timestamp || [];
  const closes = res.indicators?.quote?.[0]?.close || [];
  let points = ts.map((t, i) => [t * 1000, closes[i]]).filter(([, c]) => c != null);
  if (last) points = points.slice(-last);
  return { symbol: ins.symbol, points, high: res.meta.regularMarketDayHigh ?? null, low: res.meta.regularMarketDayLow ?? null };
}

/** Catalog grouped for the trading screen. */
export async function listInstruments() {
  const map = await instrumentMap();
  const groups = Object.entries(CATEGORIES).map(([key, label]) => ({
    key, label,
    items: [...map.values()].filter((i) => i.category === key).map((i) => ({ symbol: i.symbol, name: i.name, category: i.category, currency: i.currency, maxLeverage: i.maxLeverage }))
  })).filter((g) => g.items.length);
  return groups;
}

/** Checks a Yahoo symbol has a live price (used when an admin adds an instrument). */
export async function probeSource(sourceSymbol) {
  const r = await yahooChart(sourceSymbol, { range: '1d', interval: '5m' });
  return { price: r.meta.regularMarketPrice, currency: r.meta.currency, name: r.meta.longName || r.meta.shortName || '' };
}

/* ------------------------- candles for the copy-trader autopilot ------------------------- */

const CLOSES_TTL = 60 * 1000;
const closesCache = new Map();
const AUTOPILOT_RANGES = { '5m': ['5d', '5m'], '15m': ['5d', '15m'], '1h': ['1mo', '60m'], '4h': ['3mo', '1h'] };

/** Recent closing prices for a catalog instrument (oldest first), like Binance klines for crypto. */
export async function instrumentCloses(symbol, timeframe = '15m') {
  const ins = (await instrumentMap({ includeDisabled: true })).get(String(symbol).toUpperCase());
  if (!ins) throw new Error(`Unknown market ${symbol}`);
  const key = `${ins.sourceSymbol}|${timeframe}`;
  const hit = closesCache.get(key);
  if (hit && Date.now() - hit.at < CLOSES_TTL) return hit.closes;
  const [range, interval] = AUTOPILOT_RANGES[timeframe] || AUTOPILOT_RANGES['15m'];
  const r = await yahooChart(ins.sourceSymbol, { range, interval });
  let list = (r.indicators?.quote?.[0]?.close || []).filter((n) => n > 0);
  if (timeframe === '4h') list = list.filter((_, i) => i % 4 === 3); // hourly -> 4-hourly
  list = list.slice(-120);
  if (list.length < 30) throw new Error(`Not enough market data for ${symbol}`);
  closesCache.set(key, { at: Date.now(), closes: list });
  return list;
}

/** Enabled instrument symbols, grouped by category (for picking autopilot markets). */
export async function instrumentSymbols() {
  const out = {};
  for (const i of (await instrumentMap()).values()) (out[i.category] ||= []).push(i.symbol);
  return out;
}
