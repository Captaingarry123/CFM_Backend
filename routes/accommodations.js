/**
 * F25 — Accommodation & Cabins
 * Mounted at /api/accommodations
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  canAccessAccommodation,
  canWriteAccommodation,
  listAccommodations,
  createAccommodation,
  updateAccommodation,
  activateAccommodation,
  completeAccommodation,
  reviewAccommodation,
  verifyAccommodation,
  READ_ROLES,
  WRITE_ROLES,
} = require('../services/accommodationService');

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') {
      return vessel.client?._id || vessel.client || null;
    }
    return req.user?.client || null;
  }
  return req.user?._id || req.user?.client || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    designation: req.user?.staffDesignation || req.user?.designation || req.user?.role || '',
    loginRole: req.user?.loginRole || '',
    loginPortal: req.user?.loginPortal || '',
    vesselId: req.user?.activeStaffVesselId || vesselId || null,
    activeStaffVesselId: req.user?.activeStaffVesselId || null,
    assignedVesselIds: Array.isArray(req.user?.assignedVesselIds) ? req.user.assignedVesselIds : [],
  };
}

function normalizeLoginRoleKey(value) {
  return String(value || '').trim().toLowerCase().replace(/-/g, '_');
}

function designationAllows(req, mode = 'read') {
  const roleKey = normalizeLoginRoleKey(req.user?.loginRole);
  if (mode === 'write') {
    if (roleKey === 'crewing_coordinator' || roleKey === 'crewing_assist') return true;
  } else if (
    roleKey === 'crewing_coordinator'
    || roleKey === 'crewing_assist'
    || roleKey === 'crewing_officer'
    || roleKey === 'senior_crewing_officer'
    || roleKey === 'crewing_superintendent'
    || roleKey === 'crewing_manager'
  ) {
    return true;
  }
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    return /coordinator/.test(d);
  }
  return (
    /coordinator/.test(d)
    || /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /\bmaster\b/.test(d)
    || (/\bofficer\b/.test(d) && !/superintendent|chief|fleet|manager|coordinator/.test(d))
  );
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
  });
}

function assertPortalUser(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'client' || req.userType === 'operation' || req.userType === 'vessel') {
    return true;
  }
  res.status(403).json({ ok: false, error: 'Access denied' });
  return null;
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canAccessAccommodation(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view accommodations',
    requiredRoles: READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteAccommodation(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to create accommodation records',
    requiredRoles: WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await listAccommodations(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /accommodations]', error);
    return sendError(res, error, 'Failed to load accommodations');
  }
});

router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const body = { ...(req.body || {}) };
    delete body.status;
    delete body.occupied;
    delete body.verified;
    delete body.createdBy;
    delete body.createdByName;
    delete body.createdByStaffId;
    delete body.verifiedAt;
    delete body.reviewedAt;
    delete body.accommodationId;
    const idempotencyKey = req.header('Idempotency-Key');
    if (idempotencyKey) body.idempotencyKey = idempotencyKey;

    const result = await createAccommodation(clientId, body, getActor(req));
    const status = result.created ? 201 : 200;
    return res.status(status).json(result);
  } catch (error) {
    console.error('[POST /accommodations]', error);
    return sendError(res, error, 'Failed to create accommodation');
  }
});

router.patch('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const body = { ...(req.body || {}) };
    delete body.status;
    delete body.occupied;
    delete body.verified;
    delete body.accommodationId;
    delete body.createdBy;
    delete body.createdByName;
    delete body.createdByStaffId;
    delete body.verifiedAt;
    delete body.reviewedAt;
    delete body.completedAt;
    delete body.idempotencyKey;
    const result = await updateAccommodation(clientId, req.params.id, body, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /accommodations/:id]', error);
    return sendError(res, error, 'Failed to update accommodation');
  }
});

router.post('/:id/activate', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await activateAccommodation(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /accommodations/:id/activate]', error);
    return sendError(res, error, 'Failed to activate accommodation');
  }
});

router.post('/:id/complete', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await completeAccommodation(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /accommodations/:id/complete]', error);
    return sendError(res, error, 'Failed to complete accommodation');
  }
});

router.post('/:id/review', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await reviewAccommodation(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /accommodations/:id/review]', error);
    return sendError(res, error, 'Failed to review accommodation');
  }
});

router.post('/:id/verify', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await verifyAccommodation(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /accommodations/:id/verify]', error);
    return sendError(res, error, 'Failed to verify accommodation');
  }
});

module.exports = router;
