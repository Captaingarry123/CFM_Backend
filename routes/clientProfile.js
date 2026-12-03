const express = require('express');
const router = express.Router();
const multer = require('multer');
const { auth } = require('../middleware/auth');
const Client = require('../models/Client');
const Staff = require('../models/Staff');
const {
  replaceUserProfileMedia,
  replaceUserProfileBannerWithUrl,
  buildProfileMediaResponse,
} = require('../services/profileMediaService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Invalid file type. Allowed: JPEG, PNG, GIF, WebP'), false);
  }
});

function resolveClientUser(req) {
  if (req.user && req.user.isStaff && req.user.staffId) {
    return {
      Model: Staff,
      userId: req.user.staffId,
      portal: 'staff'
    };
  }
  return {
    Model: Client,
    userId: req.user?._id || req.user?.id,
    portal: 'client'
  };
}

// POST /api/client/profile/avatar
router.post('/avatar', auth, (req, res, next) => {
  upload.single('avatar')(req, res, (err) => {
    if (err) return res.status(400).json({ message: err.message || 'File upload failed' });
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }
    const { Model, userId, portal } = resolveClientUser(req);
    const uploadResult = await replaceUserProfileMedia({
      Model,
      userId,
      portal,
      assetType: 'avatar',
      fileBuffer: req.file.buffer,
      fileName: req.file.originalname || `avatar-${userId}.jpg`,
      mimeType: req.file.mimetype,
    });
    res.json({
      message: 'Profile image updated successfully',
      ...buildProfileMediaResponse('avatar', uploadResult),
    });
  } catch (error) {
    console.error('Upload client profile avatar error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile image' });
  }
});

// POST /api/client/profile/banner
router.post('/banner', auth, (req, res, next) => {
  upload.single('banner')(req, res, (err) => {
    if (err) return res.status(400).json({ message: err.message || 'File upload failed' });
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }
    const { Model, userId, portal } = resolveClientUser(req);
    const uploadResult = await replaceUserProfileMedia({
      Model,
      userId,
      portal,
      assetType: 'banner',
      fileBuffer: req.file.buffer,
      fileName: req.file.originalname || `banner-${userId}.jpg`,
      mimeType: req.file.mimetype,
    });
    res.json({
      message: 'Profile banner updated successfully',
      ...buildProfileMediaResponse('banner', uploadResult),
    });
  } catch (error) {
    console.error('Upload client profile banner error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile banner' });
  }
});

// POST /api/client/profile/banner-predefined
router.post('/banner-predefined', auth, async (req, res) => {
  try {
    const { bannerUrl } = req.body;
    if (!bannerUrl) {
      return res.status(400).json({ message: 'Banner URL is required' });
    }
    const { Model, userId } = resolveClientUser(req);
    const result = await replaceUserProfileBannerWithUrl({
      Model,
      userId,
      bannerUrl,
    });
    res.json({
      message: 'Profile banner updated successfully',
      ...result,
    });
  } catch (error) {
    console.error('Update client profile banner error:', error);
    res.status(500).json({ message: error.message || 'Failed to update profile banner' });
  }
});

module.exports = router;
