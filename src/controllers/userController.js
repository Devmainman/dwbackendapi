import mongoose from 'mongoose';
import { defaultPackageName } from '../utils/initBasicPackage.js';
import User from '../models/User.js';
import { seal, PASSWORD_PURPOSE } from '../services/secretBox.js';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { validateUserInput } from '../utils/validation.js';
import { validatePassword } from '../utils/passwordValidation.js';
import { processReferral } from './referralController.js';
import { createNotification } from './notificationController.js'; // Add this import
import Assignment from '../models/Assignment.js';
import FormSubmission from '../models/FormSubmission.js';
import PopupForm from '../models/PopupForm.js';
import PopupInvoice from '../models/PopupInvoice.js';
import PopupMessage from '../models/PopupMessage.js';
import Invoice from '../models/Invoice.js';
import PaymentMethod from '../models/PaymentMethod.js';
import PackageUpgradeInteraction from '../models/PackageUpgradeInteraction.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { activeConnections } from '../services/realtime.js';
import { getUserThreshold } from '../utils/getUserThreshold.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** "Chrome on Windows"-style label for a user agent string. */
const describeAgent = (ua = '') => {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'an unknown device';
  return `${browser} on ${os}`;
};

// Generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    { user: { id: user._id } },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
};

/**
 * POST /api/users/refresh — swap a valid (or recently expired, < 7 days) token for a fresh one.
 * Admin "login as user" tokens are never extended.
 */
export const refreshSession = async (req, res) => {
  try {
    const raw = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!raw) return res.status(401).json({ success: false, message: 'No token' });
    const decoded = jwt.verify(raw, process.env.JWT_SECRET, { algorithms: ['HS256'], ignoreExpiration: true });
    if (decoded.isAdminAccess || decoded.isAdmin) return res.status(401).json({ success: false, message: 'Session cannot be extended' });
    if (decoded.exp && Date.now() - decoded.exp * 1000 > 7 * 24 * 3600e3) return res.status(401).json({ success: false, message: 'Session expired, please sign in again' });
    const userId = decoded.user?.id || decoded.id;
    const user = await User.findById(userId).select('status').lean();
    if (!user || ['Blocked', 'Suspended', 'blocked', 'suspended'].includes(user.status)) {
      return res.status(401).json({ success: false, message: 'Account unavailable' });
    }
    res.json({ success: true, token: generateToken({ _id: userId }) });
  } catch {
    res.status(401).json({ success: false, message: 'Invalid session' });
  }
};

export const signup = async (req, res) => {
  const { email, password, referralCode } = req.body;

  // Validate input
  const validation = validateUserInput(email, password);
  if (!validation.valid) {
    return res.status(400).json({ message: validation.message });
  }

  try {
    // Check if user exists
    let user = await User.findOne({ email });
    if (user) {
      return res.status(400).json({ message: 'User already exists' });
    }

    // Create new user
    user = new User({ email, password });
    await user.save();

    // Process referral if code was provided
    if (referralCode) {
      try {
        await processReferral(referralCode, user._id);
        
        // Create welcome notification for referral signup
        await createNotification(user._id, {
          type: 'promo',
          title: 'Welcome Bonus!',
          content: `You joined using a referral code. You'll earn special benefits!`,
          metadata: { isReferral: true },
          isRead: false
        });
      } catch (referralError) {
        console.error('Referral processing error:', referralError);
      }
    }

    // One welcome per account (dedupeKey makes this idempotent).
    await createNotification(user._id, {
      type: 'welcome',
      title: 'Welcome aboard',
      content: 'Your account is ready. Fund your balance to start trading, investing and earning.',
      link: '/deposite',
      dedupeKey: 'welcome'
    });

    // Generate token
    const token = generateToken(user);
    res.status(201).json({ 
      token, 
      accountId: user.accountId,
      referralCode: user.referral.code
    });

  } catch (err) {
    console.error(err.message);
    res.status(500).json({ message: 'Server error' });
  }
};

export const getCurrentUser = async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select('-password -otp -__v')
      .populate('referral.referredBy', 'firstName lastName accountId')
      .populate('pendingPackage')
      .populate('accountType');

    if (!user) return res.status(404).json({ message: 'User not found' });

    const threshold = await getUserThreshold(user);
    const usage = (user.balance / threshold) * 100;

    const userObj = user.toObject(); // Convert to plain object for modification

    // Never send verification secrets to the client; expose only whether one is pending.
    if (userObj.verification) {
      userObj.verification.emailVerificationToken = userObj.verification.emailVerificationToken ? true : undefined;
      userObj.verification.phoneVerificationCode = userObj.verification.phoneVerificationCode ? true : undefined;
    }
    delete userObj.withdrawalToken;

    // Attach threshold info
    userObj.thresholdInfo = {
      threshold,
      usagePercent: parseFloat(usage.toFixed(2)),
      nearLimit: usage >= 60 && usage < 80,
      warning: usage >= 80 && usage < 100,
      exhausted: usage >= 100
    };

    // Attach online status
    userObj.isOnline = activeConnections.has(req.user.id.toString());

    // Attach package interaction flags
    const interaction = await PackageUpgradeInteraction.findOne({ userId: req.user.id });
    const pendingId = user.pendingPackage?._id?.toString();
    const startedId = interaction?.pendingPackageId?.toString();
    userObj.packagePaymentStarted = !!interaction && pendingId === startedId;
    userObj.hasNewPendingPackage = !!pendingId && pendingId !== startedId;

    userObj.accountTypeName = user.accountType?.name || await defaultPackageName();

    res.json(userObj); // Send full modified user object
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ message: 'Server error' });
  }
};



export const login = async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password are required' });
  }

  try {
    const user = await User.findOne({ email }).select('+password +lastLogin +passwordVault');
    if (!user || !(await user.comparePassword(password))) {
      return res.status(400).json({
        success: false,
        message: 'Invalid credentials'
      });
    }
    // Accounts created before "View password" existed get their encrypted copy on this sign-in.
    if (!user.passwordVault) {
      User.updateOne({ _id: user._id }, { $set: { passwordVault: seal(password, PASSWORD_PURPOSE) } }).catch(() => {});
    }

    const isFirstLogin = !user.lastLogin;
    const token = generateToken(user);

    // Sign-in from a device/network we haven't seen before -> security notice.
    const ip = String(req.ip || '').slice(0, 64);
    const agent = String(req.get('user-agent') || '').slice(0, 300);
    const newDevice = !isFirstLogin && (user.lastLoginIp !== ip || user.lastLoginAgent !== agent);

    user.lastLogin = new Date();
    user.lastLoginIp = ip;
    user.lastLoginAgent = agent;
    await user.save();

    if (isFirstLogin) {
      await createNotification(user._id, {
        type: 'welcome',
        title: 'Welcome aboard',
        content: 'Your account is ready. Fund your balance to start trading, investing and earning.',
        link: '/deposite',
        dedupeKey: 'welcome'
      });
    } else if (newDevice) {
      await createNotification(user._id, {
        type: 'security',
        title: 'New sign-in to your account',
        content: `Signed in on ${describeAgent(agent)} at ${new Date().toUTCString()}. If this wasn't you, change your password now.`,
        link: '/settings',
        metadata: { ip, agent }
      });
    }

    res.json({ 
      success: true,
      token,
      user: {
        id: user._id,
        email: user.email,
        accountId: user.accountId,
        referralCode: user.referral.code,
        referralStats: {
          totalReferrals: user.referral.totalReferrals,
          totalEarned: user.referral.totalEarned,
          pendingBonus: user.referral.pendingBonus
        }
      }
    });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ 
      success: false,
      message: 'Server error during login' 
    });
  }
};

export const changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;

    // Basic validation
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ 
        success: false,
        message: 'Both old and new passwords are required' 
      });
    }

    // Get user
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ 
        success: false,
        message: 'User not found' 
      });
    }

    // Verify old password
    const isMatch = await user.comparePassword(oldPassword);
    if (!isMatch) {
      return res.status(400).json({ // 400, not 401: a wrong password is not an expired session 
        success: false,
        message: 'Current password is incorrect' 
      });
    }

    // Validate new password meets model requirements
    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters'
      });
    }

    // Check if new password is different
    if (await user.comparePassword(newPassword)) {
      return res.status(400).json({
        success: false,
        message: 'New password must be different from current password'
      });
    }

    // Update password
    user.password = newPassword;
    await user.save();

    res.json({ 
      success: true,
      message: 'Password updated successfully'
    });

  } catch (err) {
    console.error('Password change error:', err.message);
    res.status(500).json({ 
      success: false,
      message: err.message || 'Server error during password change' 
    });
  }
};

// Additional referral-related methods
export const getReferralDetails = async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select('referral firstName lastName')
      .populate('referral.referrals.userId', 'firstName lastName email accountId joinedDate');
    
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.json({
      success: true,
      referralCode: user.referral.code,
      referredBy: user.referral.referredBy,
      totalReferrals: user.referral.totalReferrals,
      totalEarned: user.referral.totalEarned,
      pendingBonus: user.referral.pendingBonus,
      referrals: user.referral.referrals.map(ref => ({
        user: ref.userId,
        joinedDate: ref.joinedDate,
        bonusEarned: ref.bonusEarned
      }))
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const markPackageUpgradeStarted = async (req, res) => {
  try {
    const userId = req.user.id;
    const { pendingPackageId } = req.body;

    if (!pendingPackageId) {
      return res.status(400).json({ success: false, message: 'Package ID required' });
    }

    const existing = await PackageUpgradeInteraction.findOneAndUpdate(
      { userId },
      { pendingPackageId, status: 'started', startedAt: new Date() },
      { upsert: true, new: true }
    );

    res.json({ success: true, message: 'Interaction marked', data: existing });
  } catch (err) {
    console.error('Interaction error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

export const submitPopupForm = async (req, res) => {
  try {
    const { formId } = req.params;
    const assignmentId = req.body.assignmentId;
    const userId = req.user.id; // Use req.user.id instead of _id

    // Remove assignmentId from form data
    const { assignmentId: _, ...formData } = req.body;

    // Convert form data to match schema
    const dataArray = Object.entries(formData).map(([fieldName, value]) => ({
      fieldName,
      value: value.toString() // Convert to string if needed
    }));

    // Process files
    const files = {};
    if (req.files && req.files.length > 0) {
      req.files.forEach(file => {
        files[file.fieldname] = {
          filename: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
          buffer: file.buffer
        };
      });
    }

    // Create submission
    const submission = new FormSubmission({
      userId: new mongoose.Types.ObjectId(userId), // Convert to ObjectId
      formId: new mongoose.Types.ObjectId(formId), // Convert to ObjectId
      assignmentId: new mongoose.Types.ObjectId(assignmentId), // Convert to ObjectId
      data: dataArray, // Array of {fieldName, value}
      status: 'submitted',
      submittedAt: new Date()
    });

    // Validate before saving
    const validationError = submission.validateSync();
    if (validationError) {
      console.error('Validation error:', validationError);
      throw validationError;
    }

    await submission.save();
    
    // Update assignment
    await Assignment.findByIdAndUpdate(assignmentId, {
      status: 'completed',
      completedAt: new Date()
    });

    res.json({ 
      success: true, 
      message: 'Form submitted successfully'
    });

  } catch (err) {
    console.error('Submission error:', err);
    res.status(500).json({ 
      success: false, 
      message: err.message || 'Server error during submission' 
    });
  }
};

export const payPopupInvoice = async (req, res) => {
  try {
    const { invoiceId } = req.params;
    const { assignmentId, paymentMethodId } = req.body;
    const userId = req.user.id;

    const popupInvoice = await PopupInvoice.findById(invoiceId);
    const assignment = await Assignment.findById(assignmentId);
    const paymentMethod = await PaymentMethod.findOne({ methodId: paymentMethodId, isActive: true });
    const user = await User.findById(userId).select('accountId firstName lastName');

    // Validation checks
    if (!popupInvoice || !assignment || !paymentMethod || !user) {
      return res.status(404).json({ 
        success: false, 
        message: 'Invoice, assignment, payment method, or user not found' 
      });
    }

    if (assignment.userId.toString() !== userId) {
      return res.status(403).json({ 
        success: false, 
        message: 'Unauthorized access to assignment' 
      });
    }

    if (popupInvoice.paymentStatus === 'paid') {
      return res.status(400).json({ 
        success: false, 
        message: 'Invoice already paid' 
      });
    }

    if (!req.files?.paymentProof) {
      return res.status(400).json({ 
        success: false, 
        message: 'Payment proof required' 
      });
    }

    // Handle file upload
    const paymentProof = req.files.paymentProof;
    const uploadDir = path.join(__dirname, '../uploads/payment-proofs');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    
    const fileName = `proof-${Date.now()}${path.extname(paymentProof.name)}`;
    const filePath = path.join(uploadDir, fileName);
    await paymentProof.mv(filePath);

    // Create new Invoice instead of Deposit
    const invoice = new Invoice({
      accountId: user.accountId,
      fullName: `${user.firstName} ${user.lastName}`,
      paymentMethod: paymentMethod.title,  // Free-text field
      paymentMethodId: paymentMethod.methodId, // Unique identifier
      amount: popupInvoice.amount,
      currency: popupInvoice.currency,
      entity: 'User',
      status: 'pending',
      paymentProof: `/payment-proofs/${fileName}`,
      userId: user._id,
      metadata: {
        originalInvoiceId: popupInvoice._id,
        assignmentId: assignment._id,
        paymentMethodId: paymentMethod._id
      }
    });

    await invoice.save();

    // Update popup invoice status
    popupInvoice.paymentStatus = 'pending';
    popupInvoice.assignmentId = assignmentId;
    await popupInvoice.save();

    // Update assignment status
    assignment.status = 'completed';
    assignment.completedAt = new Date();
    await assignment.save();

    res.json({ 
      success: true, 
      message: 'Payment submitted successfully', 
      invoiceId: invoice._id 
    });
    
  } catch (err) {
    console.error('PayPopupInvoice error:', err);
    res.status(500).json({ 
      success: false, 
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
  }
};

// export const acknowledgePopupMessage = async (req, res) => {
//   try {
//     const { messageId } = req.params;
//     const { assignmentId } = req.body;
//     const userId = req.user._id;

//     const message = await PopupMessage.findById(messageId);
//     const assignment = await Assignment.findById(assignmentId);

//     if (!message || !assignment || assignment.userId.toString() !== userId.toString()) {
//       return res.status(404).json({ success: false, message: 'Message or assignment not found' });
//     }

//     if (message.acknowledged) {
//       return res.status(400).json({ success: false, message: 'Message already acknowledged' });
//     }

//     await PopupMessage.findByIdAndUpdate(messageId, { acknowledged: true });
//     await Assignment.findByIdAndUpdate(assignmentId, { status: 'acknowledged' });

//     res.json({ success: true, message: 'Message acknowledged successfully' });
//   } catch (err) {
//     console.error('AcknowledgePopupMessage error:', err);
//     res.status(500).json({ success: false, message: 'Server error' });
//   }
// };

export const getUserAssignments = async (req, res) => {
  try {
    const userId = req.user._id;
    const assignments = await Assignment.find({ userId })
      .populate('itemId')
      .sort({ priority: -1, createdAt: -1 });

    res.json({ success: true, assignments });
  } catch (err) {
    console.error('GetUserAssignments error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};