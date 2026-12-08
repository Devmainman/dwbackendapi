// The public website (no sign-in): market data by category, the platform's products as the admin
// set them up (terms only, no performance claims), and the editable text pages.
//   /api/public/site/markets?category=forex|commodities|indices|bonds|etfs|futures
//   /api/public/site/stocks
//   /api/public/site/traders   /bots   /staking   /real-estate
//   /api/public/site/pages/:slug
// Admin editor for the text pages: /api/admin/site-pages
import express from 'express';
import { authenticate, isAdmin } from '../middleware/auth.js';
import { instrumentMap, getInstrumentQuotes } from '../services/instrumentPrices.js';
import { CATEGORIES } from '../models/Instrument.js';
import Setting from '../models/Setting.js';
import Trader, { traderBadge } from '../models/Trader.js';
import SmartBot from '../models/SmartBot.js';
import { StakingPlan } from '../models/Staking.js';
import { Property as RealEstate } from '../models/RealEstate.js';
import { StockAsset } from '../models/Stock.js';
import SitePage, { SITE_PAGE_SLUGS, DEFAULT_PAGES } from '../models/SitePage.js';
import { getBaseCurrency } from '../services/fx.js';

export const publicSiteRouter = express.Router();
export const adminSitePagesRouter = express.Router();

const ok = (res, data, maxAge = 60) => { res.set('Cache-Control', `public, max-age=${maxAge}`); res.json({ success: true, data }); };
const fail = (res, message = 'This information is unavailable right now', status = 503) => res.status(status).json({ success: false, message });

/* ------------------------------ markets ------------------------------ */

publicSiteRouter.get('/markets', async (req, res) => {
  try {
    const category = String(req.query.category || '');
    if (!CATEGORIES[category]) return fail(res, 'Unknown market category', 400);
    const map = await instrumentMap();
    const list = [...map.values()].filter((i) => i.category === category);
    const quotes = await getInstrumentQuotes(list.map((i) => i.symbol));
    const rows = list.map((i) => {
      const q = quotes[i.symbol] || {};
      return { symbol: i.symbol, name: i.name, currency: i.currency, price: q.price ?? null, change: q.change ?? null, high: q.high ?? null, low: q.low ?? null, marketOpen: q.marketOpen ?? null };
    });
    ok(res, { category, label: CATEGORIES[category], rows }, 15);
  } catch { fail(res); }
});

publicSiteRouter.get('/stocks', async (_req, res) => {
  try {
    const rows = await StockAsset.find({ isActive: true }).sort({ marketCap: -1, symbol: 1 })
      .select('symbol name exchange sector logo price previousClose dayHigh dayLow marketCap quoteCurrency lastPriceAt -_id').lean();
    ok(res, {
      rows: rows.map((s) => ({
        symbol: s.symbol, name: s.name, exchange: s.exchange, sector: s.sector, logo: s.logo,
        price: s.price, change: s.previousClose ? Math.round(((s.price - s.previousClose) / s.previousClose) * 10000) / 100 : null,
        high: s.dayHigh || null, low: s.dayLow || null, marketCap: s.marketCap || null, currency: s.quoteCurrency || 'USD', at: s.lastPriceAt
      }))
    }, 30);
  } catch { fail(res); }
});

/* ------------------------------ products (terms only) ------------------------------ */

publicSiteRouter.get('/traders', async (_req, res) => {
  try {
    const [rows, currency] = await Promise.all([
      Trader.find({ isActive: true }).sort({ 'performance.roi': -1 }).limit(60)
        .select('traderId username fullName avatar country tradingStyle markets verified verificationLevel settings.commissionRate settings.minCopyAmount settings.allowCopying').lean(),
      getBaseCurrency()
    ]);
    ok(res, {
      currency,
      traders: rows.map((t) => ({
        id: t.traderId, username: t.username, fullName: t.fullName, avatar: t.avatar, country: t.country,
        styles: t.tradingStyle || [], markets: t.markets || [], badge: traderBadge(t),
        profitShare: t.settings?.commissionRate || 0, minCopy: t.settings?.minCopyAmount || 0, accepting: t.settings?.allowCopying !== false
      }))
    });
  } catch { fail(res); }
});

publicSiteRouter.get('/bots', async (_req, res) => {
  try {
    const [rows, currency] = await Promise.all([
      SmartBot.find({ status: 'available' }).sort({ sortOrder: 1, price: 1 })
        .select('name description strategy price tradeLimit tradeIntervalMinutes minAllocation markets -_id').lean(),
      getBaseCurrency()
    ]);
    ok(res, { currency, bots: rows });
  } catch { fail(res); }
});

publicSiteRouter.get('/staking', async (_req, res) => {
  try {
    const rows = await StakingPlan.find({ isActive: true }).sort({ sortOrder: 1, apy: -1 })
      .select('asset name icon apy cycle lockDays minAmount maxAmount allowEarlyUnstake earlyUnstakePenaltyPercent capacity totalStaked description -_id').lean();
    ok(res, { plans: rows });
  } catch { fail(res); }
});

publicSiteRouter.get('/real-estate', async (_req, res) => {
  try {
    const [rows, currency] = await Promise.all([
      RealEstate.find({}).sort({ featured: -1, status: 1, createdAt: -1 }).limit(60)
        .select('title slug summary location propertyType assetType images minimumInvestment roi durationMonths fundingTarget amountRaised status -_id').lean(),
      getBaseCurrency()
    ]);
    ok(res, { currency, projects: rows.map((p) => ({ ...p, image: (p.images || [])[0] || '', images: undefined })) });
  } catch { fail(res); }
});

/* ------------------------------ text pages ------------------------------ */

const siteName = async () => ((await Setting.findOne().select('websiteName').lean())?.websiteName || '').trim() || 'We';
const fill = (s, name) => String(s || '').replace(/\{site\}/g, name);
const pageOrDefault = async (slug) => (await SitePage.findOne({ slug }).lean()) || { slug, ...DEFAULT_PAGES[slug], edited: false };

publicSiteRouter.get('/pages/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!SITE_PAGE_SLUGS.includes(slug)) return fail(res, 'Page not found', 404);
    const [p, name] = await Promise.all([pageOrDefault(slug), siteName()]);
    ok(res, { slug, title: fill(p.title, name), summary: fill(p.summary, name), body: fill(p.body, name), updatedAt: p.updatedAt || null }, 120);
  } catch { fail(res); }
});

adminSitePagesRouter.use(authenticate, isAdmin);

adminSitePagesRouter.get('/', async (_req, res) => {
  try {
    const saved = await SitePage.find({ slug: { $in: SITE_PAGE_SLUGS } }).lean();
    const bySlug = new Map(saved.map((p) => [p.slug, p]));
    res.json({ success: true, data: SITE_PAGE_SLUGS.map((slug) => bySlug.get(slug) || { slug, ...DEFAULT_PAGES[slug], edited: false }) });
  } catch { res.status(500).json({ success: false, message: 'Could not load the site pages' }); }
});

adminSitePagesRouter.put('/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!SITE_PAGE_SLUGS.includes(slug)) return res.status(404).json({ success: false, message: 'Page not found' });
    const title = String(req.body.title || '').trim().slice(0, 120);
    const body = String(req.body.body || '').slice(0, 60000);
    if (!title) return res.status(400).json({ success: false, message: 'Give the page a title' });
    if (!body.trim()) return res.status(400).json({ success: false, message: 'The page text can’t be empty' });
    const page = await SitePage.findOneAndUpdate(
      { slug },
      { $set: { title, summary: String(req.body.summary || '').trim().slice(0, 300), body, edited: true } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ success: true, message: `${title} saved`, data: page });
  } catch { res.status(500).json({ success: false, message: 'Could not save the page' }); }
});

adminSitePagesRouter.post('/:slug/reset', async (req, res) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!SITE_PAGE_SLUGS.includes(slug)) return res.status(404).json({ success: false, message: 'Page not found' });
    await SitePage.deleteOne({ slug });
    res.json({ success: true, message: 'Back to the starter text', data: { slug, ...DEFAULT_PAGES[slug], edited: false } });
  } catch { res.status(500).json({ success: false, message: 'Could not reset the page' }); }
});
