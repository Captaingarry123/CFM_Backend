const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  BUDGET_READ_ROLES,
  BUDGET_WRITE_ROLES,
  canAccessBudget,
  canWriteBudget,
  listBudget,
  getVariance,
  createExpense,
  submitExpenseForApproval,
} = require('../services/budgetService');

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
  const vesselId = req.user?.vesselId
    || (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel)
    || req.user?.activeVesselId
    || null;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId,
  };
}

function designationAllows(req, mode = 'read') {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    return /crewing\s*manager|crew\s*manager/.test(d)
      || /hr\s*director|human\s*resources/.test(d);
  }
  return (
    /crewing\s*manager|crew\s*manager/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /managing\s*director|\bmd\b|md\s*director/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*officer|crew\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /\bmaster\b/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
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
  if (canAccessBudget(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Budget / Cost & Expenses',
    message: 'Not authorized to view Budget / Cost & Expenses',
    requiredRoles: BUDGET_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteBudget(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to write Budget / Cost & Expenses',
    message: 'Not authorized to write Budget / Cost & Expenses',
    requiredRoles: BUDGET_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/budget/variance
 * varianceUSD = allocatedUSD - spentUSD (approved expenses only)
 */
router.get('/variance', async (req, res) => {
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
    const result = await getVariance(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /budget/variance]', error);
    return sendError(res, error, 'Failed to load budget variance');
  }
});

/**
 * POST /api/budget
 * Save draft budget / expense request (F26). Use POST /api/budget/:id/submit to start approval.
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
    const result = await createExpense(
      clientId,
      req.body || {},
      getActor(req),
      {
        idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey,
        saveAsDraft: true,
      }
    );
    return res.status(201).json(result);
  } catch (error) {
    console.error('[POST /budget]', error);
    return sendError(res, error, 'Failed to create budget request');
  }
});

/**
 * POST /api/budget/:id/submit
 * Submit a draft expense for the approval chain.
 */
router.post('/:id/submit', async (req, res) => {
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
    const result = await submitExpenseForApproval(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /budget/:id/submit]', error);
    return sendError(res, error, 'Failed to submit budget request');
  }
});

/**
 * POST /api/budget/expenses
 * Crew Manager / HR Director. Expense starts pending + approval chain.
 */
router.post('/expenses', async (req, res) => {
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
    const result = await createExpense(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey }
    );
    return res.json(result);
  } catch (error) {
    console.error('[POST /budget/expenses]', error);
    return sendError(res, error, 'Failed to create expense');
  }
});

/**
 * GET /api/budget
 * Overview / Budget Tracking. ?status=pending → Pending Invoices.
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
    const result = await listBudget(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /budget]', error);
    return sendError(res, error, 'Failed to load Budget / Cost & Expenses');
  }
});

module.exports = router;
