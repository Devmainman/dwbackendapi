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
import Trader, { traderBadge, shownCopiers, refreshCopierCounts } from '../models/Trader.js';
import SmartBot from '../models/SmartBot.js';
import { StakingPlan } from '../models/Staking.js';
import { Property as RealEstate } from '../models/RealEstate.js';
import { StockAsset } from '../models/Stock.js';
import SitePage, { SITE_PAGE_SLUGS, DEFAULT_PAGES } from '../models/SitePage.js';
import Testimonial from '../models/Testimonial.js';
import { getBaseCurrency } from '../services/fx.js';
import { fetchQuote } from '../services/stockPrices.js';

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

/* ------------------------------ home page markets card ------------------------------ */
// Live quotes for the rows on the home page Markets card (crypto comes from the browser's own feed).
const SHOWCASE = [['AAPL', 'AAPL'], ['NFLX', 'NFLX'], ['ADBE', 'ADBE'], ['GBP', 'GBP=X'], ['ZAR', 'ZAR=X']];
let showcase = { at: 0, rows: null };
publicSiteRouter.get('/showcase', async (_req, res) => {
  try {
    if (!showcase.rows || Date.now() - showcase.at > 60 * 1000) {
      const got = await Promise.all(SHOWCASE.map(([k, sym]) => fetchQuote(sym).then((q) => ({
        k, price: q.price, change: q.previousClose ? ((q.price - q.previousClose) / q.previousClose) * 100 : 0
      })).catch(() => null)));
      const rows = got.filter(Boolean);
      if (rows.length) showcase = { at: Date.now(), rows };
    }
    ok(res, { rows: showcase.rows || [] });
  } catch { fail(res); }
});

/* ------------------------------ products (terms only) ------------------------------ */

publicSiteRouter.get('/traders', async (_req, res) => {
  try {
    await refreshCopierCounts();
    const [rows, currency] = await Promise.all([
      Trader.find({ isActive: true }).sort({ 'performance.roi': -1 }).limit(60)
        .select('traderId username fullName avatar country tradingStyle markets verified verificationLevel settings.commissionRate settings.minCopyAmount settings.allowCopying performance.winRate performance.totalTrades performance.successfulTrades socialStats.followers socialStats.baseCopiers socialStats.activeCopiers').lean(),
      getBaseCurrency()
    ]);
    ok(res, {
      currency,
      traders: rows.map((t) => ({
        id: t.traderId, username: t.username, fullName: t.fullName, avatar: t.avatar, country: t.country,
        styles: t.tradingStyle || [], markets: t.markets || [], badge: traderBadge(t),
        profitShare: t.settings?.commissionRate || 0, minCopy: t.settings?.minCopyAmount || 0, accepting: t.settings?.allowCopying !== false,
        // Same follower and copier counts the app shows on the trader's profile.
        followers: t.socialStats?.followers || 0, copiers: shownCopiers(t),
        // From the trader's recorded closed trades.
        winRate: t.performance?.winRate || 0, trades: t.performance?.totalTrades || 0,
        wins: t.performance?.successfulTrades || 0, losses: Math.max(0, (t.performance?.totalTrades || 0) - (t.performance?.successfulTrades || 0))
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

/* ------------------------------ testimonials ------------------------------ */

publicSiteRouter.get('/testimonials', async (_req, res) => {
  try {
    const rows = await Testimonial.find({ published: true }).sort({ sortOrder: 1, createdAt: -1 }).limit(24).select('name role quote rating -_id').lean();
    ok(res, { testimonials: rows }, 120);
  } catch { fail(res); }
});

export const adminTestimonialsRouter = express.Router();
adminTestimonialsRouter.use(authenticate, isAdmin);
const cleanTestimonial = (b = {}) => {
  const name = String(b.name || '').trim().slice(0, 80);
  const quote = String(b.quote || '').trim().slice(0, 600);
  if (!name) throw Object.assign(new Error('Enter the customer’s name'), { status: 400 });
  if (quote.length < 10) throw Object.assign(new Error('Enter what the customer said (at least 10 characters)'), { status: 400 });
  const rating = Math.round(Number(b.rating) || 5);
  return { name, quote, role: String(b.role || '').trim().slice(0, 80), rating: Math.min(5, Math.max(1, rating)), published: b.published !== false && b.published !== 'false', sortOrder: Number(b.sortOrder) || 0 };
};
const sendErr = (res, e, fallback) => res.status(e.status || 500).json({ success: false, message: e.status ? e.message : fallback });
adminTestimonialsRouter.get('/', async (_req, res) => {
  try { res.json({ success: true, data: await Testimonial.find({}).sort({ sortOrder: 1, createdAt: -1 }).lean() }); } catch (e) { sendErr(res, e, 'Could not load testimonials'); }
});
adminTestimonialsRouter.post('/', async (req, res) => {
  try { const t = await Testimonial.create(cleanTestimonial(req.body)); res.status(201).json({ success: true, message: 'Testimonial added', data: t }); } catch (e) { sendErr(res, e, 'Could not add the testimonial'); }
});
adminTestimonialsRouter.put('/:id', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid id' });
    const t = await Testimonial.findByIdAndUpdate(req.params.id, { $set: cleanTestimonial(req.body) }, { new: true }).lean();
    if (!t) return res.status(404).json({ success: false, message: 'Testimonial not found' });
    res.json({ success: true, message: 'Testimonial saved', data: t });
  } catch (e) { sendErr(res, e, 'Could not save the testimonial'); }
});
adminTestimonialsRouter.delete('/:id', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid id' });
    const t = await Testimonial.findByIdAndDelete(req.params.id);
    if (!t) return res.status(404).json({ success: false, message: 'Testimonial not found' });
    res.json({ success: true, message: 'Testimonial deleted' });
  } catch (e) { sendErr(res, e, 'Could not delete the testimonial'); }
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
