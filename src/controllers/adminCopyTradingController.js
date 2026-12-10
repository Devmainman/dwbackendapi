// Admin copy trading API: manage traders, place/close their trades, oversee copies.
// Money movement is delegated to services/copyTradingEngine.js.
import path from 'path';
import Trader, { ensureFollowerFloor } from '../models/Trader.js';
import User from '../models/User.js';
import MasterTrade from '../models/MasterTrade.js';
import CopyTrade from '../models/CopyTrade.js';
import CopiedTrade from '../models/CopiedTrade.js';
import { uploadDir, safeFileName } from '../config/paths.js';
import { parseAmount, round2 } from '../utils/money.js';
import { asString, escapeRegex } from '../utils/validation.js';
import { HttpError } from '../utils/wallet.js';
import { handler, paging } from '../services/productService.js';
import { createDefaultAvatar } from '../services/traderAvatar.js';
import TraderFollow from '../models/TraderFollow.js';
import { refreshMarkPrices } from '../services/markPriceFeed.js';
import { analyse, normalizeSymbol, resolveSymbol, randomMarketMix, runTraderAutopilots, randomAutopilotSettings, autopilotOnSet } from '../services/traderAutopilot.js';
import {
  openMasterTrade, closeMasterTrade, updateMarkPrice, stopCopy, valueCopies, recomputeTraderStats, pnlPercentAt, isValidId
} from '../services/copyTradingEngine.js';

const STYLES = ['scalping', 'day', 'swing', 'position', 'arbitrage', 'algorithmic'];
const MARKETS = ['crypto', 'forex', 'stocks', 'commodities', 'indices'];
const RISK = ['low', 'medium', 'high', 'very_high'];
const EXPERIENCE = ['beginner', 'intermediate', 'advanced', 'expert'];
const LEVELS = ['unverified', 'basic', 'advanced', 'pro'];

const toList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => String(s).trim());

const findTrader = async (traderId) => {
  const trader = await Trader.findOne({ traderId: asString(traderId, 60) });
  if (!trader) throw new HttpError(404, 'Trader not found');
  return trader;
};

/** Profile fields an admin may edit. Performance is computed, never accepted from input. */
const profileFields = (body) => {
  const out = {};
  if (body.username !== undefined) {
    const u = asString(body.username, 40);
    if (!/^[A-Za-z0-9_.-]{3,40}$/.test(u)) throw new HttpError(400, 'Username must be 3-40 letters, numbers, _ . -');
    out.username = u;
  }
  if (body.email !== undefined) out.email = asString(body.email, 120).toLowerCase();
  for (const k of ['fullName', 'country', 'avatar']) if (body[k] !== undefined) out[k] = asString(body[k], k === 'avatar' ? 500 : 80);
  if (body.bio !== undefined) out.bio = asString(body.bio, 1000);
  if (body.tradingStyle !== undefined) out.tradingStyle = toList(body.tradingStyle).filter((s) => STYLES.includes(s));
  if (body.markets !== undefined) out.markets = toList(body.markets).filter((s) => MARKETS.includes(s));
  if (EXPERIENCE.includes(body.tradingExperience)) out.tradingExperience = body.tradingExperience;
  if (RISK.includes(body.riskLevel)) out['riskMetrics.riskLevel'] = body.riskLevel;
  if (body.tradingSince !== undefined) {
    if (body.tradingSince === null || body.tradingSince === '') out.tradingSince = null;
    else {
      const raw = asString(String(body.tradingSince), 40);
      // A plain date is stored at midday UTC so it shows as the same day in every time zone.
      const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00Z` : raw);
      if (Number.isNaN(d.getTime()) || d.getFullYear() < 1970 || d.getTime() > Date.now() + 86400000) throw new HttpError(400, 'Trading since must be a past date');
      out.tradingSince = d;
    }
  }
  return out;
};

const MIN_COPY_FLOOR = 1;

const settingsFields = (body) => {
  const out = {};
  if (typeof body.allowCopying === 'boolean') out['settings.allowCopying'] = body.allowCopying;
  for (const [k, max] of [['minCopyAmount', 1e9], ['maxCopiers', 1e7], ['commissionRate', 50]]) {
    if (body[k] !== undefined) {
      // Every trader must have a minimum copy amount of at least 1 (base currency).
      const n = parseAmount(body[k], { allowZero: k !== 'minCopyAmount', max });
      if (n === null || (k === 'minCopyAmount' && n < MIN_COPY_FLOOR)) {
        throw new HttpError(400, k === 'minCopyAmount' ? `Minimum copy amount must be at least ${MIN_COPY_FLOOR}` : `Invalid ${k}`);
      }
      out[`settings.${k}`] = k === 'maxCopiers' ? Math.floor(n) : n;
    }
  }
  return out;
};

/* ------------------------------ Traders ------------------------------ */

/** GET /traders?search=&status=active|inactive&page=&limit=&sortBy=&sortOrder= */
export const getAllTraders = handler(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 20);
  const query = {};
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(req.query.search), 'i');
    query.$or = [{ username: rx }, { fullName: rx }, { email: rx }, { traderId: rx }];
  }
  if (req.query.status === 'active') query.isActive = true;
  if (req.query.status === 'inactive') query.isActive = false;
  if (req.query.verification === 'verified') query.verified = true;
  if (req.query.verification === 'unverified') query.verified = false;

  const sortable = ['joinedDate', 'username', 'performance.roi', 'performance.winRate', 'socialStats.activeCopiers', 'createdAt'];
  const sortBy = sortable.includes(req.query.sortBy) ? req.query.sortBy : 'joinedDate';
  await ensureFollowerFloor();
  const [traders, total] = await Promise.all([
    Trader.find(query).sort({ [sortBy]: req.query.sortOrder === 'asc' ? 1 : -1 }).skip(skip).limit(limit).lean(),
    Trader.countDocuments(query)
  ]);

  const ids = traders.map((t) => t.traderId);
  const [copyAgg, openAgg] = await Promise.all([
    CopyTrade.aggregate([
      { $match: { traderId: { $in: ids }, isOpen: true } },
      { $group: { _id: '$traderId', copiers: { $sum: 1 }, aum: { $sum: '$amount' } } }
    ]),
    MasterTrade.aggregate([
      { $match: { traderId: { $in: ids }, status: 'open' } },
      { $group: { _id: '$traderId', open: { $sum: 1 } } }
    ])
  ]);
  const copies = new Map(copyAgg.map((c) => [c._id, c]));
  const opens = new Map(openAgg.map((o) => [o._id, o.open]));

  res.json({
    success: true,
    traders: traders.map((t) => ({
      ...t,
      id: t._id,
      stats: {
        activeCopies: copies.get(t.traderId)?.copiers || 0,
        assetsUnderCopy: round2(copies.get(t.traderId)?.aum || 0),
        openTrades: opens.get(t.traderId) || 0
      }
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 }
  });
});

/** POST /traders */
export const createTrader = handler(async (req, res) => {
  const fields = profileFields(req.body);
  if (!fields.username || !fields.email) throw new HttpError(400, 'Username and email are required');
  const exists = await Trader.exists({ $or: [{ username: fields.username }, { email: fields.email }] });
  if (exists) throw new HttpError(400, 'A trader with this username or email already exists');

  const settings = settingsFields(req.body);
  const trader = new Trader({
    traderId: `TR-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    verificationLevel: 'basic',
    joinedDate: new Date()
  });
  trader.set(fields);
  trader.set(settings);
  if (req.body.badge === 'gold') trader.set({ verified: true, verificationLevel: 'pro' });
  if (req.body.badge === 'blue') trader.set({ verified: true, verificationLevel: 'advanced' });
  if (!trader.avatar) trader.avatar = createDefaultAvatar(trader);
  // New traders trade automatically from day one, each with its own style (admin can change or turn it off).
  if (req.body.autopilot !== false) {
    const style = randomAutopilotSettings();
    style.symbols = [...new Set([...style.symbols, ...(await randomMarketMix())])];
    trader.set({ autoTrading: { ...style, enabled: true, state: 'scanning', nextRunAt: new Date(), log: [{ at: new Date(), text: 'Autopilot turned on with its own trading style' }] } });
  }
  await trader.save();
  if (trader.autoTrading?.enabled) runTraderAutopilots({ traderId: trader.traderId, force: true }).catch(() => {});
  res.status(201).json({ success: true, message: trader.autoTrading?.enabled ? 'Trader created. Autopilot is on and trading at live prices.' : 'Trader created', trader });
});

/** GET /traders/:traderId */
export const getTraderDetails = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const [openTrades, closedTrades, copies] = await Promise.all([
    MasterTrade.find({ traderId: trader.traderId, status: 'open' }).sort({ openedAt: -1 }).lean(),
    MasterTrade.find({ traderId: trader.traderId, status: { $in: ['closed', 'cancelled'] } }).sort({ closedAt: -1 }).limit(50).lean(),
    CopyTrade.find({ traderId: trader.traderId, isOpen: true }).lean()
  ]);
  res.json({
    success: true,
    trader,
    openTrades: openTrades.map((m) => ({ ...m, id: m._id, unrealizedPercent: pnlPercentAt(m, m.markPrice || m.entryPrice) })),
    closedTrades: closedTrades.map((m) => ({ ...m, id: m._id })),
    copiers: { active: copies.length, assetsUnderCopy: round2(copies.reduce((s, c) => s + c.amount, 0)) }
  });
});

/** PUT /traders/:traderId/profile */
export const updateTraderProfile = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const fields = profileFields(req.body);
  trader.set(fields);
  // Every trader keeps a picture: clearing it (or renaming a default one) regenerates the default.
  if (!trader.avatar || (trader.avatar.includes('/default_') && (fields.username || fields.fullName))) {
    trader.avatar = createDefaultAvatar(trader);
  }
  await trader.save();
  if (fields.username || fields.avatar !== undefined) {
    await CopyTrade.updateMany({ traderId: trader.traderId }, { $set: { traderUsername: trader.username, traderAvatar: trader.avatar } });
  }
  res.json({ success: true, message: 'Profile updated', trader });
});

/** PUT /traders/:traderId/settings */
export const updateTraderSettings = handler(async (req, res) => {
  const trader = await Trader.findOneAndUpdate({ traderId: asString(req.params.traderId, 60) }, { $set: settingsFields(req.body) }, { new: true });
  if (!trader) throw new HttpError(404, 'Trader not found');
  res.json({ success: true, message: 'Settings updated', trader });
});

/** PUT /traders/:traderId/status  { isActive } — deactivating hides the trader and blocks new copies */
export const updateTraderStatus = handler(async (req, res) => {
  const isActive = req.body.isActive === true || req.body.status === 'active';
  const trader = await Trader.findOneAndUpdate({ traderId: asString(req.params.traderId, 60) }, { $set: { isActive } }, { new: true });
  if (!trader) throw new HttpError(404, 'Trader not found');
  res.json({ success: true, message: isActive ? 'Trader activated' : 'Trader deactivated', trader });
});

/**
 * PUT /traders/:traderId/verification
 *   { badge: 'gold' | 'blue' | 'none' }        simplest: gold tick, blue tick or unverified
 *   { verified, verificationLevel }           fine-grained (level 'pro' + verified = gold tick)
 */
export const updateTraderVerification = handler(async (req, res) => {
  const set = {};
  if (req.body.badge === 'gold') Object.assign(set, { verified: true, verificationLevel: 'pro' });
  else if (req.body.badge === 'blue') Object.assign(set, { verified: true, verificationLevel: 'advanced' });
  else if (req.body.badge === 'none') Object.assign(set, { verified: false, verificationLevel: 'unverified' });
  if (!req.body.badge) {
    if (typeof req.body.verified === 'boolean') set.verified = req.body.verified;
    if (LEVELS.includes(req.body.verificationLevel)) set.verificationLevel = req.body.verificationLevel;
  }
  const trader = await Trader.findOneAndUpdate({ traderId: asString(req.params.traderId, 60) }, { $set: set }, { new: true });
  if (!trader) throw new HttpError(404, 'Trader not found');
  res.json({ success: true, trader });
});

/** POST /traders/:traderId/avatar  (multipart field "avatar") */
export const uploadTraderAvatar = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const file = req.files?.avatar;
  if (!file) throw new HttpError(400, 'No file uploaded');
  const ext = path.extname(file.name || '').toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) throw new HttpError(400, 'Allowed: JPG, PNG, WebP, GIF');
  if (file.size > 2 * 1024 * 1024) throw new HttpError(400, 'Maximum size is 2MB');
  const filename = safeFileName(`trader_${trader.traderId}_${Date.now()}${ext}`);
  await file.mv(path.join(uploadDir('traders'), filename));
  trader.avatar = `/uploads/traders/${filename}`;
  await trader.save();
  await CopyTrade.updateMany({ traderId: trader.traderId }, { $set: { traderAvatar: trader.avatar } });
  res.json({ success: true, avatar: trader.avatar, trader });
});

/** DELETE /traders/:traderId — stops every copy (refunding copiers), cancels open trades, removes the trader */
export const deleteTrader = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  await Trader.updateOne({ _id: trader._id }, { $set: { isActive: false, 'settings.allowCopying': false } });

  const open = await MasterTrade.find({ traderId: trader.traderId, status: 'open' }).select('_id').lean();
  for (const m of open) {
    // eslint-disable-next-line no-await-in-loop
    await closeMasterTrade(m._id, null, { cancel: true });
  }
  const copies = await CopyTrade.find({ traderId: trader.traderId, status: { $in: ['active', 'paused'] } }).select('_id').lean();
  let refunded = 0;
  for (const c of copies) {
    // eslint-disable-next-line no-await-in-loop
    const r = await stopCopy(c._id, { reason: 'trader_removed' });
    refunded += r.payout;
  }
  await Trader.deleteOne({ _id: trader._id });
  await TraderFollow.deleteMany({ traderId: trader.traderId });
  res.json({ success: true, message: `Trader removed. ${copies.length} copies stopped and refunded (${round2(refunded)} total).` });
});

/* ------------------------------ Trades ------------------------------ */

const tradeInput = (body) => {
  const symbol = asString(body.symbol, 20).toUpperCase();
  const side = String(body.side || '').toLowerCase();
  const entryPrice = parseAmount(body.entryPrice);
  const allocationPercent = body.allocationPercent === undefined ? 10 : parseAmount(body.allocationPercent, { max: 100 });
  const leverage = body.leverage === undefined ? 1 : parseAmount(body.leverage, { max: 100 });
  if (!/^[A-Z0-9./_-]{2,20}$/.test(symbol)) throw new HttpError(400, 'Enter a valid symbol, for example BTC/USDT');
  if (!['buy', 'sell'].includes(side)) throw new HttpError(400, 'Side must be buy or sell');
  if (!entryPrice) throw new HttpError(400, 'Invalid entry price');
  if (!allocationPercent || allocationPercent < 0.1) throw new HttpError(400, 'allocationPercent must be between 0.1 and 100');
  if (!leverage || leverage < 1) throw new HttpError(400, 'leverage must be between 1 and 100');
  return { symbol, side, entryPrice, allocationPercent, leverage, notes: asString(body.notes, 500) };
};

/** GET /traders/:traderId/trades?status=open|closed|cancelled */
const listTrades = async (req, res, forcedStatus) => {
  const trader = await findTrader(req.params.traderId);
  const { page, limit, skip } = paging(req.query, 50);
  const filter = { traderId: trader.traderId };
  const status = forcedStatus || req.query.status;
  if (['open', 'closed', 'cancelled'].includes(status)) filter.status = status;
  const all = { traderId: trader.traderId };
  const [trades, total, openTrades, closed, activeCopyTrades, totalCopiedTrades, realized] = await Promise.all([
    MasterTrade.find(filter).sort({ openedAt: -1 }).skip(skip).limit(limit).lean(),
    MasterTrade.countDocuments(filter),
    MasterTrade.countDocuments({ ...all, status: 'open' }),
    MasterTrade.find({ ...all, status: 'closed' }).select('pnlPercent').lean(),
    CopyTrade.countDocuments({ ...all, status: 'active' }),
    CopiedTrade.countDocuments(all),
    CopiedTrade.aggregate([{ $match: { ...all, status: 'closed' } }, { $group: { _id: null, sum: { $sum: '$profitLoss' } } }])
  ]);
  const wins = closed.filter((m) => m.pnlPercent > 0).length;
  res.json({
    success: true,
    trader: { traderId: trader.traderId, username: trader.username, fullName: trader.fullName, isActive: trader.isActive },
    stats: {
      totalTrades: openTrades + closed.length,
      openTrades,
      closedTrades: closed.length,
      totalProfit: round2(realized[0]?.sum || 0),
      winRate: closed.length ? (wins / closed.length) * 100 : 0,
      activeCopyTrades,
      totalCopiedTrades
    },
    trades: trades.map((m) => ({ ...m, id: m._id, tradeId: m._id, unrealizedPercent: m.status === 'open' ? pnlPercentAt(m, m.markPrice || m.entryPrice) : undefined })),
    total, page, limit
  });
};
export const getTraderTrades = handler((req, res) => listTrades(req, res));

/** POST /traders/:traderId/trades  { symbol, side, entryPrice, allocationPercent?, leverage?, notes? } */
export const addTradeToTrader = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId || req.body.traderId);
  if (!trader.isActive) throw new HttpError(400, 'This trader is inactive. Activate the trader before placing trades.');
  // The Trader Management screen nests the trade under tradeData.
  const body = req.body.tradeData && typeof req.body.tradeData === 'object' ? req.body.tradeData : req.body;
  const master = await openMasterTrade(trader, tradeInput(body));
  res.status(201).json({ success: true, message: `Trade opened and copied to ${master.copiedCount} copier(s)`, trade: master });
});

/** POST /traders/:traderId/trades/bulk  { trades: [...] } — opens several trades */
export const bulkAddTrades = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const list = Array.isArray(req.body.trades) ? req.body.trades.slice(0, 50) : [];
  if (!list.length) throw new HttpError(400, 'trades array is required');
  const inputs = list.map(tradeInput); // validate all before opening any
  const opened = [];
  for (const input of inputs) {
    // eslint-disable-next-line no-await-in-loop
    opened.push(await openMasterTrade(trader, input));
  }
  res.status(201).json({ success: true, message: `${opened.length} trades opened`, trades: opened });
});

const findMaster = async (traderId, tradeId) => {
  if (!isValidId(tradeId)) throw new HttpError(400, 'Invalid trade id');
  const m = await MasterTrade.findOne({ _id: tradeId, traderId: asString(traderId, 60) });
  if (!m) throw new HttpError(404, 'Trade not found');
  return m;
};

/**
 * PUT /traders/:traderId/trades/:tradeId
 *   { markPrice }                       update the live price
 *   { notes }                           edit notes
 *   { status: 'closed', exitPrice }     close (kept for older admin clients)
 */
export const updateTraderTrade = handler(async (req, res) => {
  const m = await findMaster(req.params.traderId, req.params.tradeId);
  if (req.body.status === 'closed') {
    const exit = parseAmount(req.body.exitPrice);
    if (!exit) throw new HttpError(400, 'exitPrice is required to close a trade');
    const { master, settled } = await closeMasterTrade(m._id, exit);
    return res.json({ success: true, message: `Trade closed. ${settled} position(s) settled.`, trade: master });
  }
  if (m.status !== 'open') throw new HttpError(400, 'Closed trades cannot be edited');
  if (req.body.notes !== undefined) {
    m.notes = asString(req.body.notes, 500);
    await m.save();
  }
  if (req.body.markPrice !== undefined || req.body.currentPrice !== undefined) {
    const price = parseAmount(req.body.markPrice ?? req.body.currentPrice);
    if (!price) throw new HttpError(400, 'Invalid markPrice');
    await updateMarkPrice({ masterTradeId: m._id, price });
  }
  const fresh = await MasterTrade.findById(m._id).lean();
  res.json({ success: true, message: 'Trade updated', trade: { ...fresh, unrealizedPercent: pnlPercentAt(fresh, fresh.markPrice || fresh.entryPrice) } });
});

/** POST /traders/:traderId/trades/:tradeId/close  { exitPrice } */
export const closeTraderTrade = handler(async (req, res) => {
  const m = await findMaster(req.params.traderId, req.params.tradeId);
  const exit = parseAmount(req.body.exitPrice ?? req.body.closePrice);
  if (!exit) throw new HttpError(400, 'exitPrice is required');
  const { master, settled } = await closeMasterTrade(m._id, exit);
  res.json({ success: true, message: `Trade closed at ${exit} (${round2(master.pnlPercent)}%). ${settled} position(s) settled.`, trade: master });
});

/** DELETE /traders/:traderId/trades/:tradeId — cancels an open trade; copiers get their margin back with no P/L */
export const deleteTraderTrade = handler(async (req, res) => {
  const m = await findMaster(req.params.traderId, req.params.tradeId);
  if (m.status !== 'open') throw new HttpError(400, 'Only open trades can be cancelled. Closed trades are part of the track record.');
  const { settled } = await closeMasterTrade(m._id, null, { cancel: true });
  res.json({ success: true, message: `Trade cancelled. ${settled} position(s) refunded.` });
});

/** GET /traders/:traderId/open-trades */
export const getTraderOpenTrades = handler((req, res) => listTrades(req, res, 'open'));

/** POST /update-prices  { prices: [{ symbol, price, traderId? } | { tradeId, price }] } */
export const updatePrices = handler(async (req, res) => {
  const list = Array.isArray(req.body.prices) ? req.body.prices.slice(0, 500) : [];
  if (!list.length) {
    // No prices given: reprice open crypto trades from the live market.
    const n = await refreshMarkPrices();
    return res.json({ success: true, message: `${n} open trade(s) repriced from live prices`, updated: n, updatedTraders: n });
  }
  let updated = 0;
  for (const p of list) {
    const price = parseAmount(p?.price ?? p?.markPrice);
    if (!price) continue;
    // eslint-disable-next-line no-await-in-loop
    updated += await updateMarkPrice({
      masterTradeId: isValidId(p.tradeId) ? p.tradeId : undefined,
      symbol: p.tradeId ? undefined : asString(p.symbol, 20),
      traderId: p.traderId ? asString(p.traderId, 60) : undefined,
      price
    });
  }
  res.json({ success: true, message: `${updated} open trade(s) repriced` });
});

/* ------------------------------ Copies ------------------------------ */

/** GET /traders/:traderId/copiers */
export const getTraderCopiers = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const copies = await CopyTrade.find({ traderId: trader.traderId }).populate('userId', 'email firstName lastName accountId').sort({ createdAt: -1 }).limit(500).lean();
  res.json({ success: true, copiers: await valueCopies(copies) });
});

/** Filter for a free-text search: matching users (email/name) or traders (username/id). */
const searchUsersOrTraders = async (q) => {
  const rx = new RegExp(escapeRegex(asString(q, 80)), 'i');
  const [users, traders] = await Promise.all([
    User.find({ $or: [{ email: rx }, { firstName: rx }, { lastName: rx }] }).select('_id').limit(300).lean(),
    Trader.find({ $or: [{ username: rx }, { traderId: rx }, { fullName: rx }] }).select('traderId').limit(100).lean()
  ]);
  return { $or: [{ userId: { $in: users.map((u) => u._id) } }, { traderId: { $in: traders.map((t) => t.traderId) } }] };
};

/** GET /copies?status=active|paused|stopped&traderId= */
export const getAllCopies = handler(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 25);
  const filter = {};
  if (['active', 'paused', 'stopped'].includes(req.query.status)) filter.status = req.query.status;
  if (req.query.traderId) filter.traderId = asString(req.query.traderId, 60);
  if (req.query.search) Object.assign(filter, await searchUsersOrTraders(req.query.search));
  const [copies, total] = await Promise.all([
    CopyTrade.find(filter).populate('userId', 'email firstName lastName accountId').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    CopyTrade.countDocuments(filter)
  ]);
  res.json({ success: true, copies: await valueCopies(copies), total, page, limit });
});

const setCopyStatus = (from, to) => handler(async (req, res) => {
  if (!isValidId(req.params.copyId)) throw new HttpError(400, 'Invalid copy id');
  const copy = await CopyTrade.findOneAndUpdate({ _id: req.params.copyId, status: from }, { $set: { status: to } }, { new: true });
  if (!copy) throw new HttpError(400, `Copy is not ${from}`);
  res.json({ success: true, copy });
});
export const suspendCopyTrader = setCopyStatus('active', 'paused');
export const resumeCopyTrader = setCopyStatus('paused', 'active');

/** POST /copies/:copyId/force-stop — closes positions at mark and refunds the user */
export const forceStopCopyTrade = handler(async (req, res) => {
  if (!isValidId(req.params.copyId)) throw new HttpError(400, 'Invalid copy id');
  const { payout } = await stopCopy(req.params.copyId, { reason: 'admin' });
  res.json({ success: true, message: `Copy stopped. ${payout} returned to the user.` });
});

/** GET /positions?status=open|closed&traderId= */
export const getAllPositions = handler(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 50);
  const filter = { closedReason: { $ne: 'legacy' } };
  if (['open', 'closed', 'cancelled'].includes(req.query.status)) filter.status = req.query.status;
  if (req.query.traderId) filter.traderId = asString(req.query.traderId, 60);
  if (req.query.search) Object.assign(filter, await searchUsersOrTraders(req.query.search));
  const [items, total] = await Promise.all([
    CopiedTrade.find(filter).populate('userId', 'email firstName lastName accountId').sort({ openedAt: -1 }).skip(skip).limit(limit).lean(),
    CopiedTrade.countDocuments(filter)
  ]);
  // Open positions: value them at the trader's latest (live) mark price.
  const masters = await MasterTrade.find({ _id: { $in: items.filter((i) => i.status === 'open').map((i) => i.masterTradeId).filter(Boolean) } }).select('markPrice markUpdatedAt').lean();
  const markOf = new Map(masters.map((m) => [String(m._id), m]));
  const positions = items.map((p) => {
    if (p.status !== 'open') return { ...p, id: p._id };
    const m = markOf.get(String(p.masterTradeId));
    const mark = m?.markPrice || p.entryPrice;
    const unrealizedPnl = round2(Math.max(-p.margin, (p.margin * pnlPercentAt(p, mark)) / 100));
    return { ...p, id: p._id, markPrice: mark, markUpdatedAt: m?.markUpdatedAt, unrealizedPnl, unrealizedPercent: p.margin ? round2((unrealizedPnl / p.margin) * 100) : 0 };
  });
  res.json({ success: true, positions, total, page, limit });
});

/** GET /platform/stats */
export const getPlatformCopyStats = handler(async (_req, res) => {
  const [traders, activeTraders, copyAgg, openTrades, settledAgg] = await Promise.all([
    Trader.countDocuments(),
    Trader.countDocuments({ isActive: true }),
    CopyTrade.aggregate([{ $match: { isOpen: true } }, { $group: { _id: null, copies: { $sum: 1 }, aum: { $sum: '$amount' }, users: { $addToSet: '$userId' } } }]),
    MasterTrade.countDocuments({ status: 'open' }),
    CopiedTrade.aggregate([
      { $match: { status: 'closed', masterTradeId: { $exists: true } } },
      { $group: { _id: null, positions: { $sum: 1 }, pnl: { $sum: '$profitLoss' }, commission: { $sum: '$commission' } } }
    ])
  ]);
  res.json({
    success: true,
    stats: {
      traders,
      activeTraders,
      activeCopies: copyAgg[0]?.copies || 0,
      copiers: copyAgg[0]?.users?.length || 0,
      assetsUnderCopy: round2(copyAgg[0]?.aum || 0),
      openMasterTrades: openTrades,
      settledPositions: settledAgg[0]?.positions || 0,
      copierPnl: round2(settledAgg[0]?.pnl || 0),
      commissionEarned: round2(settledAgg[0]?.commission || 0)
    }
  });
});

/** POST /traders/:traderId/recompute — rebuild stats from trade history */
export const recomputeStats = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  await recomputeTraderStats(trader.traderId);
  res.json({ success: true, trader: await Trader.findById(trader._id) });
});

// ------------------------------------------------------------ analytics & exports

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const sendCsv = (res, name, header, rows) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send([header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n'));
};

/** GET /traders/:traderId/analytics — win/loss breakdown of the trader's closed trades (in %) */
export const getTraderAnalytics = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const closed = await MasterTrade.find({ traderId: trader.traderId, status: 'closed' }).sort({ closedAt: 1 }).select('pnlPercent closedAt').lean();
  const wins = closed.filter((t) => t.pnlPercent > 0);
  const losses = closed.filter((t) => t.pnlPercent < 0);
  let run = 0; let bestWin = 0; let bestLoss = 0;
  for (const t of closed) {
    if (t.pnlPercent > 0) run = run > 0 ? run + 1 : 1;
    else if (t.pnlPercent < 0) run = run < 0 ? run - 1 : -1;
    bestWin = Math.max(bestWin, run);
    bestLoss = Math.min(bestLoss, run);
  }
  const sum = (a) => a.reduce((s, t) => s + t.pnlPercent, 0);
  res.json({
    success: true,
    stats: {
      unit: 'percent',
      totalTrades: closed.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      totalProfit: round2(sum(wins)),
      totalLoss: round2(Math.abs(sum(losses))),
      averageWin: wins.length ? round2(sum(wins) / wins.length) : 0,
      averageLoss: losses.length ? round2(Math.abs(sum(losses)) / losses.length) : 0,
      largestWin: wins.length ? round2(Math.max(...wins.map((t) => t.pnlPercent))) : 0,
      largestLoss: losses.length ? round2(Math.abs(Math.min(...losses.map((t) => t.pnlPercent)))) : 0,
      consecutiveWins: bestWin,
      consecutiveLosses: Math.abs(bestLoss)
    }
  });
});

/** GET /export — all traders as CSV */
export const exportTraders = handler(async (_req, res) => {
  const traders = await Trader.find({}).sort({ createdAt: -1 }).lean();
  sendCsv(res, 'traders.csv',
    ['traderId', 'username', 'fullName', 'email', 'active', 'verified', 'level', 'followers', 'minCopyAmount', 'commission%', 'createdAt'],
    traders.map((t) => [t.traderId, t.username, t.fullName, t.email, t.isActive, t.verified, t.verificationLevel, t.followers ?? t.stats?.followers, t.settings?.minCopyAmount, t.settings?.commissionRate ?? t.commissionRate, t.createdAt]));
});

/** GET /copied-trades/admin/export?format=csv|json — every copy relationship */
export const exportCopies = handler(async (req, res) => {
  const copies = await CopyTrade.find({}).sort({ startedAt: -1 }).populate('userId', 'email').lean();
  const rows = copies.map((c) => ({
    id: c._id, user: c.userId?.email, trader: c.traderUsername, status: c.status, currency: c.currency,
    amount: c.amount, cash: c.cash, realizedPnl: c.realizedPnl, commissionPaid: c.commissionPaid, payout: c.payout,
    startedAt: c.startedAt, stoppedAt: c.stoppedAt, stopReason: c.stopReason
  }));
  if (req.query.format === 'json') return res.json({ success: true, copies: rows });
  const keys = Object.keys(rows[0] || { id: 0 });
  return sendCsv(res, 'copies.csv', keys, rows.map((r) => keys.map((k) => r[k])));
});

/* ------------------------------ Autopilot ------------------------------ */

const AUTO_NUMBERS = {
  allocationPercent: [0.1, 100, 'Allocation %'], leverage: [1, 20, 'Leverage'],
  takeProfitPercent: [0.1, 100, 'Take profit %'], stopLossPercent: [0.1, 100, 'Stop loss %'],
  maxHoldHours: [0.25, 720, 'Max hold (hours)'], maxOpenTrades: [1, 20, 'Max open trades'], cooldownMinutes: [0, 10080, 'Cooldown (minutes)']
};

const autopilotView = async (trader, { withSignals = false } = {}) => {
  const a = trader.autoTrading || {};
  const [open, recent] = await Promise.all([
    MasterTrade.find({ traderId: trader.traderId, status: 'open' }).sort({ openedAt: -1 }).lean(),
    MasterTrade.find({ traderId: trader.traderId, status: 'closed', source: 'auto' }).sort({ closedAt: -1 }).limit(10).lean()
  ]);
  let signals = [];
  if (withSignals) {
    signals = await Promise.all((a.symbols || []).map(async (s) => {
      try {
        const r = await analyse(s, a);
        return { symbol: s, price: r.last, emaFast: r.fast, emaSlow: r.slow, rsi: Math.round(r.rsi * 10) / 10, signal: r.signal };
      } catch (err) {
        return { symbol: s, error: err.message };
      }
    }));
  }
  return {
    traderId: trader.traderId, username: trader.username, isActive: trader.isActive,
    config: {
      enabled: !!a.enabled, symbols: a.symbols || [], strategy: a.strategy, timeframe: a.timeframe,
      ...Object.fromEntries(Object.keys(AUTO_NUMBERS).map((k) => [k, a[k]]))
    },
    state: a.enabled ? a.state : 'off', lastRunAt: a.lastRunAt, nextRunAt: a.nextRunAt, lastError: a.lastError,
    log: (a.log || []).slice(-30).reverse(),
    open: open.map((m) => ({ ...m, id: m._id, unrealizedPercent: pnlPercentAt(m, m.markPrice || m.entryPrice) })),
    recent,
    performance: trader.performance,
    signals
  };
};

/** GET /traders/:traderId/autopilot?signals=1 */
export const getAutopilot = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  res.json({ success: true, data: await autopilotView(trader.toObject(), { withSignals: req.query.signals === '1' }) });
});

/** PUT /traders/:traderId/autopilot  { enabled?, symbols?, strategy?, timeframe?, allocationPercent?, ... } */
export const updateAutopilot = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  const b = req.body || {};
  const set = {};
  const errors = [];
  if (b.symbols !== undefined) {
    const list = (Array.isArray(b.symbols) ? b.symbols : String(b.symbols).split(/[\s,]+/)).filter(Boolean);
    const symbols = [...new Set(await Promise.all(list.map((s) => resolveSymbol(s))))];
    if (!list.length || symbols.includes(null)) errors.push('Symbols must be crypto pairs such as BTC/USDT, or markets from Tradable markets such as XAU/USD, US500, EUR/USD');
    else if (symbols.length > 15) errors.push('Use at most 15 symbols');
    else {
      // Every symbol must have live market data.
      const bad = [];
      for (const s of symbols) {
        // eslint-disable-next-line no-await-in-loop
        try { await analyse(s, { strategy: 'trend', timeframe: '1h' }); } catch { bad.push(s); }
      }
      if (bad.length) errors.push(`No live market data for ${bad.join(', ')}`);
      else set['autoTrading.symbols'] = symbols;
    }
  }
  if (b.strategy !== undefined) { if (['trend', 'reversal'].includes(b.strategy)) set['autoTrading.strategy'] = b.strategy; else errors.push('Strategy must be trend or reversal'); }
  if (b.timeframe !== undefined) { if (['5m', '15m', '1h', '4h'].includes(b.timeframe)) set['autoTrading.timeframe'] = b.timeframe; else errors.push('Timeframe must be 5m, 15m, 1h or 4h'); }
  for (const [k, [min, max, label]] of Object.entries(AUTO_NUMBERS)) {
    if (b[k] === undefined || b[k] === '') continue;
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n < min || n > max) errors.push(`${label} must be between ${min} and ${max}`);
    else set[`autoTrading.${k}`] = k === 'maxOpenTrades' ? Math.round(n) : n;
  }
  if (typeof b.enabled === 'boolean') {
    if (b.enabled && !trader.isActive) errors.push('Activate the trader before turning the autopilot on');
    set['autoTrading.enabled'] = b.enabled;
    set['autoTrading.state'] = b.enabled ? 'scanning' : 'off';
    if (b.enabled) set['autoTrading.nextRunAt'] = new Date();
  }
  if (errors.length) throw new HttpError(400, errors.join('. '));
  if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to update');
  const updated = await Trader.findByIdAndUpdate(trader._id, {
    $set: set,
    $push: { 'autoTrading.log': { $each: [{ at: new Date(), text: typeof b.enabled === 'boolean' ? `Autopilot turned ${b.enabled ? 'on' : 'off'} by admin` : 'Autopilot settings changed by admin' }], $slice: -60 } }
  }, { new: true, runValidators: true }).lean();
  // Turning it on runs the first pass straight away.
  if (b.enabled === true) await runTraderAutopilots({ traderId: trader.traderId, force: true }).catch(() => {});
  const fresh = await Trader.findById(trader._id).lean();
  res.json({ success: true, message: b.enabled === true ? 'Autopilot on' : b.enabled === false ? 'Autopilot off' : 'Autopilot settings saved', data: await autopilotView(fresh || updated) });
});

/** POST /traders/:traderId/autopilot/run — one pass now */
export const runAutopilotNow = handler(async (req, res) => {
  const trader = await findTrader(req.params.traderId);
  if (!trader.autoTrading?.enabled) throw new HttpError(400, 'Turn the autopilot on first');
  const r = await runTraderAutopilots({ traderId: trader.traderId, force: true });
  const actions = r.results[0]?.actions || [];
  const fresh = await Trader.findById(trader._id).lean();
  res.json({ success: true, message: actions.length ? actions.map((a) => a.text).join(' · ') : 'Checked the market: no trade to open or close right now', data: await autopilotView(fresh, { withSignals: true }) });
});

/**
 * POST /autopilot/all  { enabled: boolean }
 * Turns the autopilot on (or off) for every active trader. Traders that never had a
 * style get a fresh one; traders already configured keep their settings.
 */
export const setAutopilotForAll = handler(async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
  const enabled = req.body.enabled;
  const traders = await Trader.find({ isActive: true }).select('_id autoTrading.symbols autoTrading.lastRunAt autoTrading.enabled').lean();
  let changed = 0;
  for (const t of traders) {
    if (!!t.autoTrading?.enabled === enabled) continue;
    const set = enabled
      ? (t.autoTrading?.lastRunAt ? { 'autoTrading.enabled': true, 'autoTrading.state': 'scanning', 'autoTrading.nextRunAt': new Date() } : autopilotOnSet(randomAutopilotSettings(), await randomMarketMix()))
      : { 'autoTrading.enabled': false, 'autoTrading.state': 'off' };
    // eslint-disable-next-line no-await-in-loop
    await Trader.updateOne({ _id: t._id }, { $set: set, $push: { 'autoTrading.log': { $each: [{ at: new Date(), text: `Autopilot turned ${enabled ? 'on' : 'off'} for all traders by admin` }], $slice: -60 } } });
    changed += 1;
  }
  if (enabled && changed) runTraderAutopilots({ force: true }).catch(() => {});
  const on = await Trader.countDocuments({ isActive: true, 'autoTrading.enabled': true });
  res.json({ success: true, message: `Autopilot ${enabled ? 'on' : 'off'} for ${changed} trader${changed === 1 ? '' : 's'}. ${on} of ${traders.length} active traders are on autopilot.`, data: { changed, on, total: traders.length } });
});

/** GET /autopilot/summary */
export const autopilotSummary = handler(async (_req, res) => {
  const [total, on, inTrade] = await Promise.all([
    Trader.countDocuments({ isActive: true }),
    Trader.countDocuments({ isActive: true, 'autoTrading.enabled': true }),
    Trader.countDocuments({ isActive: true, 'autoTrading.enabled': true, 'autoTrading.state': 'in_trade' })
  ]);
  res.json({ success: true, data: { total, on, inTrade } });
});
