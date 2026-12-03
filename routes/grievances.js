const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  READ_ROLES,
  CREATE_ROLES,
  listGrievances,
  getGrievanceById,
  createGrievance,
  patchGrievance,
  reviewGrievance,
  escalateGrievance,
  resolveGrievance,
  closeGrievance,
  verifyGrievance,
  disciplinaryDecision,
  getGrievanceHistory,
  recordVesselResponse,
} = require('../services/grievanceService');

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
  const vesselId = req.user?.vesselId
    || (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel)
    || req.user?.activeStaffVesselId
    || null;
  return {
    role: req.portalRole || resolvePortalRole(req.user || {}, req.userType || ''),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId,
    activeStaffVesselId: req.user?.activeStaffVesselId || null,
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
    message: error.message || fallback,
  });
}

router.use(auth);
router.use(attachPortalRole);

router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listGrievances(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /grievances]', error);
    return sendError(res, error, 'Failed to list grievances');
  }
});

router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createGrievance(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey }
    );
    return res.status(201).json(result);
  } catch (error) {
    console.error('[POST /grievances]', error);
    return sendError(res, error, 'Failed to create grievance');
  }
});

router.get('/:id/history', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await getGrievanceHistory(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to load history');
  }
});

router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await getGrievanceById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to load grievance');
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await patchGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to update grievance');
  }
});

router.post('/:id/review', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await reviewGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to save review');
  }
});

router.post('/:id/escalate', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await escalateGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to escalate');
  }
});

router.post('/:id/resolve', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await resolveGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to resolve');
  }
});

router.post('/:id/close', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await closeGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to close');
  }
});

router.post('/:id/verify', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await verifyGrievance(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to verify');
  }
});

router.post('/:id/disciplinary', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await disciplinaryDecision(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to record disciplinary decision');
  }
});

router.post('/:id/vessel-response', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const result = await recordVesselResponse(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'Failed to save vessel response');
  }
});

module.exports = router;
module.exports.READ_ROLES = READ_ROLES;
module.exports.CREATE_ROLES = CREATE_ROLES;
