// NFT marketplace routes. Users: /api/nfts   Admins: /api/admin/nfts
import express from 'express';
import { requireSignal } from '../services/signal.js';
import { authenticate, isAdmin } from '../middleware/auth.js';
import { moneyLimiter } from '../middleware/security.js';
import {
  marketList, myNfts, myActivity, getNft, buyNft, listForSale, unlist,
  adminList, adminCreate, adminUpdate, adminDelete, adminTrades, adminSettings
} from '../controllers/nftController.js';

export const nftRouter = express.Router();
nftRouter.use(authenticate);
nftRouter.get('/', marketList);
nftRouter.get('/mine', myNfts);
nftRouter.get('/activity', myActivity);
nftRouter.get('/:id', getNft);
nftRouter.post('/:id/buy', moneyLimiter, requireSignal('nft'), buyNft);
nftRouter.post('/:id/sell', listForSale);
nftRouter.post('/:id/unlist', unlist);

export const adminNftRouter = express.Router();
adminNftRouter.use(authenticate, isAdmin);
adminNftRouter.get('/', adminList);
adminNftRouter.get('/transactions', adminTrades);
adminNftRouter.put('/settings', adminSettings);
adminNftRouter.post('/', adminCreate);
adminNftRouter.patch('/:id', adminUpdate);
adminNftRouter.delete('/:id', adminDelete);
