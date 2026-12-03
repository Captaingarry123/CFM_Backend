/**
 * F09 — Dashboard & KPI (Phase 1)
 * Mounted at /api/dashboard
 *
 *   GET  /api/dashboard
 *   GET  /api/dashboard?status=pending                         visible to N/A
 *   GET  /api/dashboard?status=completed&includeHistory=true   all roles (scoped)
 *   POST /api/dashboard                                        403 — computed, no create
 *
 * Read: MD, Fleet Director, HR Director, DPA, Crewing Manager,
 *       Superintendent, Senior Officer, Officer, Coordinator,
 *       Master / HOD (own vessel only).
 * Record id is computed. No Dashboard collection.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const { isVesselMaster, isHod } = require('../utils/crewChangeRoles');
const {
  DASHBOARD_READ_ROLES,
  canReadDashboard,
  getDashboard,
  stripClientOwnedFields,
} = require('../services/dashboardService');

const router = express.Router();

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function dashboardAuth(req, res, next) {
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
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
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

function forbidden(res, message = 'Role not permitted for this action') {
  return res.status(403).json({
    ok: false,
    error: message,
    message,
  });
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canReadDashboard(role) || designationAllowsRead(req)) return true;
  return forbidden(res, 'Not authorized to view Dashboard');
}

function listActor(req) {
  const role = getRole(req);
  const master = req.userType === 'vessel' && (
    isVesselMaster(req.user, req.userType) || role === ROLES.MASTER
  );
  const hod = isHod(req.user, req.userType) || role === ROLES.HOD;
  const ownVesselId = req.userType === 'vessel'
    ? (req.user?.vessel?._id || req.user?.vessel || null)
    : null;
  const assigned = Array.isArray(req.user?.assignedVesselIds)
    ? req.user.assignedVesselIds
    : [];

  let boundVesselIds = [];
  if (master) boundVesselIds = ownVesselId ? [String(ownVesselId)] : [];
  else if (hod) boundVesselIds = assigned.map((id) => String(id));

  return {
    role,
    userType: req.userType || '',
    isVesselBound: Boolean(master || hod),
    boundVesselIds,
  };
}

router.use(dashboardAuth);
router.use(attachPortalRole);

/**
 * GET /api/dashboard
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
    const result = await getDashboard(clientId, req.query || {}, listActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[dashboard] GET / error:', error);
    const status = error.status || 500;
    const message = error.message || 'Failed to load dashboard';
    return res.status(status).json({ ok: false, error: message, message });
  }
});

/**
 * POST /api/dashboard
 * Read-only computed module. No role may create a row.
 * status / createdBy / verified in the body are ignored.
 */
router.post('/', (req, res) => {
  stripClientOwnedFields(req.body || {});
  return forbidden(res);
});

module.exports = router;
module.exports.DASHBOARD_READ_ROLES = DASHBOARD_READ_ROLES;
