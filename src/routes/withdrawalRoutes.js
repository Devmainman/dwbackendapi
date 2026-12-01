// routes/withdrawalRoutes.js
import express from 'express';
import { requireSignal } from '../services/signal.js';
import { 
  createWithdrawal,
  getUserWithdrawals,
  updateWithdrawalStatus
} from '../controllers/WithdrawalController.js';
import { authenticate, isAdmin } from '../middleware/auth.js';

const router = express.Router();

// Protected routes
router.use(authenticate);

router.post('/', requireSignal('withdrawal'), createWithdrawal);
router.get('/', getUserWithdrawals);
router.put('/:id/status', isAdmin, updateWithdrawalStatus); // admin only

export default router;