// Dynamic Deposit System switch (bank transfer and other payment-method deposits).
// Like the Crypto Deposit System switch, the admin can turn it off and write the message users
// see when they pick it. It only affects deposits: upgrades, cards and other payments that use
// the same payment methods keep working.
import Setting from '../models/Setting.js';
import { handler } from '../services/productService.js';
import { HttpError } from '../utils/wallet.js';

export const DEFAULT_DISABLED_MESSAGE = 'This deposit method is currently unavailable. Please try again later or contact support.';

export async function dynamicDepositSettings() {
  const s = await Setting.findOne().select('dynamicDeposits').lean();
  const enabled = s?.dynamicDeposits?.enabled !== false;
  const message = (s?.dynamicDeposits?.disabledMessage || '').trim();
  return { enabled, disabledMessage: message, message: enabled ? '' : (message || DEFAULT_DISABLED_MESSAGE) };
}

/** Middleware for the deposit route: refuses with the admin's message while it is off. */
export const requireDynamicDeposits = async (req, res, next) => {
  try {
    const s = await dynamicDepositSettings();
    if (!s.enabled) return res.status(403).json({ success: false, code: 'DEPOSITS_OFF', message: s.message });
    return next();
  } catch (err) { return next(err); }
};

/** GET /api/payments/deposit-system (users) */
export const userDepositSystem = handler(async (_req, res) => {
  const s = await dynamicDepositSettings();
  res.json({ success: true, data: { enabled: s.enabled, message: s.message } });
});

/** GET /api/admin/payments/deposit-system */
export const adminGetDepositSystem = handler(async (_req, res) => {
  res.json({ success: true, data: { ...(await dynamicDepositSettings()), defaultMessage: DEFAULT_DISABLED_MESSAGE } });
});

/** PUT /api/admin/payments/deposit-system  { enabled?, disabledMessage? } */
export const adminUpdateDepositSystem = handler(async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (typeof b.enabled === 'boolean') set['dynamicDeposits.enabled'] = b.enabled;
  if (b.disabledMessage !== undefined) {
    const m = String(b.disabledMessage || '').trim();
    if (m.length > 1000) throw new HttpError(400, 'Keep the message under 1000 characters');
    set['dynamicDeposits.disabledMessage'] = m;
  }
  if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to update');
  await Setting.updateOne({}, { $set: set }, { upsert: true });
  const s = await dynamicDepositSettings();
  res.json({
    success: true,
    message: typeof b.enabled === 'boolean' ? `Dynamic Deposit System ${b.enabled ? 'enabled' : 'disabled'}` : 'Message saved',
    data: { ...s, defaultMessage: DEFAULT_DISABLED_MESSAGE }
  });
});
