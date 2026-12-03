const express = require('express');
const { auth, adminAuth } = require('../middleware/auth');
const {
  loadDemoLoginSettings,
  setDemoLoginEnabled,
} = require('../services/demoLoginService');

const router = express.Router();

router.get('/status', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    const status = await loadDemoLoginSettings();
    res.json({ ok: true, ...status });
  } catch (error) {
    console.error('Demo login status error:', error);
    res.status(500).json({ ok: false, enabled: false, message: 'Failed to load demo login status' });
  }
});

router.patch('/', auth, adminAuth, async (req, res) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const status = await setDemoLoginEnabled(enabled, req.user);
    res.json({
      ok: true,
      ...status,
      message: status.enabled
        ? 'Demo login is ON. All portals can sign in with the filled demo email and password.'
        : 'Demo login is OFF. Password is required again.',
    });
  } catch (error) {
    console.error('Demo login toggle error:', error);
    res.status(500).json({ ok: false, message: 'Failed to update demo login' });
  }
});

module.exports = router;
