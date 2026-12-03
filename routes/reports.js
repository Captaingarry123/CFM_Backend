/**
 * STEP 12 + STEP 29 — Reports (Phase 1)
 * Mounted at /api/reports
 *
 *   GET  /api/reports                         Report List → { ok: true, data: [...] }
 *   GET  /api/reports?section=dashboard       Quick Reports / Dashboard / Trends
 *   GET  /api/reports?includeHistory=true     Report History
 *   POST /api/reports/generate                Custom Report Builder (async)
 *   GET  /api/reports/:id                     Poll until status = ready
 *   GET  /api/reports/:id/download            PDF / XLSX / CSV
 *
 * Read: all portal roles (same shared data).
 * Generate: same, except financial → MD / HR Director / Crewing Manager.
 * Vessel-scoped users keep their existing vessel scope.
 * Response: { ok: true, data } | { ok: false, error }
 */

const express = require('express');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  REPORT_ACCESS_ROLES,
  canAccessReports,
  getReports,
  getReportById,
  getReportDownload,
  generateReport,
  retryReport,
} = require('../services/reportService');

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

function getActor(req) {
  return {
    staffId: req.user?.staffId || req.user?._id || null,
    userId: req.user?._id || null,
    staffName:
      req.user?.staffName
      || req.user?.fullName
      || req.user?.name
      || '',
    userType: req.userType || '',
  };
}

function getScope(req) {
  const role = getRole(req);
  const scope = { role, userType: req.userType || '' };

  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
    if (vesselId) scope.vesselId = vesselId;
  }

  return scope;
}

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /crewing|crew\s*manager|crew\s*sup|coordinator|officer|director|manager|superintendent|master|hr|fleet|dpa|ops|port\s*captain|tech/.test(
      d
    )
  );
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
    ...(error.reportStatus ? { status: error.reportStatus } : {}),
  });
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
  res.status(403).json({ ok: false, error: 'Access denied', message: 'Access denied' });
  return null;
}

function assertAccess(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canAccessReports(role) || designationAllows(req)) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to access Reports',
    message: 'Not authorized to access Reports',
    requiredRoles: REPORT_ACCESS_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/reports
 * Report List: { ok: true, data: [...] }
 * Analytics: ?section=dashboard|quick-reports|monthly-trends|vessel-performance
 * History: ?includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await getReports(clientId, req.query || {}, getScope(req));
    res.json(result);
  } catch (error) {
    console.error('[reports] GET / error:', error);
    return sendError(res, error, 'Failed to load reports');
  }
});

/**
 * POST /api/reports
 * F17 create. Same production generator as /generate. Returns 201 when a job is queued.
 * An in-flight duplicate returns 200 with the existing reportId.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await generateReport(
      clientId,
      req.body || {},
      getActor(req),
      getScope(req)
    );
    res.status(result.duplicate ? 200 : 201).json({ ok: true, data: result.data });
  } catch (error) {
    console.error('[reports] POST / error:', error);
    return sendError(res, error, 'Failed to create report');
  }
});

/**
 * POST /api/reports/generate
 * Custom Report Builder — async. Returns { ok: true, data: { reportId, status } }.
 * Does not wait for the file; poll GET /api/reports/:id until status = ready.
 */
router.post('/generate', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await generateReport(
      clientId,
      req.body || {},
      getActor(req),
      getScope(req)
    );
    res.status(202).json(result);
  } catch (error) {
    console.error('[reports] POST /generate error:', error);
    return sendError(res, error, 'Failed to generate report');
  }
});

/**
 * POST /api/reports/:id/retry — failed → queued
 */
router.post('/:id/retry', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await retryReport(clientId, req.params.id, getScope(req));
    res.json(result);
  } catch (error) {
    console.error('[reports] POST /:id/retry error:', error);
    return sendError(res, error, 'Failed to retry report');
  }
});

/**
 * GET /api/reports/:id/download
 */
router.get('/:id/download', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const file = await getReportDownload(clientId, req.params.id, getScope(req));
    res.setHeader('Content-Type', file.fileType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.send(file.buffer);
  } catch (error) {
    console.error('[reports] GET /:id/download error:', error);
    return sendError(res, error, 'Failed to download report');
  }
});

/**
 * GET /api/reports/:id — poll until status = ready
 */
router.get('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await getReportById(clientId, req.params.id, getScope(req));
    res.json(result);
  } catch (error) {
    console.error('[reports] GET /:id error:', error);
    return sendError(res, error, 'Failed to load report');
  }
});

module.exports = router;
