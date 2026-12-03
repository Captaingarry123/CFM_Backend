const jwt = require('jsonwebtoken');
const SystemSetting = require('../models/SystemSetting');
const Admin = require('../models/Admin');

let cachedMaintenance = {
  active: false,
  message: 'The system is undergoing scheduled maintenance. Please check back shortly.',
  lastChecked: 0,
};

const TTL_MS = 5000; // 5 seconds cache refresh TTL

async function syncMaintenanceFromDb(force = false) {
  const now = Date.now();
  if (!force && now - cachedMaintenance.lastChecked < TTL_MS) {
    return cachedMaintenance;
  }
  try {
    const setting = await SystemSetting.findOne({ key: 'global_settings' }).select('maintenanceMode maintenanceMessage').lean();
    if (setting) {
      cachedMaintenance.active = Boolean(setting.maintenanceMode);
      if (setting.maintenanceMessage) {
        cachedMaintenance.message = setting.maintenanceMessage;
      }
    }
    cachedMaintenance.lastChecked = now;
  } catch (err) {
    // If DB lookup fails temporarily, retain existing cache state
  }
  return cachedMaintenance;
}

function setMaintenanceModeCache(active, message) {
  cachedMaintenance.active = Boolean(active);
  if (message) {
    cachedMaintenance.message = message;
  }
  cachedMaintenance.lastChecked = Date.now();
}

function getMaintenanceModeState() {
  return cachedMaintenance;
}

async function maintenanceMiddleware(req, res, next) {
  // 1. Always permit preflight OPTIONS requests for CORS
  if (req.method === 'OPTIONS') {
    return next();
  }

  // 2. Health check endpoint always allowed
  if (req.path === '/api/health') {
    return next();
  }

  // 3. Super Admin root control endpoints - ALWAYS accessible for control & recovery
  if (req.path.startsWith('/api/superadmin')) {
    return next();
  }

  // 4. Auth endpoints (login / verify / me) are operational so Super Admin can authenticate
  if (req.path.startsWith('/api/auth')) {
    return next();
  }

  // 5. Check live maintenance state
  await syncMaintenanceFromDb();

  // If website is ONLINE, continue standard processing
  if (!cachedMaintenance.active) {
    return next();
  }

  // 6. Website is OFFLINE: Allow Super Admin through if bearer token is valid
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '');
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded) {
        if (decoded.role === 'super_admin' || decoded.role === 'Super Admin' || decoded.email === 'superadmin@gmail.com') {
          return next();
        }
        if (decoded.type === 'admin' && decoded.id) {
          const admin = await Admin.findById(decoded.id).select('role email').lean();
          if (admin && (admin.role === 'super_admin' || admin.role === 'Super Admin' || admin.email === 'superadmin@gmail.com')) {
            return next();
          }
        }
      }
    } catch (e) {
      // Token invalid or expired, continue to 503
    }
  }

  // 7. Normal user / public requests receive HTTP 503 Service Unavailable
  res.set('Retry-After', '300');
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.status(503).json({
    status: 503,
    error: 'Service Unavailable',
    maintenanceMode: true,
    message: cachedMaintenance.message || 'The system is undergoing scheduled maintenance. Please check back shortly.',
    recoveryEndpoint: '/superadmin',
  });
}

module.exports = {
  maintenanceMiddleware,
  setMaintenanceModeCache,
  getMaintenanceModeState,
  syncMaintenanceFromDb,
};

