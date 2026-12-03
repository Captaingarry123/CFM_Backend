/**
 * STEP 31 — Audit Log / Activity History
 * Mounted at /api/audit
 *
 *   GET /api/audit     Activity History (read-only)
 *
 * Read: MD, Directors (HR / Fleet / Tech), DPA, Crewing Manager.
 * Unauthorized roles receive 403.
 * Entries are created only by audit middleware — not by this router.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  AUDIT_READ_ROLES,
  canReadAudit,
  listAudit,
  assertManualCreateForbidden,
} = require('../services/auditService');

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

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /managing\s*director|\bmd\b|md\s*director/.test(d)
    || /fleet\s*director/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /tech(nical)?\s*director/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator|doc\s*controller/.test(d)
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

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canReadAudit(role) || designationAllows(req)) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Audit Log',
    message: 'Not authorized to view Audit Log',
    requiredRoles: AUDIT_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/audit
 * Audit / Activity History — same HttpAudit collection for every portal.
 */
router.get('/', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    const result = await listAudit(clientId, req.query || {}, {
      role: getRole(req),
      userType: req.userType || '',
      userId: req.user?._id || null,
    });
    return res.json(result);
  } catch (error) {
    console.error('[GET /audit]', error && error.message);
    return sendError(res, error, 'Failed to load Audit Log');
  }
});

/**
 * POST /api/audit — forbidden. Entries are created only by audit middleware.
 */
router.post('/', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    assertManualCreateForbidden();
    return res.json({ ok: true });
  } catch (error) {
    if (error.status === 403) {
      return res.status(403).json({
        ok: false,
        error: error.message,
        message: error.message,
      });
    }
    console.error('[POST /audit]', error && error.message);
    return sendError(res, error, 'Failed to create audit entry');
  }
});

module.exports = router;
