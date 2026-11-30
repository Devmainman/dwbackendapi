// NFT marketplace (inside the platform, not on-chain).
// The admin lists items; a user buys one from the platform, owns it, and can put it up for
// resale at their own price for other users to buy. Prices are kept in the platform base
// currency and converted to each user's currency at today's rate.
import mongoose from 'mongoose';

const nftItemSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  collectionName: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, trim: true, maxlength: 2000, default: '' },
  image: { type: String, required: true, trim: true, maxlength: 600 },       // /uploads/nfts/... or https://...
  chain: { type: String, trim: true, maxlength: 30, default: '' },            // e.g. Ethereum, Solana (display only)
  tokenId: { type: String, trim: true, maxlength: 80, default: '' },          // display only
  price: { type: Number, required: true, min: 0.01 },                         // platform's price, base currency
  status: { type: String, enum: ['available', 'owned', 'hidden'], default: 'available', index: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  ownedSince: { type: Date, default: null },
  forSale: { type: Boolean, default: false, index: true },                   // owner's resale listing
  salePrice: { type: Number, default: null, min: 0.01 },                      // owner's asking price, base currency
  listedAt: { type: Date, default: null },
  lastSalePrice: { type: Number, default: null },                             // base currency
  sales: { type: Number, default: 0 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

nftItemSchema.index({ collectionName: 1 });
nftItemSchema.index({ name: 'text', collectionName: 'text' });

const nftTradeSchema = new mongoose.Schema({
  item: { type: mongoose.Schema.Types.ObjectId, ref: 'NftItem', required: true, index: true },
  itemName: String,
  collectionName: String,
  image: String,
  kind: { type: String, enum: ['primary', 'resale'], required: true },   // primary = bought from the platform
  buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true }, // null = platform
  price: { type: Number, required: true },        // base currency
  fee: { type: Number, default: 0 },              // platform fee taken from the seller, base currency
  baseCurrency: String,
  buyerPaid: Number, buyerCurrency: String,       // what left the buyer's balance
  sellerReceived: Number, sellerCurrency: String  // what reached the seller's balance (resales)
}, { timestamps: true });

nftTradeSchema.index({ createdAt: -1 });

export const NftItem = mongoose.model('NftItem', nftItemSchema);
export const NftTrade = mongoose.model('NftTrade', nftTradeSchema);
