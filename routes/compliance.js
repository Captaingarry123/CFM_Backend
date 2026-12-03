/**
 * STEP 11 — STCW / MLC / Flag / PSC Compliance (Phase 1)
 * Mounted at /api/compliance
 *
 * Spec sections (all GET, same shared data):
 *   Compliance → Readiness Check          → GET /api/compliance
 *   Compliance → Generate Document Pack   → GET /api/compliance
 *
 * Read: Coordinator, Officer, Senior Officer, Superintendent, Manager,
 *       HR Director, Fleet Director, MD, DPA
 * Write: Senior Officer is the domain writer — Phase 1 does NOT invent
 *        POST /api/compliance or POST /api/compliance/document-pack.
 */

const express = require('express');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  COMPLIANCE_READ_ROLES,
  roleAllowed,
  getCompliance,
  stripClientOwnedFields,
} = require('../services/complianceService');
const { ROLES } = require('../config/roles');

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

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /fleet\s*director/.test(d)
    || /managing\s*director|\bmd\b|md\s*director/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
  );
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

function getScope(req) {
  const role = getRole(req);
  const scope = { role, userType: req.userType || '' };
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
    if (vesselId) scope.vesselId = vesselId;
    if (req.user?.crewRef) scope.crewMemberIds = [String(req.user.crewRef)];
  }
  if (role === ROLES.MASTER || role === ROLES.HOD) {
    const vessel = req.user?.vessel || req.user?.activeStaffVesselId;
    const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
    if (vesselId) scope.vesselId = vesselId;
  }
  return scope;
}

function rejectWrite(req, res) {
  stripClientOwnedFields(req.body || {});
  res.status(403).json({
    ok: false,
    message: 'Role not permitted for this action',
    error: 'Role not permitted for this action',
  });
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (roleAllowed(role, COMPLIANCE_READ_ROLES) || designationAllows(req)) {
    return true;
  }
  res.status(403).json({
    message: 'Not authorized to view STCW / MLC / Flag / PSC Compliance',
    requiredRoles: COMPLIANCE_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/compliance
 * Shared readiness + document-pack payload for every permitted portal.
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const result = await getCompliance(clientId, req.query || {}, getScope(req));
    res.json(result);
  } catch (error) {
    console.error('[compliance] GET / error:', error);
    res.status(error.status || 500).json({
      message: error.message || 'Failed to load compliance',
    });
  }
});

router.post('/', rejectWrite);
router.put('/', rejectWrite);
router.patch('/', rejectWrite);
router.delete('/', rejectWrite);

module.exports = router;
