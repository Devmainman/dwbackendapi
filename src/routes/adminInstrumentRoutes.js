// Admin → Markets: the forex, commodities, indices, bonds, ETFs and futures users can trade.
// Mounted at /api/admin/instruments.
import express from 'express';
import { authenticate, isAdmin } from '../middleware/auth.js';
import { handler } from '../services/productService.js';
import { HttpError } from '../utils/wallet.js';
import Instrument, { CATEGORIES, ensureInstrumentCatalog } from '../models/Instrument.js';
import { instrumentMap, clearInstrumentCache, getInstrumentQuotes, probeSource } from '../services/instrumentPrices.js';

const router = express.Router();
router.use(authenticate, isAdmin);

const clean = (body = {}, partial = false) => {
  const out = {};
  if (body.symbol !== undefined || !partial) {
    const s = String(body.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9/._-]{1,19}$/.test(s)) throw new HttpError(400, 'Symbol must be 2-20 letters, numbers or / . _ -');
    out.symbol = s;
  }
  if (body.name !== undefined || !partial) {
    const n = String(body.name || '').trim();
    if (!n) throw new HttpError(400, 'Name is required');
    out.name = n.slice(0, 80);
  }
  if (body.category !== undefined || !partial) {
    if (!CATEGORIES[body.category]) throw new HttpError(400, `Category must be one of: ${Object.keys(CATEGORIES).join(', ')}`);
    out.category = body.category;
  }
  if (body.sourceSymbol !== undefined || !partial) {
    const s = String(body.sourceSymbol || '').trim();
    if (!s || s.length > 30) throw new HttpError(400, 'Price source symbol is required (e.g. GC=F, ^GSPC, EURUSD=X)');
    out.sourceSymbol = s;
  }
  if (body.maxLeverage !== undefined) {
    const n = Math.floor(Number(body.maxLeverage));
    if (!(n >= 1 && n <= 100)) throw new HttpError(400, 'Max leverage must be between 1 and 100');
    out.maxLeverage = n;
  }
  if (body.enabled !== undefined) out.enabled = body.enabled === true || body.enabled === 'true';
  if (body.sortOrder !== undefined && Number.isFinite(Number(body.sortOrder))) out.sortOrder = Number(body.sortOrder);
  return out;
};

/** GET / — every instrument with its live price (where one is available). */
router.get('/', handler(async (req, res) => {
  await ensureInstrumentCatalog();
  const rows = [...(await instrumentMap({ includeDisabled: true })).values()];
  const quotes = await getInstrumentQuotes(rows.filter((r) => r.enabled).map((r) => r.symbol)).catch(() => ({}));
  res.json({
    success: true,
    data: {
      categories: CATEGORIES,
      instruments: rows.map((r) => ({ ...r, quote: quotes[r.symbol] ? { price: quotes[r.symbol].price, change: quotes[r.symbol].change, marketOpen: quotes[r.symbol].marketOpen } : null }))
    }
  });
}));

/** POST /check — looks up a price source symbol so the admin can confirm it before saving. */
router.post('/check', handler(async (req, res) => {
  const s = String(req.body?.sourceSymbol || '').trim();
  if (!s) throw new HttpError(400, 'Enter a price source symbol');
  const r = await probeSource(s).catch(() => null);
  if (!r) throw new HttpError(400, `No live price found for "${s}"`);
  res.json({ success: true, data: r });
}));

/** POST / — add an instrument. Its price source must return a live price. */
router.post('/', handler(async (req, res) => {
  const data = clean(req.body);
  if (await Instrument.exists({ symbol: data.symbol })) throw new HttpError(400, `${data.symbol} already exists`);
  const probe = await probeSource(data.sourceSymbol).catch(() => null);
  if (!probe) throw new HttpError(400, `No live price found for "${data.sourceSymbol}". Check the symbol on finance.yahoo.com.`);
  const last = await Instrument.findOne({ category: data.category }).sort({ sortOrder: -1 }).select('sortOrder').lean();
  const row = await Instrument.create({ maxLeverage: 20, ...data, currency: (probe.currency || 'USD').toUpperCase(), sortOrder: (last?.sortOrder ?? 0) + 1 });
  clearInstrumentCache();
  res.status(201).json({ success: true, data: row, message: `${row.symbol} added` });
}));

/** PATCH /:id — edit, switch on/off. */
router.patch('/:id', handler(async (req, res) => {
  const data = clean(req.body, true);
  if (data.sourceSymbol) {
    const probe = await probeSource(data.sourceSymbol).catch(() => null);
    if (!probe) throw new HttpError(400, `No live price found for "${data.sourceSymbol}"`);
    data.currency = (probe.currency || 'USD').toUpperCase();
  }
  if (data.symbol && await Instrument.exists({ symbol: data.symbol, _id: { $ne: req.params.id } })) throw new HttpError(400, `${data.symbol} already exists`);
  const row = await Instrument.findByIdAndUpdate(req.params.id, { $set: data }, { new: true, runValidators: true });
  if (!row) throw new HttpError(404, 'Instrument not found');
  clearInstrumentCache();
  res.json({ success: true, data: row });
}));

/** DELETE /:id — remove. Open positions keep their own symbol and price history, but can't
 *  be priced after removal, so removal is refused while any position on it is open. */
router.delete('/:id', handler(async (req, res) => {
  const row = await Instrument.findById(req.params.id);
  if (!row) throw new HttpError(404, 'Instrument not found');
  const { default: MarketPosition } = await import('../models/MarketPosition.js');
  const open = await MarketPosition.countDocuments({ symbol: row.symbol, status: 'open' });
  if (open) throw new HttpError(400, `${open} open position${open === 1 ? ' uses' : 's use'} ${row.symbol}. Switch it off instead, or wait until they close.`);
  await row.deleteOne();
  clearInstrumentCache();
  res.json({ success: true, message: `${row.symbol} removed` });
}));

export default router;
