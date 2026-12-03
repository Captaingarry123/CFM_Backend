/**
 * F12 — Fleet Map / Positions
 * Mounted at /api/vessels
 *
 *   GET  /api/vessels/positions
 *   GET  /api/vessels/positions?includeHistory=true
 *   GET  /api/vessels/positions?status=pending          empty (N/A)
 *   POST /api/vessels/positions                         403 — computed, no create
 *
 * Positions are derived from VesselLoginSession / VesselUser.location.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const { isVesselMaster, isHod } = require('../utils/crewChangeRoles');
const {
  canReadPositions,
  getVesselPositions,
  stripClientOwnedFields,
} = require('../services/vesselPositionService');

const router = express.Router();

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function positionsAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return notAuthenticated(res);
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return notAuthenticated(res);
  }
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client?._id || vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function forbidden(res, message = 'Role not permitted for this action') {
  return res.status(403).json({
    ok: false,
    error: message,
    message,
  });
}

function designationAllowsRead(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /managing\s*director|\bmd\b/.test(d)
    || /fleet\s*director/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
    || /crewing\s*officer|crew\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /\bmaster\b/.test(d)
    || /\bhod\b|head of (department|dept)/.test(d)
  );
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'vessel') return true;
  if (!req.user?.isStaff && (req.userType === 'client' || req.userType === 'operation')) return true;
  const role = getRole(req);
  if (canReadPositions(role) || designationAllowsRead(req)) return true;
  return forbidden(res, 'Not authorized to view vessel positions');
}

function listActor(req) {
  const role = getRole(req);
  const vesselBoundRole = req.userType === 'vessel' || isHod(req.user, req.userType) || role === ROLES.HOD;
  const master = req.userType === 'vessel' && (
    isVesselMaster(req.user, req.userType) || role === ROLES.MASTER || vesselBoundRole
  );
  const ownVesselId = req.userType === 'vessel'
    ? (req.user?.vessel?._id || req.user?.vessel || null)
    : null;
  const assigned = Array.isArray(req.user?.assignedVesselIds)
    ? req.user.assignedVesselIds
    : [];

  let boundVesselIds = [];
  if (req.userType === 'vessel') boundVesselIds = ownVesselId ? [String(ownVesselId)] : [];
  else if (isHod(req.user, req.userType) || role === ROLES.HOD) {
    boundVesselIds = assigned.map((id) => String(id));
  }

  return {
    role,
    userType: req.userType || '',
    isVesselBound: Boolean(master || (req.userType === 'vessel') || isHod(req.user, req.userType)),
    boundVesselIds,
  };
}

router.use(positionsAuth);
router.use(attachPortalRole);

/**
 * F23 — Vessel register list for portal dropdowns
 * GET /api/vessels
 */
router.get('/', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const { listClientVessels } = require('../services/vesselListService');
    const result = await listClientVessels(clientId, req.user || {});
    return res.json(result);
  } catch (error) {
    console.error('[vessels] GET / error:', error);
    const status = error.status || 500;
    const message = error.message || 'Failed to load vessels';
    return res.status(status).json({ ok: false, error: message, message });
  }
});

router.get('/positions', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await getVesselPositions(clientId, req.query || {}, listActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[vessels/positions] GET error:', error);
    const status = error.status || 500;
    const message = error.message || 'Failed to load vessel positions';
    return res.status(status).json({ ok: false, error: message, message });
  }
});

/**
 * Computed module. No role may create a position row.
 * Protected fields in the body are stripped and never written.
 */
router.post('/positions', (req, res) => {
  stripClientOwnedFields(req.body || {});
  return forbidden(res, 'Vessel positions are computed and cannot be created');
});

module.exports = router;
