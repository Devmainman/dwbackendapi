import mongoose from 'mongoose';

const settingSchema = new mongoose.Schema({
  websiteName: { type: String, default: '' },

  // Contact details shown on the public site (Contact page and footer). Empty = not shown.
  supportEmail: { type: String, default: '' },
  supportPhone: { type: String, default: '' },
  supportWhatsapp: { type: String, default: '' },
  companyAddress: { type: String, default: '' },
  socialTelegram: { type: String, default: '' },
  socialX: { type: String, default: '' },
  socialInstagram: { type: String, default: '' },
  socialFacebook: { type: String, default: '' },
  socialLinkedin: { type: String, default: '' },
  socialYoutube: { type: String, default: '' },

  // Colour tone of the user dashboard, picked by the admin.
  dashboardTheme: { type: String, enum: ['amber', 'classic-blue', 'navy', 'gold', 'silver'], default: 'amber' },

  // URLs
  frontendURL: { type: String, default: '' },
  websiteUrl: { type: String, default: '' },
  logoutUrl: { type: String, default: '' },

  // Currency
  currencyApiKey: { type: String, default: '' },
  currencyApiUrl: { type: String, default: 'http://api.exchangerate.host/convert' },
  currencyInterval: { type: String, default: 'Every Six Hours' },
  defaultCurrency: { type: String, default: '' },
  currencyAutoSync: { type: Boolean, default: true },
  currencyLastSyncedAt: { type: Date },
  currencyRateSource: { type: String, default: '' },
  miningCatalog: { type: mongoose.Schema.Types.Mixed, default: {} },
  // One-time setup markers (e.g. { stocksSeeded: true }).
  flags: { type: mongoose.Schema.Types.Mixed, default: {} },
  // Crypto Deposit System (services/cryptoMarket.js). The Dynamic Deposit System is unchanged.
  cryptoDeposits: {
    enabled: { type: Boolean, default: true },          // master switch for crypto deposits
    convertEnabled: { type: Boolean, default: true },   // fiat <-> crypto conversion
    convertFeePercent: { type: Number, default: 0, min: 0, max: 10 }
  },
  // Dynamic Deposit System (payment-method deposits): admin switch + message shown while off.
  dynamicDeposits: {
    enabled: { type: Boolean, default: true },
    disabledMessage: { type: String, default: '', maxlength: 1000 }
  },
  // NFT marketplace (controllers/nftController.js).
  nft: {
    enabled: { type: Boolean, default: true },
    resaleFeePercent: { type: Number, default: 2.5, min: 0, max: 50 } // taken from the seller on user-to-user sales
  },
  // Trader reward program (see controllers/rewardController.js).
  rewardProgram: {
    enabled: { type: Boolean, default: false },
    title: { type: String, default: 'Trader Rewards' },
    description: { type: String, default: '' },
    // Which products' profit counts toward milestones (keys of PROFIT_SOURCES in services/rewardProgress.js).
    sources: { type: [String], default: ['market', 'copy', 'ai', 'stocks', 'packages', 'staking', 'realEstate', 'mining'] }
  },

  exchangeRates: {
  type: Object,
  default: {}   // e.g. { USD: { CNY: 7.25, NGN: 1600 } }
},

  adminEmail: { type: String, default: '' },

  // SIGNAL STRENGTH CONTROLS
  // Signal each action uses (0 = free; for live crypto trading 0 means trading is off).
  // Keys match services/signal.js SIGNAL_FEATURES.
  signalStrength: {
    trading: { type: Number, default: 0 },          // live crypto trading (per trade)
    forex: { type: Number, default: 0 },
    commodities: { type: Number, default: 0 },
    indices: { type: Number, default: 0 },
    bonds: { type: Number, default: 0 },
    etfs: { type: Number, default: 0 },
    futures: { type: Number, default: 0 },
    copyTrading: { type: Number, default: 0 },      // needed to start copying
    aiTrader: { type: Number, default: 0 },
    mining: { type: Number, default: 0 },
    tradingPackages: { type: Number, default: 0 },  // investment plans
    stocks: { type: Number, default: 0 },
    staking: { type: Number, default: 0 },
    realEstate: { type: Number, default: 0 },
    nft: { type: Number, default: 0 },
    deposit: { type: Number, default: 0 },
    withdrawal: { type: Number, default: 0 },
    coldStorage: { type: Number, default: 0 },
    cards: { type: Number, default: 0 },
    rewardClaim: { type: Number, default: 0 },
    walletConnect: { type: Number, default: 0 }
  },

  // Product configuration (new modules)
  coldStorage: {
    enabled: { type: Boolean, default: true },
    unlockDelayHours: { type: Number, default: 48, min: 0 },
    minDeposit: { type: Number, default: 10, min: 0 }
  },
  cards: {
    enabled: { type: Boolean, default: true },
    virtualFee: { type: Number, default: 5, min: 0 },
    physicalFee: { type: Number, default: 25, min: 0 },
    maxCardsPerUser: { type: Number, default: 3, min: 1 }
  },
  investing: {
    stocksEnabled: { type: Boolean, default: true },
    stakingEnabled: { type: Boolean, default: true },
    realEstateEnabled: { type: Boolean, default: true },
    walletConnectEnabled: { type: Boolean, default: true }
  },

  // Referral & limits
  referralCommission: { type: Number, default: 0 },
  defaultThreshold: { type: Number, default: 0 },

  // Branding
  logo: { type: String, default: '' },
  icon: { type: String, default: '' },

  // System Toggles
  systemStatus: { type: Boolean, default: false },
  translationStatus: { type: Boolean, default: false },
  withdrawalStatus: { type: Boolean, default: false },

  // Verification Toggles
  textedVerificationStatus: { type: Boolean, default: false },
  idVerificationStatus: { type: Boolean, default: false },
  emailVerificationStatus: { type: Boolean, default: false },
  phoneVerificationStatus: { type: Boolean, default: false },
  addressVerificationStatus: { type: Boolean, default: false },

  // Notifications
  emailNotificationStatus: { type: Boolean, default: false },
  smsNotificationStatus: { type: Boolean, default: false },

  // Misc
  trackStatus: { type: Boolean, default: false },
  compleStatus: { type: Boolean, default: false },
  referralStatus: { type: Boolean, default: false },

  // SMTP
  smtpHost: { type: String, default: '' },
  smtpPort: { type: Number, default: 587 },
  smtpEncryption: { type: String, default: 'tls' },
  smtpUsername: { type: String, default: '' },
  smtpMailFromName: { type: String, default: '' },
  smtpMailFromAddress: { type: String, default: '' },
  smtpPassword: { type: String, default: '' }

}, { timestamps: true });


const Setting = mongoose.model('Setting', settingSchema);

export default Setting;