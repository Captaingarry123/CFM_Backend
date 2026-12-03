const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  listMarpol,
  createMarpol,
  getMarpolById,
  approveMarpol,
  completeMarpol,
  countersignMarpol,
  listEmissions,
} = require('../services/marpolService');

function marpolAuth(req, res, next) {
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

router.use(marpolAuth);
router.use(attachPortalRole);

// GET /api/marpol/emissions — List Emissions and CII / EEXI records
router.get('/emissions', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listEmissions(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /marpol/emissions]', error);
    return sendError(res, error, 'Failed to list emissions records');
  }
});

// GET /api/marpol — List MARPOL entries
router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listMarpol(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /marpol]', error);
    return sendError(res, error, 'Failed to list MARPOL records');
  }
});

// POST /api/marpol — Create new MARPOL entry
router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createMarpol(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || '' }
    );
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    console.error('[POST /marpol]', error);
    return sendError(res, error, 'Failed to create MARPOL record');
  }
});

// GET /api/marpol/:id — Get single MARPOL record
router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getMarpolById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /marpol/:id]', error);
    return sendError(res, error, 'Failed to get MARPOL record');
  }
});

// POST /api/marpol/:id/approve — Approve / Sign MARPOL entry
router.post('/:id/approve', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await approveMarpol(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /marpol/:id/approve]', error);
    return sendError(res, error, 'Failed to approve MARPOL record');
  }
});

// POST /api/marpol/:id/sign — Alias for approve
router.post('/:id/sign', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await approveMarpol(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /marpol/:id/sign]', error);
    return sendError(res, error, 'Failed to sign MARPOL record');
  }
});

// POST /api/marpol/:id/complete — Complete MARPOL entry (Vessel Master execution)
router.post('/:id/complete', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await completeMarpol(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /marpol/:id/complete]', error);
    return sendError(res, error, 'Failed to complete MARPOL record');
  }
});

// POST /api/marpol/:id/countersign — Countersign / Verify MARPOL entry (DPA)
router.post('/:id/countersign', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await countersignMarpol(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /marpol/:id/countersign]', error);
    return sendError(res, error, 'Failed to countersign MARPOL record');
  }
});

// POST /api/marpol/:id/verify — Alias for countersign
router.post('/:id/verify', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await countersignMarpol(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /marpol/:id/verify]', error);
    return sendError(res, error, 'Failed to verify MARPOL record');
  }
});

module.exports = router;
