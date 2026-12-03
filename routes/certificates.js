/**
 * STEP 23 — Certificates & Expiry (Phase 1)
 * Mounted at /api/certificates
 *
 *   GET  /api/certificates                      Certificates Dashboard
 *   GET  /api/certificates?severity=critical    Critical
 *   GET  /api/certificates?expiringDays=90      Expiring 30d and Expiring 90d
 *   POST /api/certificates                      Renewal Progress / crew / vessel write
 *
 * Write: Officer, Coordinator, Senior Officer
 * Read:  DPA, Master, Crew Manager, Fleet Director,
 *        HR Director, Senior Officer, Officer, Coordinator
 *
 * Same Certificate collection for every portal. Response: { ok: true, data }
 */

const express = require('express');
const multer = require('multer');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  CERTIFICATE_READ_ROLES,
  CERTIFICATE_WRITE_ROLES,
  canAccessCertificates,
  canWriteCertificates,
  listCertificates,
  upsertCertificate,
  submitCertificateForApproval,
  getCertificateScanDownload,
  updateCertificateOnCrew,
  deleteCertificateOnCrew,
} = require('../services/certificateService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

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
    return /crewing\s*officer/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d);
  }
  return (
    /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /fleet\s*director/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /\bmaster\b/.test(d)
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
  if (canAccessCertificates(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Certificates',
    message: 'Not authorized to view Certificates',
    requiredRoles: CERTIFICATE_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canWriteCertificates(role) || designationAllows(req, 'write')) return true;
  res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    message: 'Role not permitted for this action',
    requiredRoles: CERTIFICATE_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/certificates
 * Dashboard, Critical (?severity=critical), Expiring 30d / 90d (?expiringDays=90).
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await listCertificates(clientId, req.query || {}, getActor(req), req.user || {});
    return res.json(result);
  } catch (error) {
    console.error('[GET /certificates]', error);
    return sendError(res, error, 'Failed to load certificates');
  }
});

/**
 * POST /api/certificates
 * Renewal Progress, crew certificate, vessel certificate.
 * Officer / Coordinator / Senior Officer / Crewing Manager.
 */
router.post('/', upload.single('scan'), async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const existingId = req.body?.id || req.body?._id || req.body?.certificateId;
    const result = await upsertCertificate(
      clientId,
      req.body || {},
      getActor(req),
      req.params || {},
      req.file
    );
    const isCreate = !existingId;
    return res.status(isCreate ? 201 : 200).json(result);
  } catch (error) {
    console.error('[POST /certificates]', error);
    return sendError(res, error, 'Failed to save certificate');
  }
});

/**
 * POST /api/certificates/:id/submit
 * F04 — start document_verification approval chain (Coordinator).
 */
router.post('/:id/submit', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const result = await submitCertificateForApproval(
      clientId,
      req.params.id,
      getActor(req)
    );
    return res.json(result);
  } catch (error) {
    console.error('[POST /certificates/:id/submit]', error);
    return sendError(res, error, 'Failed to submit certificate for approval');
  }
});

/**
 * GET /api/certificates/:id/scan
 * Stream uploaded certificate document (private S3 — not public URL).
 */
router.get('/:id/scan', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
    }
    const { stream, contentType, fileName } = await getCertificateScanDownload(
      clientId,
      req.params.id
    );
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(fileName)}"`);
    stream.on('error', (err) => {
      console.error('[GET /certificates/:id/scan] stream error', err && err.message);
      if (!res.headersSent) {
        res.status(502).json({ ok: false, error: 'Failed to read document', message: 'Failed to read document' });
      } else {
        res.end();
      }
    });
    return stream.pipe(res);
  } catch (error) {
    console.error('[GET /certificates/:id/scan]', error && error.message);
    return sendError(res, error, 'Failed to load certificate document');
  }
});

/**
 * PUT /api/certificates/:crewId/:certKey
 * Existing crew-profile update path. Writes the same Certificate collection.
 */
router.put('/:crewId/:certKey', upload.single('scan'), async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const result = await updateCertificateOnCrew(
      req,
      req.params.crewId,
      req.params.certKey,
      req.body || {},
      req.file
    );
    return res.json(result);
  } catch (error) {
    console.error('[PUT /certificates]', error);
    return sendError(res, error, 'Failed to update certificate');
  }
});

router.delete('/:crewId/:certKey', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const result = await deleteCertificateOnCrew(
      req,
      req.params.crewId,
      req.params.certKey
    );
    return res.json(result);
  } catch (error) {
    console.error('[DELETE /certificates]', error);
    return sendError(res, error, 'Failed to delete certificate');
  }
});

module.exports = router;
