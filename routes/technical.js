const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  listTechnical,
  createTechnical,
  getTechnicalById,
  updateTechnical,
  closeTechnical,
  verifyTechnical,
  listEquipment,
  listJobOrders,
} = require('../services/technicalService');

function technicalAuth(req, res, next) {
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

router.use(technicalAuth);
router.use(attachPortalRole);

// GET /api/technical/equipment — List equipment
router.get('/equipment', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listEquipment(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /technical/equipment]', error);
    return sendError(res, error, 'Failed to list equipment');
  }
});

// GET /api/technical/job-orders — List job orders
router.get('/job-orders', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listJobOrders(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /technical/job-orders]', error);
    return sendError(res, error, 'Failed to list job orders');
  }
});

// GET /api/technical — List defects and dry dock items
router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listTechnical(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /technical]', error);
    return sendError(res, error, 'Failed to list technical records');
  }
});

// POST /api/technical — Create new defect / dry dock item
router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createTechnical(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || '' }
    );
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    console.error('[POST /technical]', error);
    return sendError(res, error, 'Failed to create technical record');
  }
});

// GET /api/technical/:id — Get single defect record
router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getTechnicalById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /technical/:id]', error);
    return sendError(res, error, 'Failed to get technical record');
  }
});

// PATCH /api/technical/:id — Update defect record
router.patch('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await updateTechnical(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /technical/:id]', error);
    return sendError(res, error, 'Failed to update technical record');
  }
});

// POST /api/technical/:id/close — Close defect record
router.post('/:id/close', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await closeTechnical(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /technical/:id/close]', error);
    return sendError(res, error, 'Failed to close technical record');
  }
});

// POST /api/technical/:id/verify — Verify defect record (Tech Director only)
router.post('/:id/verify', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyTechnical(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /technical/:id/verify]', error);
    return sendError(res, error, 'Failed to verify technical record');
  }
});

module.exports = router;
