// Profile photo (POST/DELETE /api/users/me/photo). Separate from the verification selfie, which
// is a private identity document: changing your photo never touches verification.
import path from 'path';
import fs from 'fs/promises';
import fsSync from 'fs';
import { blobEnabled, blobUrl, streamPrivateFromBlob } from '../services/storage.js';
import User from '../models/User.js';
import { UPLOAD_ROOT } from '../config/paths.js';

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

export const uploadProfilePhoto = async (req, res) => {
  try {
    const file = req.files?.image;
    if (!file) return res.status(400).json({ success: false, message: 'Choose a photo to upload' });
    const ext = TYPES[file.mimetype];
    if (!ext) return res.status(400).json({ success: false, message: 'Photo must be a PNG, JPG, WebP or GIF' });
    if (file.size > 5 * 1024 * 1024) return res.status(400).json({ success: false, message: 'Photo must be 5 MB or smaller' });
    const dir = path.join(UPLOAD_ROOT, 'avatars');
    await fs.mkdir(dir, { recursive: true });
    const name = `${req.user.id}-${Date.now()}.${ext}`;
    await file.mv(path.join(dir, name)); // Blob storage on Vercel (services/storage.js)
    const profileImage = `/uploads/avatars/${name}`;
    await User.updateOne({ _id: req.user.id }, { $set: { profileImage } });
    res.json({ success: true, message: 'Profile photo updated', data: { profileImage } });
  } catch (err) {
    console.error('Profile photo upload error:', err);
    res.status(500).json({ success: false, message: 'Could not save your photo. Please try again.' });
  }
};

export const removeProfilePhoto = async (req, res) => {
  await User.updateOne({ _id: req.user.id }, { $unset: { profileImage: '' } });
  res.json({ success: true, message: 'Profile photo removed' });
};

/**
 * GET /api/users/me/avatar — the signed-in user's own picture, sent through the API so it
 * shows wherever the app can reach the API (no separate image host needed). Uses the profile
 * photo, or, for accounts that set their photo before profile photos existed, their own
 * verification selfie. Only ever returns the requesting user's image.
 */
export const getMyAvatar = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('profileImage verification.faceImage').lean();
    let folder; let file;
    if (user?.profileImage) {
      const rel = String(user.profileImage).replace(/^\/?uploads\//i, '');
      [folder, file] = [path.dirname(rel), path.basename(rel)];
    } else if (user?.verification?.faceImage) {
      [folder, file] = ['face_images', path.basename(String(user.verification.faceImage))];
    } else {
      return res.status(404).json({ success: false, message: 'No photo' });
    }
    res.set('Cache-Control', 'private, max-age=300');
    const local = path.join(UPLOAD_ROOT, folder, file);
    if (fsSync.existsSync(local)) return res.sendFile(local);
    if (blobEnabled()) {
      const ok = folder === 'face_images'
        ? await streamPrivateFromBlob(folder, file, res).catch(() => false)
        : await (async () => {
          const url = await blobUrl(`${folder}/${file}`);
          if (!url) return false;
          const r = await fetch(url);
          if (!r.ok) return false;
          res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
          res.send(Buffer.from(await r.arrayBuffer()));
          return true;
        })().catch(() => false);
      if (ok) return undefined;
    }
    return res.status(404).json({ success: false, message: 'Photo not found' });
  } catch (err) {
    console.error('Avatar error:', err);
    return res.status(500).json({ success: false, message: 'Could not load the photo' });
  }
};
