// Signal strength: each user has a signal strength from 0% to 100% (User.tradingSignalStrength,
// raised by signal packages). The admin sets how much each product uses per action in
// Site Settings → Signal strength (Setting.signalStrength). 0 means the action is free.
//
// requireSignal(feature) is route middleware: it refuses the request up front when the user
// doesn't have enough, and takes the signal only after the action succeeded (2xx), so a failed
// purchase or trade never costs signal.
import Setting from '../models/Setting.js';
import User from '../models/User.js';
import { HttpError } from '../utils/wallet.js';

/** Every product that can use signal: key -> label (shown in the admin and in messages). */
export const SIGNAL_FEATURES = {
  trading: 'Live crypto trading',
  forex: 'Forex',
  commodities: 'Commodities',
  indices: 'Indices',
  bonds: 'Bonds & T-bills',
  etfs: 'ETFs',
  futures: 'Futures',
  copyTrading: 'Copy trading',
  aiTrader: 'AI Smart Trader',
  mining: 'Mining',
  tradingPackages: 'Investment plans',
  stocks: 'Stocks',
  staking: 'Staking',
  realEstate: 'Real estate',
  nft: 'NFTs',
  deposit: 'Deposits',
  withdrawal: 'Withdrawals',
  coldStorage: 'Cold storage',
  cards: 'Cards',
  rewardClaim: 'Reward claims',
  walletConnect: 'Connect wallet'
};

let cache = { at: 0, costs: null };
export const clearSignalCache = () => { cache = { at: 0, costs: null }; };

/** Signal used by one action of `feature` (0 = free). Cached for 30 seconds. */
export async function signalCost(feature) {
  if (!cache.costs || Date.now() - cache.at > 30000) {
    const s = await Setting.findOne().select('signalStrength').lean();
    cache = { at: Date.now(), costs: s?.signalStrength || {} };
  }
  const n = Number(cache.costs[feature]);
  return Number.isFinite(n) && n > 0 ? Math.min(100, n) : 0;
}

const notEnough = (label, cost, have) => new HttpError(400,
  `Not enough signal strength for ${label}. It needs ${cost}% and you have ${Math.round((have || 0) * 100) / 100}%. Raise it in Signal packages.`);

/** Takes `cost` signal from the user (optionally inside a transaction). Throws if they don't have it. */
export async function consumeSignal(userId, feature, { session, cost } = {}) {
  const need = cost ?? await signalCost(feature);
  if (!(need > 0)) return 0;
  const ok = await User.updateOne(
    { _id: userId, tradingSignalStrength: { $gte: need } },
    { $inc: { tradingSignalStrength: -need }, $set: { tradingSignalUpdatedAt: new Date() } },
    { session }
  );
  if (ok.modifiedCount !== 1) {
    const u = await User.findById(userId).select('tradingSignalStrength').session(session || null).lean();
    throw notEnough(SIGNAL_FEATURES[feature] || feature, need, u?.tradingSignalStrength);
  }
  return need;
}

/** Route middleware (after authenticate). */
export const requireSignal = (feature) => async (req, res, next) => {
  try {
    const cost = await signalCost(feature);
    if (!(cost > 0)) return next();
    const u = await User.findById(req.user.id).select('tradingSignalStrength').lean();
    if ((u?.tradingSignalStrength || 0) < cost) {
      const err = notEnough(SIGNAL_FEATURES[feature] || feature, cost, u?.tradingSignalStrength);
      return res.status(400).json({ success: false, message: err.message, code: 'SIGNAL_TOO_LOW', required: cost });
    }
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        User.updateOne(
          { _id: req.user.id },
          [{ $set: { tradingSignalStrength: { $max: [0, { $subtract: [{ $ifNull: ['$tradingSignalStrength', 0] }, cost] }] }, tradingSignalUpdatedAt: '$$NOW' } }]
        ).catch((e) => console.error('Signal deduction failed:', e.message));
      }
    });
    return next();
  } catch (err) {
    return next(err);
  }
};
