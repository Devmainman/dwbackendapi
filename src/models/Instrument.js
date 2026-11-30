// Tradable markets beyond crypto: forex, commodities, indices, bonds, ETFs and futures.
// Each row maps a symbol users see (e.g. "XAU/USD") to the Yahoo Finance symbol its live
// price comes from (e.g. "GC=F"). Admins add, switch off or remove rows in Admin → Markets;
// the starting set below is only inserted once, when the catalog is empty.
import mongoose from 'mongoose';

export const CATEGORIES = {
  forex: 'Forex',
  commodities: 'Commodities',
  indices: 'Indices',
  bonds: 'Bonds',
  etfs: 'ETFs',
  futures: 'Futures'
};

const instrumentSchema = new mongoose.Schema({
  symbol: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z0-9][A-Z0-9/._-]{1,19}$/ },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  category: { type: String, enum: Object.keys(CATEGORIES), required: true },
  source: { type: String, enum: ['yahoo'], default: 'yahoo' },
  sourceSymbol: { type: String, required: true, trim: true, maxlength: 30 },  // e.g. "GC=F", "^GSPC", "EURUSD=X"
  currency: { type: String, uppercase: true, default: 'USD' },              // currency the price is quoted in
  maxLeverage: { type: Number, min: 1, max: 100, default: 20 },
  enabled: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 }
}, { timestamps: true });

instrumentSchema.index({ category: 1, sortOrder: 1 });

const Instrument = mongoose.model('Instrument', instrumentSchema);
export default Instrument;

// symbol, name, category, Yahoo symbol, price currency, max leverage
const STARTING_SET = [
  ['EUR/USD', 'Euro / US Dollar', 'forex', 'EURUSD=X', 'USD', 50],
  ['GBP/USD', 'British Pound / US Dollar', 'forex', 'GBPUSD=X', 'USD', 50],
  ['USD/JPY', 'US Dollar / Japanese Yen', 'forex', 'JPY=X', 'JPY', 50],
  ['USD/CHF', 'US Dollar / Swiss Franc', 'forex', 'CHF=X', 'CHF', 50],
  ['AUD/USD', 'Australian Dollar / US Dollar', 'forex', 'AUDUSD=X', 'USD', 50],
  ['USD/CAD', 'US Dollar / Canadian Dollar', 'forex', 'CAD=X', 'CAD', 50],
  ['NZD/USD', 'New Zealand Dollar / US Dollar', 'forex', 'NZDUSD=X', 'USD', 50],
  ['EUR/GBP', 'Euro / British Pound', 'forex', 'EURGBP=X', 'GBP', 50],
  ['EUR/JPY', 'Euro / Japanese Yen', 'forex', 'EURJPY=X', 'JPY', 50],
  ['GBP/JPY', 'British Pound / Japanese Yen', 'forex', 'GBPJPY=X', 'JPY', 50],
  ['USD/ZAR', 'US Dollar / South African Rand', 'forex', 'ZAR=X', 'ZAR', 20],
  ['USD/NGN', 'US Dollar / Nigerian Naira', 'forex', 'NGN=X', 'NGN', 10],

  ['XAU/USD', 'Gold', 'commodities', 'GC=F', 'USD', 20],
  ['XAG/USD', 'Silver', 'commodities', 'SI=F', 'USD', 20],
  ['XPT/USD', 'Platinum', 'commodities', 'PL=F', 'USD', 20],
  ['WTI/USD', 'Crude Oil (WTI)', 'commodities', 'CL=F', 'USD', 20],
  ['BRENT/USD', 'Brent Crude Oil', 'commodities', 'BZ=F', 'USD', 20],
  ['NATGAS/USD', 'Natural Gas', 'commodities', 'NG=F', 'USD', 10],
  ['COPPER/USD', 'Copper', 'commodities', 'HG=F', 'USD', 20],
  ['CORN/USD', 'Corn', 'commodities', 'ZC=F', 'USD', 10],
  ['WHEAT/USD', 'Wheat', 'commodities', 'ZW=F', 'USD', 10],
  ['COFFEE/USD', 'Coffee', 'commodities', 'KC=F', 'USD', 10],

  ['US500', 'S&P 500', 'indices', '^GSPC', 'USD', 20],
  ['US100', 'Nasdaq 100', 'indices', '^NDX', 'USD', 20],
  ['US30', 'Dow Jones 30', 'indices', '^DJI', 'USD', 20],
  ['US2000', 'Russell 2000', 'indices', '^RUT', 'USD', 20],
  ['UK100', 'FTSE 100', 'indices', '^FTSE', 'GBP', 20],
  ['GER40', 'DAX 40', 'indices', '^GDAXI', 'EUR', 20],
  ['FRA40', 'CAC 40', 'indices', '^FCHI', 'EUR', 20],
  ['EU50', 'Euro Stoxx 50', 'indices', '^STOXX50E', 'EUR', 20],
  ['JP225', 'Nikkei 225', 'indices', '^N225', 'JPY', 20],
  ['HK50', 'Hang Seng', 'indices', '^HSI', 'HKD', 20],

  ['US2Y', 'US 2-Year Treasury Note', 'bonds', 'ZT=F', 'USD', 20],
  ['US5Y', 'US 5-Year Treasury Note', 'bonds', 'ZF=F', 'USD', 20],
  ['US10Y', 'US 10-Year Treasury Note', 'bonds', 'ZN=F', 'USD', 20],
  ['US30Y', 'US 30-Year Treasury Bond', 'bonds', 'ZB=F', 'USD', 20],
  ['TBILL', 'US Treasury Bills (0-3 month ETF)', 'bonds', 'BIL', 'USD', 5],
  ['TLT', 'US Treasury 20+ Year Bond ETF', 'bonds', 'TLT', 'USD', 5],

  ['SPY', 'SPDR S&P 500 ETF', 'etfs', 'SPY', 'USD', 5],
  ['QQQ', 'Invesco QQQ (Nasdaq 100)', 'etfs', 'QQQ', 'USD', 5],
  ['VOO', 'Vanguard S&P 500 ETF', 'etfs', 'VOO', 'USD', 5],
  ['VTI', 'Vanguard Total Stock Market ETF', 'etfs', 'VTI', 'USD', 5],
  ['IWM', 'iShares Russell 2000 ETF', 'etfs', 'IWM', 'USD', 5],
  ['DIA', 'SPDR Dow Jones ETF', 'etfs', 'DIA', 'USD', 5],
  ['GLD', 'SPDR Gold Shares', 'etfs', 'GLD', 'USD', 5],
  ['EEM', 'iShares Emerging Markets ETF', 'etfs', 'EEM', 'USD', 5],
  ['XLK', 'Technology Select Sector SPDR', 'etfs', 'XLK', 'USD', 5],
  ['ARKK', 'ARK Innovation ETF', 'etfs', 'ARKK', 'USD', 5],

  ['ES', 'E-mini S&P 500 Futures', 'futures', 'ES=F', 'USD', 20],
  ['NQ', 'E-mini Nasdaq 100 Futures', 'futures', 'NQ=F', 'USD', 20],
  ['YM', 'E-mini Dow Futures', 'futures', 'YM=F', 'USD', 20],
  ['RTY', 'E-mini Russell 2000 Futures', 'futures', 'RTY=F', 'USD', 20],
  ['6E', 'Euro FX Futures', 'futures', '6E=F', 'USD', 20],
  ['GC', 'Gold Futures', 'futures', 'GC=F', 'USD', 20],
  ['CL', 'Crude Oil Futures', 'futures', 'CL=F', 'USD', 20],
  ['BTCF', 'CME Bitcoin Futures', 'futures', 'BTC=F', 'USD', 10]
];

let ensured = false;
/** Inserts the starting set once, when no instruments exist yet. Admin changes are never overwritten. */
export async function ensureInstrumentCatalog() {
  if (ensured) return;
  if (!(await Instrument.estimatedDocumentCount())) {
    await Instrument.insertMany(STARTING_SET.map(([symbol, name, category, sourceSymbol, currency, maxLeverage], i) => ({
      symbol, name, category, sourceSymbol, currency, maxLeverage, sortOrder: i
    })), { ordered: false }).catch(() => {});
  }
  ensured = true;
}
