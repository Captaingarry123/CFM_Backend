const express = require('express');
const { auth } = require('../middleware/auth');
const { loadProfileMediaFromDb, VALID_PORTALS, VALID_ASSETS } = require('../services/profileMediaService');

const router = express.Router();

function authFromHeaderOrQuery(req, res, next) {
  const queryToken = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  if (queryToken && !req.header('Authorization')) {
    req.headers.authorization = `Bearer ${queryToken}`;
  }
  return auth(req, res, next);
}

/**
 * Stream a profile avatar/banner stored in MongoDB.
 * Accepts auth via Authorization header or ?token= for <img> tags.
 */
router.get('/profile-image', authFromHeaderOrQuery, async (req, res) => {
  try {
    const portal = typeof req.query.portal === 'string' ? req.query.portal.trim() : '';
    const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    const asset = typeof req.query.asset === 'string' ? req.query.asset.trim() : 'avatar';

    if (!portal || !userId) {
      return res.status(400).json({ message: 'Missing profile image reference' });
    }
    if (!VALID_PORTALS.includes(portal)) {
      return res.status(400).json({ message: 'Invalid profile portal' });
    }
    if (!VALID_ASSETS.includes(asset)) {
      return res.status(400).json({ message: 'Invalid profile asset type' });
    }

    const media = await loadProfileMediaFromDb({ portal, userId, assetType: asset });
    if (!media?.buffer?.length) {
      return res.status(404).json({ message: 'Profile image not found' });
    }

    res.setHeader('Content-Type', media.contentType || 'image/jpeg');
    res.setHeader('Content-Length', String(media.contentLength || media.buffer.length));
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    return res.end(media.buffer);
  } catch (error) {
    console.error('[MEDIA] Profile image stream failed:', error);
    return res.status(502).json({ message: 'Could not load profile image' });
  }
});

module.exports = router;
