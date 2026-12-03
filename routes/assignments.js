/**
 * STEP 21 — Contracts, Rotation & Planner (Phase 1)
 * Mounted at /api/assignments
 *
 *   GET  /api/assignments                      Employment Contracts /
 *                                             Contract Templates /
 *                                             Rotation Schedule / By Vessel /
 *                                             By Crewing Officer /
 *                                             Accommodation /
 *                                             Fleet Gantt / Vessel Gantt /
 *                                             Rotation Timeline / Gap Analysis /
 *                                             Intervention Log / AI Optimization
 *   GET  /api/assignments?overdue=true        Overdue Rotations
 *   GET  /api/assignments?status=active
 *   GET  /api/assignments?expiringDays=90
 *   POST /api/assignments                     existing Assignment create/update
 *   PUT  /api/assignments                     existing Assignment update
 *
 * Write: Officer, Senior Officer, Crew Manager
 * Read:  Fleet Director, HR Director, Crew Manager, Senior Officer,
 *        Officer, Master, Crew Superintendent
 *
 * Same Assignment collection for every portal. Response: { ok: true, data }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  ASSIGNMENT_READ_ROLES,
  ASSIGNMENT_WRITE_ROLES,
  canAccessAssignments,
  canWriteAssignments,
  getAssignments,
  updateAssignment,
  upsertAssignment,
  submitAssignmentForApproval,
} = require('../services/assignmentService');

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId: vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel,
    vessel,
  };
}

function designationAllows(req, mode = 'read') {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    return /crewing\s*manager|crew\s*manager/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*officer/.test(d);
  }
  return (
    /managing\s*director|\bmd\b|md\s*director/.test(d)
    || /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /fleet\s*director/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /\bmaster\b/.test(d)
  );
}

function userFacingError(error, fallback) {
  const msg = String(error?.message || '').trim();
  if (!msg) return fallback;
  if (/validation failed|enum value for path|cast to ObjectId failed/i.test(msg)) {
    return fallback;
  }
  return msg;
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: userFacingError(error, fallback),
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
  if (canAccessAssignments(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Contracts, Rotation & Planner',
    requiredRoles: ASSIGNMENT_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteAssignments(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    message: 'Role not permitted for this action',
    requiredRoles: ASSIGNMENT_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/assignments
 * Employment Contracts, Contract Templates, Rotation Overview,
 * and Gantt Planner all read this payload. Overdue Rotations:
 * GET /api/assignments?overdue=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await getAssignments(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /assignments]', error);
    return sendError(res, error, 'Failed to load assignments');
  }
});

/**
 * POST /api/assignments
 * Existing Assignment write (create, or update when id is present).
 * Officer / Senior Officer / Crew Manager.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await upsertAssignment(clientId, req.body || {}, getActor(req), req.params || {});
    const status = result.statusCode || (result.duplicate ? 200 : 201);
    return res.status(status).json(result);
  } catch (error) {
    console.error('[POST /assignments]', error);
    if (error.code === 11000) {
      return res.status(409).json({ ok: false, error: 'Contract ID already exists. Please retry.' });
    }
    return sendError(res, error, 'Failed to save assignment');
  }
});

/**
 * POST /api/assignments/:id/submit — F06 approval chain
 */
router.post('/:id/submit', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await submitAssignmentForApproval(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /assignments/:id/submit]', error);
    return sendError(res, error, 'Failed to submit assignment');
  }
});

/**
 * PUT /api/assignments
 * Existing Assignment update of the same record.
 */
router.put('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateAssignment(clientId, req.body || {}, getActor(req), req.params || {});
    return res.json(result);
  } catch (error) {
    console.error('[PUT /assignments]', error);
    return sendError(res, error, 'Failed to update assignment');
  }
});

module.exports = router;
