// Text pages of the public site (About us, Refer a friend, Terms, Disclaimer, Privacy, Cookies),
// edited in Admin → Site pages. Body is Markdown. "{site}" is replaced by the website name.
// Each page starts with a draft (DEFAULT_PAGES) until the admin saves their own text.
import mongoose from 'mongoose';

const sitePageSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  summary: { type: String, trim: true, maxlength: 300, default: '' },
  body: { type: String, default: '', maxlength: 60000 },
  edited: { type: Boolean, default: false } // false = still the starter draft
}, { timestamps: true });

export const SITE_PAGE_SLUGS = ['about', 'refer', 'terms', 'disclaimer', 'privacy', 'cookies'];

export const DEFAULT_PAGES = {
  about: {
    title: 'About us',
    summary: 'Who we are and what we build.',
    body: `## What we do

{site} brings live prices, charts and market tools for crypto, stocks, ETFs, indices, commodities, bonds and currency pairs into one place, so you can follow the markets you care about without switching between apps.

## What we believe

- **Clarity first.** Prices, fees and terms are shown before you act, never after.
- **Live data.** Prices on {site} come from live market feeds, not estimates.
- **Your account, your control.** Every action on your account is reported to you, and you decide what happens next.

## Where we are going

We keep adding markets, tools and ways to follow them. If there is something you would like to see, the Contact page is the quickest way to tell us.`
  },
  refer: {
    title: 'Refer a friend',
    summary: 'Invite people you know and get a reward when they join.',
    body: `## How it works

1. Sign in and open **Referrals** to find your personal link.
2. Share it with friends, family or your followers.
3. When someone signs up with your link, the reward is added to your balance straight away.

## Good to know

- Your referrals and rewards are listed in the Referrals section of your account.
- Each person can only be referred once, and referring yourself is not allowed.
- {site} may change or end the programme at any time. Rewards already paid stay yours.`
  },
  terms: {
    title: 'Terms of service',
    summary: 'The rules for using {site}.',
    body: `These terms apply to everyone who uses {site}. By creating an account or using the site you agree to them. If you do not agree, please do not use {site}.

## 1. Your account
- You must be old enough to enter a legal contract where you live.
- The information you give us must be true and kept up to date.
- You are responsible for keeping your sign-in details private and for everything done with your account.

## 2. Using {site}
- Do not use {site} for anything unlawful, to mislead others or to interfere with the service.
- We may ask you to verify your identity and address before some features become available.
- We may limit, suspend or close an account that breaks these terms.

## 3. Prices, fees and market data
- Prices come from live market sources and can change at any moment.
- Fees and terms are shown before you confirm an action.
- Market data is provided as it is received; delays or errors from our sources can happen.

## 4. Risk
Trading and holding crypto, stocks and other market products carries risk, including the loss of the money you use. Please read our Disclaimer.

## 5. Changes
We may update these terms. If the changes are important we will tell you before they apply. Continuing to use {site} after that means you accept the new terms.

## 6. Contact
Questions about these terms can be sent through the Contact page.`
  },
  disclaimer: {
    title: 'Disclaimer',
    summary: 'Please read this before you use {site}.',
    body: `## Not advice
Nothing on {site} is financial, investment, legal or tax advice. Charts, prices, figures and articles are for information only. Decide for yourself, and ask a qualified adviser if you need advice.

## Market risk
Prices of crypto, stocks, ETFs, indices, commodities, bonds and currencies can move quickly and by large amounts. You can lose some or all of the money you use. Only use money you can afford to lose.

## Past figures
Past prices and past results do not show what will happen in the future.

## Data
We work to keep market data accurate and on time, but sources can be delayed or wrong. {site} is not responsible for decisions made on the basis of that data.

## Availability
Some products and features may not be available in every country.`
  },
  privacy: {
    title: 'Privacy policy',
    summary: 'What we collect, why, and the choices you have.',
    body: `This policy explains how {site} handles your personal information.

## What we collect
- **Account details:** name, email address, phone number, country and the currency you choose.
- **Verification details:** identity documents, address documents and photos you provide for checks.
- **Activity:** deposits, withdrawals, trades and other actions on your account.
- **Technical details:** device, browser and the pages you visit, used to keep your account secure.

## Why we use it
- To open and run your account.
- To verify who you are and prevent fraud.
- To send you notices about your account.
- To improve {site} and keep it secure.

## Sharing
We do not sell your personal information. We share it only with service providers who help us run {site} (for example hosting, email and SMS), and when the law requires it.

## Keeping it safe
Identity documents are stored privately and are only visible to authorised staff.

## Your choices
You can ask to see, correct or delete your personal information through the Contact page. Some records may have to be kept for legal reasons.

## Changes
We may update this policy and will show the date of the latest version on this page.`
  },
  cookies: {
    title: 'Cookies policy',
    summary: 'How {site} uses cookies and similar storage.',
    body: `## What cookies are
Cookies and similar browser storage are small pieces of information saved on your device when you visit a website.

## How we use them
- **Essential:** keeping you signed in and your account secure. {site} does not work without these.
- **Preferences:** remembering choices such as language, light or dark mode, and hidden balances.

## Your choices
You can clear or block cookies in your browser settings. Blocking essential cookies will stop you from signing in.

## Changes
If we start using other kinds of cookies, we will update this page first.`
  }
};

const SitePage = mongoose.models.SitePage || mongoose.model('SitePage', sitePageSchema);
export default SitePage;
