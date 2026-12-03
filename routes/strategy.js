const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  listStrategy,
  createStrategy,
  getStrategyById,
  updateStrategy,
  publishStrategy,
  verifyStrategy,
  listObjectives,
} = require('../services/strategyService');

function strategyAuth(req, res, next) {
  const token = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Not authenticated',
      message: 'Not authenticated',
    });
  }
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 401) {
      return origJson({
        ok: false,
        error: 'Not authenticated',
        message: 'Not authenticated',
      });
    }
    return origJson(body);
  };
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || req.user?.client || null;
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId =
    req.user?.vesselId ||
    (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel) ||
    req.user?.activeStaffVesselId ||
    null;
  return {
    role: req.portalRole || resolvePortalRole(req.user || {}, req.userType || ''),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId,
    vesselName: req.user?.vesselName || (vessel && typeof vessel === 'object' ? vessel.name : '') || '',
    activeStaffVesselId: req.user?.activeStaffVesselId || null,
    assignedVesselIds: req.user?.assignedVesselIds || [],
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = status >= 500 ? fallback : error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

router.use(strategyAuth);
router.use(attachPortalRole);

// GET /api/strategy/objectives — List strategic objectives
router.get('/objectives', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listObjectives(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /strategy/objectives]', error);
    return sendError(res, error, 'Failed to list objectives');
  }
});

// GET /api/strategy — List strategic board reports
router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listStrategy(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /strategy]', error);
    return sendError(res, error, 'Failed to list strategic plans');
  }
});

// POST /api/strategy — Create a new Strategic Board Report
router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createStrategy(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || '' }
    );
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    console.error('[POST /strategy]', error);
    return sendError(res, error, 'Failed to create strategic plan');
  }
});

// GET /api/strategy/:id — Get single Board Report
router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getStrategyById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /strategy/:id]', error);
    return sendError(res, error, 'Failed to get strategic plan');
  }
});

// PATCH /api/strategy/:id — Update Board Report
router.patch('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await updateStrategy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /strategy/:id]', error);
    return sendError(res, error, 'Failed to update strategic plan');
  }
});

// POST /api/strategy/:id/publish — Publish Report to Board
router.post('/:id/publish', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await publishStrategy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /strategy/:id/publish]', error);
    return sendError(res, error, 'Failed to publish board report');
  }
});

// PATCH /api/strategy/:id/verify — Board Verification
router.patch('/:id/verify', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyStrategy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /strategy/:id/verify]', error);
    return sendError(res, error, 'Failed to verify board report');
  }
});

module.exports = router;
