/**
 * STEP 22 — Training & Competency (Phase 1)
 * Mounted at /api/training
 *
 *   GET  /api/training                      Training Overview / Enrollment & Matrix /
 *                                          Training Matrix / Scheduled / Records /
 *                                          Compliance Matrix / Familiarization /
 *                                          Competency Framework / Assessments
 *   GET  /api/training?status=pending       Pending Approval
 *   GET  /api/training?includeHistory=true  Familiarization History
 *   POST /api/training                      Register Training / Records /
 *                                          Schedule New Training
 *
 * Write: Officer, Master, HOD
 * Read:  DPA, HR Director, Crew Manager, Crew Superintendent,
 *        Senior Officer, Officer, Coordinator, Master, HOD
 *
 * Same Training collection for every portal. Response: { ok: true, data }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  TRAINING_READ_ROLES,
  TRAINING_WRITE_ROLES,
  canAccessTraining,
  canWriteTraining,
  listTraining,
  upsertTraining,
} = require('../services/trainingService');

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
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
  };
}

function designationAllows(req, mode = 'read') {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    if (/senior\s*crewing|sr\.?\s*crewing/.test(d)) return false;
    return /crewing\s*officer/.test(d)
      || /\bmaster\b/.test(d)
      || /\bhod\b|head of (department|dept)/.test(d)
      || /chief\s*officer/.test(d)
      || /chief\s*engineer/.test(d);
  }
  return (
    /crewing\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /\bmaster\b/.test(d)
    || /\bhod\b|head of (department|dept)/.test(d)
    || /chief\s*officer/.test(d)
    || /chief\s*engineer/.test(d)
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
  if (canAccessTraining(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Training & Competency',
    requiredRoles: TRAINING_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteTraining(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to write Training & Competency',
    requiredRoles: TRAINING_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/training
 * Training Overview, Enrollment & Matrix, Training Matrix, Scheduled,
 * Records, Compliance Matrix, Familiarization & Eval, Competency.
 * Pending Approval: ?status=pending
 * History: ?includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await listTraining(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /training]', error);
    return sendError(res, error, 'Failed to load Training & Competency');
  }
});

/**
 * POST /api/training
 * Register Training, Records write, Schedule New Training.
 * Officer / Master / HOD.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await upsertTraining(clientId, req.body || {}, getActor(req), req.params || {});
    return res.json(result);
  } catch (error) {
    console.error('[POST /training]', error);
    return sendError(res, error, 'Failed to save training record');
  }
});

module.exports = router;
