// Public live prices for the landing page (no sign-in): a fixed set of catalog markets from each
// trading region, so the page can show Tokyo, Hong Kong, London, Frankfurt and New York live.
// Only these symbols can be asked for, and only while the admin keeps them enabled.
import express from 'express';
import { getInstrumentQuotes, instrumentMap } from '../services/instrumentPrices.js';

const router = express.Router();

export const LANDING_MARKETS = [
  // Asia-Pacific
  'JP225', 'HK50', 'AUD/USD', 'USD/JPY', 'NZD/USD',
  // Europe
  'UK100', 'GER40', 'EU50', 'FRA40', 'EUR/USD', 'GBP/USD', 'EUR/GBP',
  // Americas
  'US500', 'US100', 'US30', 'USD/CAD',
  // Commodities
  'XAU/USD', 'XAG/USD', 'WTI/USD', 'BRENT/USD', 'NATGAS/USD', 'COPPER/USD'
];

/** GET /api/public/markets: live quotes for the landing page's markets. */
router.get('/', async (_req, res) => {
  try {
    const map = await instrumentMap();
    const symbols = LANDING_MARKETS.filter((s) => map.has(s));
    const raw = await getInstrumentQuotes(symbols);
    const quotes = {};
    for (const s of symbols) {
      const q = raw[s];
      if (!q || !(q.price > 0)) continue;
      quotes[s] = { symbol: s, name: q.name, category: q.kind, currency: q.quote, price: q.price, change: q.change, high: q.high, low: q.low, marketOpen: q.marketOpen };
    }
    res.set('Cache-Control', 'public, max-age=15');
    res.json({ success: true, data: { quotes, at: Date.now() } });
  } catch {
    res.status(503).json({ success: false, message: 'Market prices are unavailable right now' });
  }
});

export default router;
