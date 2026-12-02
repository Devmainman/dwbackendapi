import express from 'express';
import { requireSignal } from '../services/signal.js';
import { 
  getPaymentMethods,
  createDeposit,
  getDepositHistory
} from '../controllers/paymentController.js';
import { authenticate } from '../middleware/auth.js';
import { userDepositSystem, requireDynamicDeposits } from '../controllers/depositSystemController.js';

const router = express.Router();

// Get available payment methods
router.get('/methods', authenticate, getPaymentMethods);

// Create a deposit request
router.get('/deposit-system', authenticate, userDepositSystem);
router.post('/deposit', authenticate, requireDynamicDeposits, requireSignal('deposit'), createDeposit);

// Get user's deposit history
router.get('/deposits', authenticate, getDepositHistory);

export default router;