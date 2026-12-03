/**
 * STEP 31 — Audit middleware
 *
 * User action → POST/PUT/PATCH/DELETE → business controller → response
 *   → sanitize body → create audit entry (errors swallowed).
 *
 * Attaches after body parsing. Does not alter status, body, or headers
 * of the original response. Failed writes (4xx/5xx) are logged as well.
 */

const { resolvePortalRole } = require('../config/roles');
const { WRITE_METHODS, recordHttpAudit } = require('../services/auditService');

function auditMiddleware(req, res, next) {
  const method = String(req.method || '').toUpperCase();
  if (!WRITE_METHODS.includes(method)) {
    return next();
  }

  const startedAt = Date.now();
  const capturedBody = req.body;

  const flush = () => {
    res.removeListener('finish', flush);
    const role = req.portalRole || resolvePortalRole(req.user || {}, req.userType || '') || '';
    Promise.resolve(
      recordHttpAudit(req, {
        method,
        statusCode: res.statusCode,
        startedAt,
        body: capturedBody,
        role,
        path: req.originalUrl || req.path,
      })
    ).catch(() => {});
  };

  res.on('finish', flush);
  next();
}

module.exports = {
  auditMiddleware,
};
