/**
 * STEP 19 — Manning Plan & Pool (Phase 1)
 * Mounted at /api/manning
 *
 *   GET  /api/manning                 Manning Status / Requirements / Crew Pool /
 *                                    Officers / Ratings / Available /
 *                                    Availability Matrix / Skills Matching /
 *                                    Pool Analytics / Vessel Manning Detail
 *                                    (Crew Manifest, Manning Scale, Position Matrix,
 *                                     Crew Change Plan, Compliance)
 *   GET  /api/manning?page=&limit=    All Crew pagination
 *   PUT  /api/manning                 Update Manning Scale
 *   POST /api/manning                 Update Manning Scale (documented alternate)
 *
 * Write: Crew Manager, Crew Superintendent
 * Read:  Fleet Director, HR Director, Crew Manager, Crew Superintendent,
 *        Senior Officer, Officer, DPA
 *
 * Same Vessel.manningScale + Assignment + CrewMember data for every portal.
 * Do not invent GET /api/manning?status=available.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  MANNING_READ_ROLES,
  MANNING_WRITE_ROLES,
  canAccessManning,
  canWriteManning,
  getManning,
  updateManningScale,
} = require('../services/manningService');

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
  const vesselId = vessel && typeof vessel === 'object' ? (vessel._id || vessel.id) : vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId: vesselId || req.user?.activeStaffVesselId || null,
    vesselIds: req.userType === 'vessel' && vesselId ? [vesselId] : [],
  };
}

function designationAllows(req, mode = 'read') {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    return /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d);
  }
  return (
    /crewing\s*manager|crew\s*manager/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /fleet\s*director/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crewing\s*officer/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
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
  if (canAccessManning(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Manning Plan & Pool',
    requiredRoles: MANNING_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteManning(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    requiredRoles: MANNING_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/manning
 * Shared Manning Status, Requirements, Crew Pool, Availability Matrix,
 * Skills Matching, Pool Analytics, and Vessel Manning Detail.
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await getManning(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /manning]', error);
    return sendError(res, error, 'Failed to load Manning Plan & Pool');
  }
});

/**
 * PUT /api/manning
 * Update Manning Scale — Crew Manager / Crew Superintendent.
 */
router.put('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateManningScale(clientId, req.body || {}, getActor(req), req.query || {});
    return res.json(result);
  } catch (error) {
    console.error('[PUT /manning]', error);
    return sendError(res, error, 'Failed to update Manning Scale');
  }
});

/**
 * POST /api/manning
 * Same Update Manning Scale contract as PUT.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateManningScale(clientId, req.body || {}, getActor(req), req.query || {});
    const status = result.statusCode || (result.created ? 201 : 200);
    return res.status(status).json(result);
  } catch (error) {
    console.error('[POST /manning]', error);
    return sendError(res, error, 'Failed to update Manning Scale');
  }
});

module.exports = router;
