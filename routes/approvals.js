/**
 * STEP 14 — Approval Workflow (Phase 1)
 * Mounted at /api/approvals
 *
 *   POST /api/approvals                         Create draft approval request
 *   GET  /api/approvals/inbox                   Current step-holder inbox
 *   GET  /api/approvals?status=pending          Pending list (shared collection)
 *   GET  /api/approvals?includeHistory=true     Approved History
 *   GET  /api/approvals/:id
 *   POST /api/approvals/:id/submit              Submit draft → approval chain
 *   POST /api/approvals/:id/act                 { approved: true } | { approved: false }
 *
 * Only the current step-holder may act. Later approvers → HTTP 403.
 * All permitted portals read the same Approval records.
 */

const express = require('express');
const router = express.Router();
const { auth, clientAuth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  APPROVAL_READ_ROLES,
  canAccessApprovals,
  createApproval,
  submitApproval,
  listApprovals,
  listApprovalInbox,
  getApprovalById,
  actOnApproval,
} = require('../services/approvalService');

const router_ = router;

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
    isStaff: Boolean(req.user?.isStaff),
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    assignedVesselIds: Array.isArray(req.user?.assignedVesselIds) ? req.user.assignedVesselIds : [],
  };
}

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /crewing|crew\s*manager|crew\s*sup|coordinator|officer|director|manager|superintendent|hr|fleet|dpa|\bmd\b/.test(
      d
    )
  );
}

function assertAccess(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType !== 'client' && req.userType !== 'operation') {
    res.status(403).json({ ok: false, message: 'Access denied' });
    return null;
  }
  if (!req.user?.isStaff && req.userType === 'client') {
    return true;
  }
  const role = getRole(req);
  if (canAccessApprovals(role) || designationAllows(req)) {
    return true;
  }
  res.status(403).json({
    ok: false,
    message: 'Not authorized to access Approvals',
    requiredRoles: APPROVAL_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    message: error.message || fallback,
  });
}

router.use(auth);
router.use(clientAuth);
router.use(attachPortalRole);

/**
 * GET /api/approvals
 * Pending: ?status=pending
 * History: ?includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await listApprovals(clientId, req.query || {}, getActor(req));
    return res.json({
      ...result,
      success: true,
    });
  } catch (error) {
    console.error('[GET /approvals]', error);
    return sendError(res, error, 'Failed to list approvals');
  }
});

/**
 * GET /api/approvals/inbox — current step-holder only
 */
router.get('/inbox', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await listApprovalInbox(clientId, req.query || {}, getActor(req));
    return res.json({ ...result, success: true });
  } catch (error) {
    console.error('[GET /approvals/inbox]', error);
    return sendError(res, error, 'Failed to load approval inbox');
  }
});

/**
 * POST /api/approvals — create draft (F02 Part 1)
 */
router.post('/', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await createApproval(clientId, req.body || {}, getActor(req));
    return res.status(result.duplicate ? 200 : 201).json({
      ...result,
      success: true,
      message: result.duplicate ? 'Existing draft returned' : 'Approval request saved',
    });
  } catch (error) {
    console.error('[POST /approvals]', error);
    return sendError(res, error, 'Failed to create approval');
  }
});

/**
 * GET /api/approvals/:id
 */
router.get('/:id', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await getApprovalById(clientId, req.params.id, getActor(req));
    return res.json({ ...result, success: true });
  } catch (error) {
    console.error('[GET /approvals/:id]', error);
    return sendError(res, error, 'Failed to get approval');
  }
});

/**
 * POST /api/approvals/:id/submit — draft → pending chain (F02 Part 2)
 */
router.post('/:id/submit', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await submitApproval(clientId, req.params.id, getActor(req));
    return res.json({
      ...result,
      success: true,
      message: result.alreadySubmitted
        ? 'Already submitted for approval'
        : 'Submitted for approval',
    });
  } catch (error) {
    console.error('[POST /approvals/:id/submit]', error);
    return sendError(res, error, 'Failed to submit approval');
  }
});

/**
 * POST /api/approvals/:id/act
 * Body: { approved: true } | { approved: false } | { action: 'approved' | 'rejected' }
 * Optional: comments / reason (not required unless provided)
 */
router.post('/:id/act', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await actOnApproval(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );
    const messages = {
      rejected: 'Approval rejected',
      step_approved: 'Step approved. Forwarded to next approver.',
      approved: 'Approval complete. Crew change is approved.',
    };
    return res.json({
      ...result,
      success: true,
      message: messages[result.approvalResult] || 'Approval updated',
    });
  } catch (error) {
    console.error('[POST /approvals/:id/act]', error);
    return sendError(res, error, 'Failed to act on approval');
  }
});

module.exports = router_;
