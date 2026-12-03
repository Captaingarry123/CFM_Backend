/**
 * Phase 1 RBAC helpers — attach portal role + allow() middleware.
 */
const { resolvePortalRole } = require('../config/roles');

function attachPortalRole(req, res, next) {
  try {
    req.portalRole = resolvePortalRole(req.user || {}, req.userType || '');
    if (req.user && typeof req.user === 'object') {
      req.user.portalRole = req.portalRole;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Restrict route to one or more portal roles.
 * Usage: allow(ROLES.CREWING_OFFICER, ROLES.CREWING_MANAGER)
 * Admin always passes.
 */
function allow(...roles) {
  const allowed = new Set(roles.filter(Boolean));
  return (req, res, next) => {
    if (req.userType === 'admin') return next();
    const role = req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
    if (role && allowed.has(role)) return next();
    return res.status(403).json({
      message: 'You are not authorized for this action.',
      requiredRoles: [...allowed],
      yourRole: role || null,
    });
  };
}

module.exports = {
  attachPortalRole,
  allow,
};
