const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { resolvePortalRole } = require('../config/roles');
const { canAccessTravel } = require('./travelService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function resolveTravelSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel role isActive').lean();
    if (!vesselUser || vesselUser.isActive === false || !vesselUser.vessel) {
      throw httpError('Not authenticated', 401);
    }
    const role = resolvePortalRole({ role: vesselUser.role }, 'vessel');
    if (!canAccessTravel(role)) throw httpError('Not authorized', 403);
    return {
      rooms: [`vessel:${String(vesselUser.vessel)}`],
      role,
      vesselId: String(vesselUser.vessel),
    };
  }

  if (decoded.type !== 'client' && decoded.type !== 'operation' && decoded.type !== 'admin') {
    throw httpError('Not authorized', 403);
  }

  const clientId = decoded.type === 'admin' ? null : decoded.id;
  if (clientId) {
    const client = await Client.findById(clientId).select('_id isActive').lean();
    if (!client || client.isActive === false) throw httpError('Not authenticated', 401);
  }

  let role = null;
  if (decoded.staffId) {
    const staff = await Staff.findById(decoded.staffId).select('designation client isActive').lean();
    if (!staff || staff.isActive === false) throw httpError('Not authenticated', 401);
    if (clientId && String(staff.client) !== String(clientId)) throw httpError('Not authenticated', 401);
    role = resolvePortalRole(staff, 'client');
  } else if (decoded.type !== 'admin') {
    role = resolvePortalRole(decoded, decoded.type);
  }

  if (role && !canAccessTravel(role) && decoded.type !== 'admin') {
    throw httpError('Not authorized', 403);
  }

  const tenant = clientId ? String(clientId) : 'admin';
  return {
    rooms: [`client:${tenant}`],
    role,
    clientId: tenant,
  };
}

module.exports = { resolveTravelSocketScope };
