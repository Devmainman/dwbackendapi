// utils/initBasicPackage.js
// The default package: what every user without a purchased package is on ("Basic" out of the
// box). It is marked with isDefault, so the admin can rename it and the app shows the new name.
// Its threshold is the one balance limit for those users (the old Site Settings "Default max.
// threshold" is copied onto it once and no longer used separately).
import Package from '../models/Package.js';
import Setting from '../models/Setting.js';

let cachedName = 'Basic';
/** Last known name of the default package (for code that can't wait for the database). */
export const defaultPackageNameSync = () => cachedName;

let unified = false;
async function unifyThreshold(basic) {
  if (unified) return;
  const s = await Setting.findOne().select('defaultThreshold flags').lean();
  if (!s?.flags?.thresholdUnified) {
    // Users without a package were limited by Site Settings; keep that limit on the package.
    if (Number(s?.defaultThreshold) > 0 && Number(basic.threshold) !== Number(s.defaultThreshold)) {
      basic.threshold = Number(s.defaultThreshold);
      await basic.save();
    }
    await Setting.updateOne({}, { $set: { 'flags.thresholdUnified': true } }, { upsert: true });
  }
  unified = true;
}

export const getOrCreateBasicPackage = async () => {
  let basic = await Package.findOne({ isDefault: true });
  if (!basic) {
    basic = await Package.findOne({ name: 'Basic' });
    if (basic) {
      basic.isDefault = true;
      await basic.save();
    }
  }
  if (!basic) {
    const setting = await Setting.findOne().lean();
    basic = await Package.create({
      name: 'Basic',
      isDefault: true,
      amount: 0,
      threshold: setting?.defaultThreshold || 0,
      requiredSignal: 100,
      benefits: ['Free access'],
      status: 'Active',
      icon: ''
    });
  }
  await unifyThreshold(basic).catch((e) => console.warn('[packages] threshold unify:', e.message));
  cachedName = basic.name || 'Basic';
  return basic;
};

/** Name of the default package, e.g. "Basic" (or whatever the admin renamed it to). */
export const defaultPackageName = async () => (await getOrCreateBasicPackage()).name || 'Basic';
