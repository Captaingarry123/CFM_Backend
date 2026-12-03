/**
 * Phase 4 — Payroll, Wages & Allotments
 * Mounted at /api/payroll
 *
 *   GET  /api/payroll                         Wage Overview / Budget / Summary /
 *                                            Overtime / Cost Variance / Wage Scale /
 *                                            Wage Adjustments / Payroll Reports
 *   GET  /api/payroll?page=&limit=            Process Allotment / Allotments
 *   GET  /api/payroll?includeHistory=true     History
 *   POST /api/payroll                         Overtime Records / New Entry
 *
 * Write: HR Director, Officer
 * Read:  + Crew Manager, Crew Superintendent, Senior Officer, Managing Director
 *
 * Same Payroll collection for every portal. Response: { ok: true, data }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  PAYROLL_READ_ROLES,
  PAYROLL_WRITE_ROLES,
  PAYROLL_PROCESS_ROLES,
  canAccessPayroll,
  canWritePayroll,
  canProcessPayroll,
  listPayroll,
  getPayrollById,
  upsertPayroll,
  submitPayroll,
  markProcessed,
  markPaid,
} = require('../services/payrollService');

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
    assignedVessels: req.user?.assignedVessels || [],
    assignedVesselIds: req.user?.assignedVesselIds
      || (Array.isArray(req.user?.assignedVessels)
        ? req.user.assignedVessels.map((v) => v._id || v.id || v)
        : []),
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
      || /hr\s*director|human\s*resources/.test(d);
  }
  return (
    /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /managing\s*director|\bmd\b|md\s*director/.test(d)
  );
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

function assertPortalUser(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'client' || req.userType === 'operation' || req.userType === 'vessel') {
    return true;
  }
  res.status(403).json({ ok: false, error: 'Access denied', message: 'Access denied' });
  return null;
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canAccessPayroll(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Wage & Payroll',
    message: 'Not authorized to view Wage & Payroll',
    requiredRoles: PAYROLL_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertProcess(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canProcessPayroll(role, req.userType)) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to process payroll payment',
    message: 'Not authorized to process payroll payment',
    requiredRoles: PAYROLL_PROCESS_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWritePayroll(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to write Wage & Payroll',
    message: 'Not authorized to write Wage & Payroll',
    requiredRoles: PAYROLL_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/payroll
 * Wage Overview, Budget Overview, Payroll Summary, Overtime, Cost Variance,
 * Wage Scale, Wage Adjustments, Payroll Reports, Wages Overview.
 * Process Allotment / Allotments: ?page=&limit=
 * History: ?includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await listPayroll(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /payroll]', error);
    return sendError(res, error, 'Failed to load Wage & Payroll');
  }
});

/**
 * POST /api/payroll
 * Overtime Records, New Entry.
 * HR Director / Officer.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await upsertPayroll(clientId, req.body || {}, getActor(req), req.params || {});
    const created = !extractExisting(req.body);
    return res.status(created ? 201 : 200).json(result);
  } catch (error) {
    console.error('[POST /payroll]', error);
    return sendError(res, error, 'Failed to save payroll record');
  }
});

function extractExisting(body = {}) {
  return Boolean(body.id || body._id || body.payrollId);
}

router.get('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await getPayrollById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /payroll/:id]', error);
    return sendError(res, error, 'Failed to load payroll record');
  }
});

router.post('/:id/submit', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await submitPayroll(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /payroll/:id/submit]', error);
    return sendError(res, error, 'Failed to submit payroll');
  }
});

router.post('/:id/process', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertProcess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await markProcessed(clientId, req.params.id, getActor(req), req.body || {});
    return res.json(result);
  } catch (error) {
    console.error('[POST /payroll/:id/process]', error);
    return sendError(res, error, 'Failed to process payroll');
  }
});

router.post('/:id/paid', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertProcess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await markPaid(clientId, req.params.id, getActor(req), req.body || {});
    return res.json(result);
  } catch (error) {
    console.error('[POST /payroll/:id/paid]', error);
    return sendError(res, error, 'Failed to mark payroll paid');
  }
});

module.exports = router;
