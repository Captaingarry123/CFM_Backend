/**
 * STEP 9 — Onboarding & Joining Formalities (Phase 1)
 * Mounted at /api/onboarding
 *
 * Write: Crewing Coordinator, Officer, HR Director
 * Read:  + Crew Superintendent, Master (vessel)
 *
 *   GET  /api/onboarding           List joining formalities
 *   GET  /api/onboarding/:id       Selected crew joining detail
 *   POST /api/onboarding           Create for crew member
 *   PUT  /api/onboarding           Save (body.id) — same shared record
 *   PUT  /api/onboarding/:id       Save by path id
 *   POST /api/onboarding/:id/checklist/:itemKey/complete
 */

const express = require('express');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  ONBOARDING_WRITE_ROLES,
  ONBOARDING_READ_ROLES,
  roleAllowed,
  listOnboarding,
  getOnboardingById,
  createOnboarding,
  updateOnboarding,
  completeChecklistItem,
  verifyOnboarding,
  confirmMasterMovement,
} = require('../services/onboardingService');

const router = express.Router();

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') {
      return vessel.client || null;
    }
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel;
  return {
    staffId: req.user?.staffId || null,
    userId: req.user?._id || null,
    staffName:
      req.user?.staffName
      || req.user?.fullName
      || req.user?.name
      || '',
    userType: req.userType || '',
    role: getRole(req),
    vesselId: vesselId || null,
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
    ...(error.existingId ? { existingId: error.existingId } : {}),
  });
}

function designationAllows(req, kind) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();

  if (kind === 'write') {
    return (
      /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
      || /crewing\s*officer/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /hr\s*director|human\s*resources/.test(d)
    );
  }
  if (kind === 'read') {
    return (
      designationAllows(req, 'write')
      || /crew(ing)?\s*sup/.test(d)
      || /\bmaster\b|vessel\s*master/.test(d)
    );
  }
  return false;
}

function assertPortalUser(req, res) {
  if (
    req.userType === 'admin'
    || req.userType === 'client'
    || req.userType === 'operation'
    || req.userType === 'vessel'
  ) {
    return true;
  }
  res.status(403).json({ message: 'Access denied' });
  return null;
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (roleAllowed(role, ONBOARDING_READ_ROLES) || designationAllows(req, 'read')) {
    return true;
  }
  res.status(403).json({
    message: 'Not authorized to view Onboarding / Joining Formalities',
    requiredRoles: ONBOARDING_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  // Master / vessel users are read-only
  if (req.userType === 'vessel') {
    res.status(403).json({
      message: 'Vessel Master has read-only access to onboarding data',
      requiredRoles: ONBOARDING_WRITE_ROLES,
      yourRole: getRole(req),
    });
    return null;
  }
  const role = getRole(req);
  if (roleAllowed(role, ONBOARDING_WRITE_ROLES) || designationAllows(req, 'write')) {
    return true;
  }
  res.status(403).json({
    message: 'Only Coordinator, Officer, or HR Director can modify onboarding data',
    requiredRoles: ONBOARDING_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/onboarding — base Joining Formalities list
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await listOnboarding(clientId, req.query || {}, getActor(req));
    res.json(result);
  } catch (error) {
    console.error('[onboarding] GET / error:', error);
    sendError(res, error, 'Failed to load onboarding records');
  }
});

/**
 * GET /api/onboarding/:id — selected crew joining detail
 */
router.get('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await getOnboardingById(clientId, req.params.id, getActor(req));
    res.json(result);
  } catch (error) {
    console.error('[onboarding] GET /:id error:', error);
    sendError(res, error, 'Failed to load onboarding record');
  }
});

/**
 * POST /api/onboarding — create joining formalities for a crew member
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await createOnboarding(clientId, req.body || {}, getActor(req));
    res.status(201).json(result);
  } catch (error) {
    console.error('[onboarding] POST / error:', error);
    sendError(res, error, 'Failed to create onboarding record');
  }
});

/**
 * PUT /api/onboarding — save (body.id)
 */
router.put('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const id = req.body?.id || req.body?.onboardingId;
    if (!id) {
      return res.status(400).json({ message: 'id is required in body' });
    }

    const result = await updateOnboarding(clientId, id, req.body || {}, getActor(req));
    res.json(result);
  } catch (error) {
    console.error('[onboarding] PUT / error:', error);
    sendError(res, error, 'Failed to save onboarding record');
  }
});

/**
 * PUT /api/onboarding/:id — save by path
 */
router.put('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await updateOnboarding(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );
    res.json(result);
  } catch (error) {
    console.error('[onboarding] PUT /:id error:', error);
    sendError(res, error, 'Failed to save onboarding record');
  }
});

/**
 * POST /api/onboarding/:id/checklist/:itemKey/complete
 */
router.post('/:id/checklist/:itemKey/complete', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await completeChecklistItem(
      clientId,
      req.params.id,
      req.params.itemKey,
      getActor(req),
      req.body?.notes || ''
    );
    res.json(result);
  } catch (error) {
    console.error('[onboarding] POST checklist complete error:', error);
    sendError(res, error, 'Failed to complete checklist item');
  }
});

router.post('/:id/verify', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyOnboarding(clientId, req.params.id, getActor(req));
    res.json(result);
  } catch (error) {
    console.error('[onboarding] POST verify error:', error);
    sendError(res, error, 'Failed to verify onboarding');
  }
});

router.post('/:id/arrival', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await confirmMasterMovement(clientId, req.params.id, getActor(req));
    res.json(result);
  } catch (error) {
    console.error('[onboarding] POST arrival error:', error);
    sendError(res, error, 'Failed to confirm arrival');
  }
});

module.exports = router;
