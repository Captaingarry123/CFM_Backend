const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  listPolicies,
  createPolicy,
  getPolicyById,
  verifyPolicy,
  acknowledgePolicy,
  getAcknowledgements,
  getChangeLogs,
} = require('../services/policyService');

function policyAuth(req, res, next) {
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
    vesselName: req.user?.vesselName || (vessel && typeof vessel === 'object' ? vessel.name : '') || '',
    activeStaffVesselId: req.user?.activeStaffVesselId || null,
    assignedVesselIds: req.user?.assignedVesselIds || [],
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = status >= 500 ? fallback : (error.message || fallback);
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

router.use(policyAuth);
router.use(attachPortalRole);

// GET /api/policies/changes — Change Log for Policy Changes tab
router.get('/changes', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getChangeLogs(clientId, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /policies/changes]', error);
    return sendError(res, error, 'Failed to get change log');
  }
});

// GET /api/policies — List policies with tabs / status filters
router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listPolicies(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /policies]', error);
    return sendError(res, error, 'Failed to list policies');
  }
});

// POST /api/policies — Create new policy (Crewing Manager / DPA)
router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createPolicy(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || '' }
    );
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    console.error('[POST /policies]', error);
    return sendError(res, error, 'Failed to create policy');
  }
});

// GET /api/policies/:id — Get single policy
router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getPolicyById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /policies/:id]', error);
    return sendError(res, error, 'Failed to get policy');
  }
});

// PATCH /api/policies/:id/verify & POST /api/policies/:id/publish — MD Verification
router.patch('/:id/verify', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyPolicy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /policies/:id/verify]', error);
    return sendError(res, error, 'Failed to verify policy');
  }
});

router.post('/:id/publish', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyPolicy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /policies/:id/publish]', error);
    return sendError(res, error, 'Failed to publish policy');
  }
});

// POST /api/policies/:id/acknowledge — Vessel / Staff Acknowledgement
router.post('/:id/acknowledge', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await acknowledgePolicy(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /policies/:id/acknowledge]', error);
    return sendError(res, error, 'Failed to acknowledge policy');
  }
});

// GET /api/policies/:id/acknowledgements — List acknowledgements
router.get('/:id/acknowledgements', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getAcknowledgements(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /policies/:id/acknowledgements]', error);
    return sendError(res, error, 'Failed to get acknowledgements');
  }
});

module.exports = router;
