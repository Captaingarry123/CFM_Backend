/**
 * FLOW F38 — INSURANCE & P&I ROUTE
 * Mounted at /api/insurance
 *
 * Endpoints:
 *   GET    /api/insurance                                      List all policies (shared across portals)
 *   GET    /api/insurance?status=pending                       Pending policies (HR Director only)
 *   GET    /api/insurance?status=completed&includeHistory=true Completed / expired history (HR Director, Crewing Manager, MD)
 *   GET    /api/insurance/:id                                  Single policy details
 *   POST   /api/insurance                                      Create insurance policy (HR Director / Crewing Manager) -> 201
 *   POST   /api/insurance/:id/verify                           Verify policy (Crewing Manager) -> 200
 *   POST   /api/insurance/:id/expire                           Expire policy -> 200 (final state: expired)
 *   PATCH  /api/insurance/:id                                  Update policy fields -> 200
 *
 * Response format: { ok: true, data, message? } | { ok: false, error, message? }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { resolvePortalRole, ROLES } = require('../config/roles');
const {
  listInsurancePolicies,
  getInsurancePolicyById,
  createInsurancePolicy,
  verifyInsurancePolicy,
  expireInsurancePolicy,
  updateInsurancePolicy,
} = require('../services/insuranceService');

/**
 * Strict authentication middleware for insurance:
 * Returns HTTP 401 with { ok: false, error: 'Not authenticated' } when token is missing/invalid
 */
function insuranceAuth(req, res, next) {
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

async function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object' && vessel.client) return vessel.client;
    const vesselId = vessel && typeof vessel === 'object' ? (vessel._id || vessel) : vessel;
    if (!vesselId) return null;
    const Vessel = require('../models/Vessel');
    const doc = await Vessel.findById(vesselId).select('client').lean();
    return doc?.client || null;
  }
  if (req.user?.client) return req.user.client;
  return req.user?._id || null;
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId =
    req.user?.vesselId ||
    (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel) ||
    req.user?.activeStaffVesselId ||
    null;

  let role = req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
  const portalHeader = String(
    req.header('x-portal-role') ||
    req.header('x-portal-slug') ||
    req.query.portalRole ||
    ''
  ).trim().toLowerCase();

  if (portalHeader === 'crewing-manager' || portalHeader === 'crewing_manager') {
    role = ROLES.CREWING_MANAGER;
  } else if (portalHeader === 'hr-director' || portalHeader === 'hr_director') {
    role = ROLES.HR_DIRECTOR;
  } else if (portalHeader === 'md' || portalHeader === 'md-director' || portalHeader === 'md_director') {
    role = ROLES.MD_DIRECTOR;
  }

  return {
    role,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    name: req.user?.fullName || req.user?.name || req.user?.staffName || 'Crewing Manager',
    vesselId,
    vesselName: req.user?.vesselName || (vessel && typeof vessel === 'object' ? vessel.name : '') || '',
  };
}

function sendError(res, error, fallback = 'Operation failed') {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

/**
 * GET /api/insurance
 * List policies across portals
 */
router.get('/', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await listInsurancePolicies(clientId, req.query, actor);
    return res.status(200).json({
      ok: true,
      data,
      count: data.length,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to fetch insurance policies');
  }
});

/**
 * GET /api/insurance/:id
 * Retrieve single policy
 */
router.get('/:id', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await getInsurancePolicyById(clientId, req.params.id, actor);
    return res.status(200).json({
      ok: true,
      data,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to fetch insurance policy details');
  }
});

/**
 * POST /api/insurance
 * Create insurance policy (HR Director / Crewing Manager)
 * PASS: 201 { ok: true, data: { ... } }
 */
router.post('/', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const result = await createInsurancePolicy(clientId, req.body, actor);

    // Duplicate submissions return existing record
    if (result.isDuplicate) {
      return res.status(200).json({
        ok: true,
        data: result.record,
        isDuplicate: true,
        message: result.message,
      });
    }

    return res.status(201).json({
      ok: true,
      data: result.record,
      message: result.message || 'Insurance policy created successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to create insurance policy');
  }
});

/**
 * POST /api/insurance/:id/verify
 * Verify policy (Verifier: Crewing Manager)
 */
router.post('/:id/verify', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await verifyInsurancePolicy(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Insurance policy verified successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to verify insurance policy');
  }
});

/**
 * POST /api/insurance/:id/expire
 * Expire policy (Final state: expired)
 */
router.post('/:id/expire', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await expireInsurancePolicy(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Insurance policy expired successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to expire insurance policy');
  }
});

/**
 * PATCH /api/insurance/:id
 * Update policy
 */
router.patch('/:id', insuranceAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await updateInsurancePolicy(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Insurance policy updated successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to update insurance policy');
  }
});

module.exports = router;

