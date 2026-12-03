/**
 * FLOW F39 — MEDICAL, PROVISIONS & PHARMACY ROUTE
 * Mounted at /api/medical
 *
 * Endpoints:
 *   GET    /api/medical                                       List all medical records (shared across portals)
 *   GET    /api/medical?status=pending                        Pending records (Crewing Officer only)
 *   GET    /api/medical?status=completed&includeHistory=true  Completed / closed history (HR Director, DPA, Master)
 *   GET    /api/medical/:id                                   Single medical record details
 *   POST   /api/medical                                       Create medical record (HR Director / Master) -> 201
 *   POST   /api/medical/:id/complete                          Execute completion with cascade (Master) -> 200
 *   POST   /api/medical/:id/verify                            Verify record (HR Director) -> 200
 *   POST   /api/medical/:id/close                             Close record -> 200 (final state: closed)
 *   POST   /api/medical/:id/assign                            Assign case (Crewing Officer) -> 200
 *
 * Response format: { ok: true, data, message? } | { ok: false, error, message? }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { resolvePortalRole, ROLES } = require('../config/roles');
const {
  listMedicalRecords,
  getMedicalRecordById,
  createMedicalRecord,
  completeMedicalRecord,
  verifyMedicalRecord,
  closeMedicalRecord,
  assignMedicalRecord,
} = require('../services/medicalService');

/**
 * Strict authentication middleware for medical:
 * Returns HTTP 401 with { ok: false, error: 'Not authenticated' } when token is missing/invalid
 */
function medicalAuth(req, res, next) {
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
    const vesselId = vessel && typeof vessel === 'object' ? vessel._id || vessel : vessel;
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

  if (portalHeader === 'hr-director' || portalHeader === 'hr_director') {
    role = ROLES.HR_DIRECTOR;
  } else if (portalHeader === 'crewing-manager' || portalHeader === 'crewing_manager') {
    role = ROLES.CREWING_MANAGER;
  } else if (portalHeader === 'senior-crewing-officer' || portalHeader === 'senior_crewing_officer') {
    role = ROLES.SENIOR_CREWING_OFFICER;
  } else if (portalHeader === 'crewing-officer' || portalHeader === 'crewing_officer') {
    role = ROLES.CREWING_OFFICER;
  } else if (portalHeader === 'master' || portalHeader === 'vessel-master') {
    role = ROLES.MASTER;
  } else if (portalHeader === 'dpa' || portalHeader === 'qhse') {
    role = ROLES.DPA;
  } else if (portalHeader === 'md' || portalHeader === 'md-director' || portalHeader === 'md_director') {
    role = ROLES.MD_DIRECTOR;
  }

  return {
    role,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    name: req.user?.fullName || req.user?.name || req.user?.staffName || 'HR Director',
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
 * GET /api/medical
 * List medical records across portals
 */
router.get('/', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await listMedicalRecords(clientId, req.query, actor);
    return res.status(200).json({
      ok: true,
      data,
      count: data.length,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to fetch medical records');
  }
});

/**
 * GET /api/medical/:id
 * Single medical record details
 */
router.get('/:id', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await getMedicalRecordById(clientId, req.params.id, actor);
    return res.status(200).json({
      ok: true,
      data,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to fetch medical record');
  }
});

/**
 * POST /api/medical
 * Create a new medical case (HR Director / Master)
 * Returns 201 on success (or 200 on duplicate idempotency match)
 */
router.post('/', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const result = await createMedicalRecord(clientId, req.body, actor);

    const statusCode = result.isDuplicate ? 200 : 201;
    return res.status(statusCode).json({
      ok: true,
      data: result.record,
      isDuplicate: result.isDuplicate,
      message: result.message,
    });
  } catch (error) {
    return sendError(res, error, 'Failed to create medical record');
  }
});

/**
 * POST /api/medical/:id/complete
 * Execute vessel completion with automatic cascade (Master)
 * Returns 200 on success
 */
router.post('/:id/complete', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await completeMedicalRecord(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Medical execution completed onboard. Cascade executed.',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to complete medical record');
  }
});

/**
 * POST /api/medical/:id/verify
 * Verifier: HR Director
 */
router.post('/:id/verify', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await verifyMedicalRecord(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Medical record verified successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to verify medical record');
  }
});

/**
 * POST /api/medical/:id/close
 * Close case: HR Director (Final State: status = 'closed')
 */
router.post('/:id/close', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await closeMedicalRecord(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Medical case closed. Final state reached.',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to close medical record');
  }
});

/**
 * POST /api/medical/:id/assign
 * Assigner: Crewing Officer
 */
router.post('/:id/assign', medicalAuth, async (req, res) => {
  try {
    const clientId = await getClientId(req);
    const actor = getActor(req);
    const data = await assignMedicalRecord(clientId, req.params.id, req.body, actor);
    return res.status(200).json({
      ok: true,
      data,
      message: 'Medical record assigned successfully',
    });
  } catch (error) {
    return sendError(res, error, 'Failed to assign medical record');
  }
});

module.exports = router;

