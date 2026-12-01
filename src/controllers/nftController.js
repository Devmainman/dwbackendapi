// NFT marketplace: users browse, buy, resell; admins list items, edit them, see every trade.
// User routes: /api/nfts      Admin routes: /api/admin/nfts
import path from 'path';
import fs from 'fs/promises';
import mongoose from 'mongoose';
import { NftItem, NftTrade } from '../models/Nft.js';
import User from '../models/User.js';
import Setting from '../models/Setting.js';
import { UPLOAD_ROOT } from '../config/paths.js';
import { round2, parseAmount } from '../utils/money.js';
import { withTransaction, debitUser, creditUser, recordTransaction, convertFromBase, HttpError } from '../utils/wallet.js';
import { handler, loadActiveUser, notify, paging, getSettings } from '../services/productService.js';
import { getBaseCurrency } from '../services/fx.js';
import { asString, escapeRegex } from '../utils/validation.js';

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const oid = (v) => (mongoose.isValidObjectId(v) ? v : null);

const nftSettings = async () => {
  const s = await getSettings();
  return { enabled: s.nft?.enabled !== false, resaleFeePercent: Number(s.nft?.resaleFeePercent ?? 2.5) };
};

/** An item as a user sees it, with prices in their currency. */
const view = (it, rate, me) => ({
  id: it._id,
  name: it.name,
  collection: it.collectionName,
  description: it.description,
  image: it.image,
  chain: it.chain,
  tokenId: it.tokenId,
  // What it costs right now: the platform price, or the owner's asking price on a resale.
  price: round2((it.status === 'available' ? it.price : it.salePrice || it.price) * rate),
  platformPrice: round2(it.price * rate),
  lastSalePrice: it.lastSalePrice != null ? round2(it.lastSalePrice * rate) : null,
  source: it.status === 'available' ? 'platform' : 'resale',
  forSale: it.status === 'available' || !!it.forSale,
  mine: !!(me && it.owner && String(it.owner) === String(me)),
  listedAt: it.listedAt,
  ownedSince: it.ownedSince,
  sales: it.sales || 0
});

/* ================================ users ================================ */

/** GET /api/nfts?search=&collection=&sort=  — everything for sale (platform + other users' resales). */
export const marketList = handler(async (req, res) => {
  const cfg = await nftSettings();
  const user = await User.findById(req.user.id).select('currency').lean();
  const { rate } = await convertFromBase(1, user.currency);
  const q = { $or: [{ status: 'available' }, { status: 'owned', forSale: true, owner: { $ne: user._id } }] };
  const search = asString(req.query.search, 60);
  if (search) q.$and = [{ $or: [{ name: new RegExp(escapeRegex(search), 'i') }, { collectionName: new RegExp(escapeRegex(search), 'i') }] }];
  const collection = asString(req.query.collection, 80);
  if (collection) q.collectionName = collection;
  const items = await NftItem.find(q).sort({ createdAt: -1 }).limit(200).lean();
  let list = items.map((it) => view(it, rate, user._id));
  if (req.query.sort === 'price_asc') list.sort((a, b) => a.price - b.price);
  if (req.query.sort === 'price_desc') list.sort((a, b) => b.price - a.price);
  const collections = await NftItem.distinct('collectionName', { status: { $ne: 'hidden' } });
  res.json({ success: true, data: { enabled: cfg.enabled, currency: user.currency, resaleFeePercent: cfg.resaleFeePercent, items: list, collections: collections.sort() } });
});

/** GET /api/nfts/mine — the user's NFTs. */
export const myNfts = handler(async (req, res) => {
  const user = await User.findById(req.user.id).select('currency').lean();
  const { rate } = await convertFromBase(1, user.currency);
  const items = await NftItem.find({ owner: user._id, status: 'owned' }).sort({ ownedSince: -1 }).lean();
  // What each one cost the user: their latest purchase of it.
  const buys = await NftTrade.find({ buyer: user._id, item: { $in: items.map((i) => i._id) } }).sort({ createdAt: -1 }).lean();
  const paid = new Map();
  for (const b of buys) if (!paid.has(String(b.item))) paid.set(String(b.item), { amount: b.buyerPaid, currency: b.buyerCurrency });
  res.json({
    success: true,
    data: {
      currency: user.currency,
      items: items.map((it) => ({ ...view(it, rate, user._id), salePrice: it.salePrice ? round2(it.salePrice * rate) : null, paid: paid.get(String(it._id)) || null })),
      value: round2(items.reduce((s, it) => s + (it.lastSalePrice ?? it.price) * rate, 0))
    }
  });
});

/** GET /api/nfts/activity — the user's NFT purchases and sales. */
export const myActivity = handler(async (req, res) => {
  const me = req.user.id;
  const rows = await NftTrade.find({ $or: [{ buyer: me }, { seller: me }] }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({
    success: true,
    data: rows.map((t) => {
      const bought = String(t.buyer) === String(me);
      return {
        id: t._id, side: bought ? 'buy' : 'sell', name: t.itemName, collection: t.collectionName, image: t.image,
        amount: bought ? t.buyerPaid : t.sellerReceived, currency: bought ? t.buyerCurrency : t.sellerCurrency,
        from: bought ? (t.seller ? 'another user' : 'the marketplace') : 'another user', at: t.createdAt
      };
    })
  });
});

/** GET /api/nfts/:id */
export const getNft = handler(async (req, res) => {
  const id = oid(req.params.id);
  const it = id && await NftItem.findOne({ _id: id, status: { $ne: 'hidden' } }).lean();
  if (!it) throw new HttpError(404, 'NFT not found');
  const user = await User.findById(req.user.id).select('currency').lean();
  const { rate } = await convertFromBase(1, user.currency);
  const history = await NftTrade.find({ item: it._id }).sort({ createdAt: -1 }).limit(20).lean();
  res.json({
    success: true,
    data: {
      currency: user.currency,
      item: view(it, rate, user._id),
      history: history.map((t) => ({ price: round2(t.price * rate), kind: t.kind, at: t.createdAt }))
    }
  });
});

/** POST /api/nfts/:id/buy — from the platform or from another user's resale listing. */
export const buyNft = handler(async (req, res) => {
  const cfg = await nftSettings();
  if (!cfg.enabled) throw new HttpError(403, 'The NFT marketplace is closed right now');
  const id = oid(req.params.id);
  if (!id) throw new HttpError(404, 'NFT not found');
  const buyer = await loadActiveUser(req.user.id);
  const [base, { rate }] = await Promise.all([getBaseCurrency(), convertFromBase(1, buyer.currency)]);

  const result = await withTransaction(async (session) => {
    const before = await NftItem.findById(id).session(session);
    if (!before || before.status === 'hidden') throw new HttpError(404, 'NFT not found');
    if (before.owner && String(before.owner) === String(buyer._id)) throw new HttpError(400, 'You already own this NFT');
    const resale = before.status === 'owned';
    if (resale && !before.forSale) throw new HttpError(400, 'This NFT is no longer for sale');
    const priceBase = resale ? before.salePrice : before.price;
    // Claim the item only if it is still exactly as the buyer saw it (no double sales).
    const claimed = await NftItem.findOneAndUpdate(
      resale ? { _id: id, status: 'owned', forSale: true, owner: before.owner, salePrice: before.salePrice } : { _id: id, status: 'available', price: before.price },
      { $set: { status: 'owned', owner: buyer._id, ownedSince: new Date(), forSale: false, salePrice: null, listedAt: null, lastSalePrice: priceBase }, $inc: { sales: 1 } },
      { new: true, session }
    );
    if (!claimed) throw new HttpError(409, 'Someone else just bought this NFT');

    const pay = round2(priceBase * rate);
    await debitUser(buyer._id, pay, { session });
    await recordTransaction({
      userId: buyer._id, amount: pay, currency: buyer.currency, type: 'nft',
      metadata: { action: 'buy', side: 'buy', nft: claimed.name, collection: claimed.collectionName, nftId: claimed._id, from: resale ? 'user' : 'platform' },
      session, prefix: 'NFT'
    });

    let fee = 0;
    let sellerGot = null;
    let seller = null;
    if (resale) {
      fee = round2(priceBase * (cfg.resaleFeePercent / 100));
      const net = round2(priceBase - fee);
      seller = await User.findById(before.owner).select('currency').session(session).lean();
      if (net > 0) {
        const updated = await creditUser(before.owner, net, { session, currency: base });
        sellerGot = { amount: round2(net * (await convertFromBase(1, seller?.currency || base)).rate), currency: updated.currency };
        await recordTransaction({
          userId: before.owner, amount: sellerGot.amount, currency: sellerGot.currency, type: 'nft',
          metadata: { action: 'sell', side: 'sell', direction: 'in', nft: claimed.name, collection: claimed.collectionName, nftId: claimed._id, fee: round2(fee * (await convertFromBase(1, sellerGot.currency)).rate) },
          session, prefix: 'NFT'
        });
      }
    }
    const [trade] = await NftTrade.create([{
      item: claimed._id, itemName: claimed.name, collectionName: claimed.collectionName, image: claimed.image,
      kind: resale ? 'resale' : 'primary', buyer: buyer._id, seller: resale ? before.owner : null,
      price: priceBase, fee, baseCurrency: base, buyerPaid: pay, buyerCurrency: buyer.currency,
      sellerReceived: sellerGot?.amount ?? null, sellerCurrency: sellerGot?.currency ?? null
    }], { session });
    return { claimed, trade, pay, resale, sellerId: before.owner, sellerGot };
  });

  if (result.resale && result.sellerGot) {
    Promise.resolve(notify(result.sellerId, {
      type: 'nft',
      title: 'Your NFT sold',
      content: `${result.claimed.name} sold for ${result.sellerGot.amount} ${result.sellerGot.currency} (after the platform fee).`,
      link: '/nfts?tab=activity'
    })).catch(() => {});
  }
  Promise.resolve(notify(buyer._id, {
    type: 'nft',
    title: 'NFT purchased',
    content: `You bought ${result.claimed.name} (${result.claimed.collectionName}) for ${result.pay} ${buyer.currency}. It's in My NFTs.`,
    link: '/nfts?tab=mine'
  })).catch(() => {});
  res.status(201).json({ success: true, message: `You bought ${result.claimed.name}`, data: { id: result.claimed._id, paid: result.pay, currency: buyer.currency } });
});

/** POST /api/nfts/:id/sell { price } — list one of your NFTs for other users to buy (price in your currency). */
export const listForSale = handler(async (req, res) => {
  const cfg = await nftSettings();
  if (!cfg.enabled) throw new HttpError(403, 'The NFT marketplace is closed right now');
  const id = oid(req.params.id);
  const price = parseAmount(req.body.price);
  if (price === null) throw new HttpError(400, 'Enter your asking price');
  const user = await loadActiveUser(req.user.id);
  const { rate } = await convertFromBase(1, user.currency);
  const priceBase = round2(price / rate);
  if (!(priceBase >= 0.01)) throw new HttpError(400, 'Asking price is too low');
  const it = id && await NftItem.findOneAndUpdate(
    { _id: id, owner: user._id, status: 'owned' },
    { $set: { forSale: true, salePrice: priceBase, listedAt: new Date() } },
    { new: true }
  );
  if (!it) throw new HttpError(404, 'You do not own this NFT');
  const fee = round2(price * (cfg.resaleFeePercent / 100));
  const listed = `${it.name} is listed for ${round2(price)} ${user.currency}. You get ${round2(price - fee)} ${user.currency} when it sells.`;
  Promise.resolve(notify(user._id, { type: 'nft', title: 'NFT listed for sale', content: listed, link: '/nfts?tab=mine' })).catch(() => {});
  res.json({ success: true, message: listed });
});

/** POST /api/nfts/:id/unlist */
export const unlist = handler(async (req, res) => {
  const id = oid(req.params.id);
  const it = id && await NftItem.findOneAndUpdate(
    { _id: id, owner: req.user.id, status: 'owned', forSale: true },
    { $set: { forSale: false, salePrice: null, listedAt: null } },
    { new: true }
  );
  if (!it) throw new HttpError(404, 'This NFT is not listed');
  Promise.resolve(notify(req.user.id, { type: 'nft', title: 'NFT listing removed', content: `${it.name} is no longer for sale.`, link: '/nfts?tab=mine' })).catch(() => {});
  res.json({ success: true, message: `${it.name} is no longer for sale` });
});

/* ================================ admin ================================ */

async function storeImage(file) {
  const ext = IMAGE_TYPES[file.mimetype];
  if (!ext) throw new HttpError(400, 'Image must be a PNG, JPG, WebP or GIF');
  if (file.size > 5 * 1024 * 1024) throw new HttpError(400, 'Image must be 5 MB or smaller');
  const dir = path.join(UPLOAD_ROOT, 'nfts');
  await fs.mkdir(dir, { recursive: true });
  const name = `nft-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;
  await file.mv(path.join(dir, name));
  return `/uploads/nfts/${name}`;
}

const cleanItem = async (body = {}, files = {}, partial = false) => {
  const out = {};
  const text = (k, label, max, required) => {
    if (body[k] === undefined && partial) return;
    const v = String(body[k] ?? '').trim();
    if (required && !v) throw new HttpError(400, `${label} is required`);
    out[k] = v.slice(0, max);
  };
  text('name', 'Name', 100, true);
  text('collectionName', 'Collection', 80, true);
  text('description', 'Description', 2000, false);
  text('chain', 'Chain', 30, false);
  text('tokenId', 'Token ID', 80, false);
  if (body.price !== undefined || !partial) {
    const p = parseAmount(body.price);
    if (p === null) throw new HttpError(400, 'Price must be a positive number');
    out.price = round2(p);
  }
  if (files.image) out.image = await storeImage(files.image);
  else if (body.image !== undefined) {
    const u = String(body.image || '').trim();
    if (u && !/^https:\/\/\S+$|^\/uploads\/\S+$/.test(u)) throw new HttpError(400, 'Image must be an uploaded file or an https:// link');
    if (u) out.image = u.slice(0, 600);
  }
  if (!partial && !out.image) throw new HttpError(400, 'Add an image (upload a file or paste an https:// link)');
  if (body.hidden !== undefined) out.hidden = body.hidden === true || body.hidden === 'true';
  return out;
};

const adminView = (it, base) => ({
  ...it,
  baseCurrency: base,
  owner: it.owner ? { id: it.owner._id, name: [it.owner.firstName, it.owner.lastName].filter(Boolean).join(' ') || it.owner.email, email: it.owner.email } : null
});

/** GET /api/admin/nfts?status=&search=&page= */
export const adminList = handler(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 24);
  const q = {};
  if (['available', 'owned', 'hidden'].includes(req.query.status)) q.status = req.query.status;
  if (req.query.status === 'resale') Object.assign(q, { status: 'owned', forSale: true });
  const search = asString(req.query.search, 60);
  if (search) q.$or = [{ name: new RegExp(escapeRegex(search), 'i') }, { collectionName: new RegExp(escapeRegex(search), 'i') }];
  const [rows, total, base, counts, volume, cfg] = await Promise.all([
    NftItem.find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('owner', 'firstName lastName email').lean(),
    NftItem.countDocuments(q),
    getBaseCurrency(),
    NftItem.aggregate([{ $group: { _id: '$status', n: { $sum: 1 }, resale: { $sum: { $cond: ['$forSale', 1, 0] } } } }]),
    NftTrade.aggregate([{ $group: { _id: null, volume: { $sum: '$price' }, fees: { $sum: '$fee' }, trades: { $sum: 1 } } }]),
    nftSettings()
  ]);
  const by = Object.fromEntries(counts.map((c) => [c._id, c]));
  res.json({
    success: true,
    data: {
      items: rows.map((r) => adminView(r, base)), total, page, limit, baseCurrency: base, settings: cfg,
      stats: {
        available: by.available?.n || 0, owned: by.owned?.n || 0, hidden: by.hidden?.n || 0, onResale: by.owned?.resale || 0,
        trades: volume[0]?.trades || 0, volume: round2(volume[0]?.volume || 0), fees: round2(volume[0]?.fees || 0)
      }
    }
  });
});

/** POST /api/admin/nfts (multipart with `image`, or JSON with an image link) */
export const adminCreate = handler(async (req, res) => {
  const data = await cleanItem(req.body, req.files || {});
  const { hidden, ...rest } = data;
  const it = await NftItem.create({ ...rest, status: hidden ? 'hidden' : 'available', createdBy: req.user.id });
  res.status(201).json({ success: true, message: `${it.name} listed`, data: it });
});

/** PATCH /api/admin/nfts/:id — edit details; hide/show. Owned items keep their owner. */
export const adminUpdate = handler(async (req, res) => {
  const it = oid(req.params.id) && await NftItem.findById(req.params.id);
  if (!it) throw new HttpError(404, 'NFT not found');
  const { hidden, ...data } = await cleanItem(req.body, req.files || {}, true);
  if (hidden !== undefined) {
    if (it.owner) throw new HttpError(400, 'This NFT belongs to a user, so it can’t be hidden');
    data.status = hidden ? 'hidden' : 'available';
  }
  it.set(data);
  await it.save();
  res.json({ success: true, message: `${it.name} updated`, data: it });
});

/** DELETE /api/admin/nfts/:id — only while no user owns it. */
export const adminDelete = handler(async (req, res) => {
  const it = oid(req.params.id) && await NftItem.findById(req.params.id);
  if (!it) throw new HttpError(404, 'NFT not found');
  if (it.owner) throw new HttpError(400, `${it.name} belongs to a user and can’t be deleted`);
  await it.deleteOne();
  res.json({ success: true, message: `${it.name} deleted` });
});

/** GET /api/admin/nfts/transactions?page=&search= */
export const adminTrades = handler(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 25);
  const q = {};
  if (['primary', 'resale'].includes(req.query.kind)) q.kind = req.query.kind;
  const search = asString(req.query.search, 60);
  if (search) q.$or = [{ itemName: new RegExp(escapeRegex(search), 'i') }, { collectionName: new RegExp(escapeRegex(search), 'i') }];
  const [rows, total, base] = await Promise.all([
    NftTrade.find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('buyer', 'firstName lastName email').populate('seller', 'firstName lastName email').lean(),
    NftTrade.countDocuments(q),
    getBaseCurrency()
  ]);
  const who = (u) => (u ? { id: u._id, name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email, email: u.email } : null);
  res.json({ success: true, data: { items: rows.map((t) => ({ ...t, buyer: who(t.buyer), seller: who(t.seller) })), total, page, limit, baseCurrency: base } });
});

/** PUT /api/admin/nfts/settings { enabled, resaleFeePercent } */
export const adminSettings = handler(async (req, res) => {
  const set = {};
  if (req.body.enabled !== undefined) set['nft.enabled'] = req.body.enabled === true || req.body.enabled === 'true';
  if (req.body.resaleFeePercent !== undefined) {
    const f = Number(req.body.resaleFeePercent);
    if (!(f >= 0 && f <= 50)) throw new HttpError(400, 'Resale fee must be between 0% and 50%');
    set['nft.resaleFeePercent'] = round2(f);
  }
  await Setting.findOneAndUpdate({}, { $set: set }, { upsert: true });
  res.json({ success: true, message: 'NFT settings saved', data: await nftSettings() });
});
