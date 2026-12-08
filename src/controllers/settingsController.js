// Admin → Site Settings (GET/POST /api/admin/settings, POST /api/admin/settings/test-email).
// Only the fields that page edits are accepted; everything else in the Setting document
// (crypto, rewards, cards, exchange rates, mining catalog...) is managed by its own page
// and is never touched here.
import path from 'path';
import fs from 'fs/promises';
import Setting from '../models/Setting.js';
import { UPLOAD_ROOT } from '../config/paths.js';
import { sendMail, MailNotConfigured } from '../services/mailer.js';

const STRINGS = ['websiteName', 'frontendURL', 'logoutUrl', 'smtpHost', 'smtpUsername', 'smtpMailFromName', 'smtpMailFromAddress',
  'supportEmail', 'supportPhone', 'supportWhatsapp', 'companyAddress'];
// Social links on the public site: full https:// links, or empty.
const SOCIALS = ['socialTelegram', 'socialX', 'socialInstagram', 'socialFacebook', 'socialLinkedin', 'socialYoutube'];
import { SIGNAL_FEATURES, clearSignalCache } from '../services/signal.js';
const SIGNAL_KEYS = Object.keys(SIGNAL_FEATURES);
// Same set the global upload filter in app.js allows (no SVG: it can carry scripts).
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico' };
const EXT_TYPES = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif', svg: 'svg', ico: 'ico' };
// SVG can carry scripts: only plain drawings are accepted.
const unsafeSvg = (buf) => /<script|<foreignObject|<iframe|<embed|<object|\son[a-z]+\s*=|javascript:|<!ENTITY|<use[^>]+href\s*=\s*["']https?:/i.test(String(buf || ''));
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class BadInput extends Error {}

const getDoc = async () => (await Setting.findOne()) || Setting.create({});

/** The settings as the admin page sees them: the SMTP password is never sent back. */
const forAdmin = (doc) => {
  const s = doc.toObject ? doc.toObject() : { ...doc };
  const hasSmtpPassword = !!s.smtpPassword;
  delete s.smtpPassword;
  return { ...s, hasSmtpPassword, signalFeatures: SIGNAL_FEATURES };
};

const num = (v, label, { min = 0, max = Infinity, int = false } = {}) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
    throw new BadInput(`${label} must be a number${max < Infinity ? ` between ${min} and ${max}` : ` of at least ${min}`}`);
  }
  return n;
};

const url = (v, label) => {
  const s = String(v || '').trim();
  if (!s) return '';
  if (s.startsWith('/')) return s.slice(0, 500); // relative path, e.g. "/auth"
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error();
    return s.slice(0, 500);
  } catch {
    throw new BadInput(`${label} must be a full link starting with https:// (or a path starting with /)`);
  }
};

async function storeImage(file, name) {
  const ext = IMAGE_TYPES[file.mimetype] || EXT_TYPES[String(file.name || '').split('.').pop().toLowerCase()];
  if (!ext) throw new BadInput(`${name === 'logo' ? 'Logo' : 'Icon'} must be a PNG, JPG, WebP, GIF, SVG or ICO image`);
  if (ext === 'svg' && unsafeSvg(file.data)) throw new BadInput('This SVG contains scripts or links and can’t be used. Export it as a plain SVG or PNG.');
  if (file.size > MAX_IMAGE_BYTES) throw new BadInput(`${name === 'logo' ? 'Logo' : 'Icon'} must be 2 MB or smaller`);
  const dir = path.join(UPLOAD_ROOT, 'branding');
  await fs.mkdir(dir, { recursive: true });
  const filename = `${name}-${Date.now()}.${ext}`;
  await file.mv(path.join(dir, filename)); // goes to Blob storage on Vercel (services/storage.js)
  return `/uploads/branding/${filename}`;
}

/** Turns the request into a $set for exactly the fields this page owns. */
async function buildUpdate(body = {}, files = {}) {
  const set = {};
  for (const k of STRINGS) {
    if (body[k] !== undefined) set[k] = String(body[k] ?? '').trim().slice(0, 300);
  }
  if (body.frontendURL !== undefined) set.frontendURL = url(body.frontendURL, 'Frontend URL');
  if (body.logoutUrl !== undefined) set.logoutUrl = url(body.logoutUrl, 'Logout URL');
  if (set.smtpMailFromAddress && !EMAIL_RX.test(set.smtpMailFromAddress)) throw new BadInput('Mail from address must be a valid email');
  if (set.supportEmail && !EMAIL_RX.test(set.supportEmail)) throw new BadInput('Support email must be a valid email');
  if (body.companyAddress !== undefined) set.companyAddress = String(body.companyAddress ?? '').trim().slice(0, 600);
  for (const k of SOCIALS) if (body[k] !== undefined) set[k] = url(body[k], 'Social link');

  if (body.referralCommission !== undefined) set.referralCommission = num(body.referralCommission, 'Referral commission');
  if (body.smtpPort !== undefined && body.smtpPort !== '') set.smtpPort = num(body.smtpPort, 'SMTP port', { min: 1, max: 65535, int: true });
  if (body.smtpEncryption !== undefined) {
    if (!['tls', 'ssl', 'none'].includes(body.smtpEncryption)) throw new BadInput('SMTP encryption must be TLS, SSL or None');
    set.smtpEncryption = body.smtpEncryption;
  }
  // Blank password field = keep the saved one.
  if (typeof body.smtpPassword === 'string' && body.smtpPassword !== '') set.smtpPassword = body.smtpPassword.slice(0, 300);
  if (body.clearSmtpPassword === true || body.clearSmtpPassword === 'true') set.smtpPassword = '';

  let signal = body.signalStrength;
  if (typeof signal === 'string') {
    try { signal = JSON.parse(signal); } catch { throw new BadInput('Signal strength is not valid'); }
  }
  if (signal && typeof signal === 'object') {
    for (const k of SIGNAL_KEYS) {
      if (signal[k] !== undefined) set[`signalStrength.${k}`] = num(signal[k], 'Signal strength', { min: 0, max: 100 });
    }
  }

  if (files.logo) set.logo = await storeImage(files.logo, 'logo');
  if (files.icon) set.icon = await storeImage(files.icon, 'icon');
  if (body.removeLogo === true || body.removeLogo === 'true') set.logo = '';
  if (body.removeIcon === true || body.removeIcon === 'true') set.icon = '';
  return set;
}

export const getSettings = async (req, res) => {
  try {
    res.json({ success: true, settings: forAdmin(await getDoc()) });
  } catch (err) {
    console.error('Get Settings Error:', err);
    res.status(500).json({ success: false, message: 'Could not load settings' });
  }
};

export const saveSettings = async (req, res) => {
  try {
    const set = await buildUpdate(req.body, req.files || {});
    await getDoc();
    if (Object.keys(set).some((k) => k.startsWith('signalStrength.'))) clearSignalCache();
    const doc = Object.keys(set).length
      ? await Setting.findOneAndUpdate({}, { $set: set }, { new: true, runValidators: true })
      : await Setting.findOne();
    res.json({ success: true, settings: forAdmin(doc), message: 'Settings saved' });
  } catch (err) {
    if (err instanceof BadInput) return res.status(400).json({ success: false, message: err.message });
    console.error('Save Settings Error:', err);
    // Storage problems (e.g. no Blob store on Vercel) say what is wrong instead of a generic error.
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : `Could not save settings: ${String(err.message || err).slice(0, 160)}` });
  }
};

/** Sends a test email with the saved SMTP settings so the admin can check them. */
export const sendTestEmail = async (req, res) => {
  const to = String(req.body?.to || '').trim();
  if (!EMAIL_RX.test(to)) return res.status(400).json({ success: false, message: 'Enter a valid email address' });
  try {
    const s = await Setting.findOne().select('websiteName').lean();
    const site = s?.websiteName || 'Your site';
    await sendMail({
      to,
      subject: `${site}: test email`,
      text: `This is a test email from ${site}. Your email settings work.`,
      html: `<p>This is a test email from <strong>${site.replace(/[<>&]/g, '')}</strong>.</p><p>Your email settings work.</p>`
    });
    res.json({ success: true, message: `Test email sent to ${to}` });
  } catch (err) {
    if (err instanceof MailNotConfigured) {
      return res.status(400).json({ success: false, message: 'Email is not set up yet: save an SMTP host, password and mail-from address first' });
    }
    // SMTP errors (bad login, wrong port...) are what the admin needs to see to fix it.
    res.status(400).json({ success: false, message: `Could not send: ${String(err.message || err).slice(0, 200)}` });
  }
};
