const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { resolvePortalRole } = require('../config/roles');
const { canReadManning, isVesselBound } = require('./manningService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function resolveManningSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);
  if (decoded.type === 'admin') {
    return { rooms: ['manning:admin'], fleetWide: true };
  }

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel role isActive').lean();
    if (!vesselUser || vesselUser.isActive === false || !vesselUser.vessel) {
      throw httpError('Not authenticated', 401);
    }
    const role = resolvePortalRole({ role: vesselUser.role }, 'vessel');
    if (!canReadManning(role, 'vessel')) throw httpError('Not authorized', 403);
    return {
      rooms: [`vessel:${String(vesselUser.vessel)}`],
      vesselId: String(vesselUser.vessel),
      role,
    };
  }

  if (decoded.type !== 'client' && decoded.type !== 'operation') {
    throw httpError('Not authorized', 403);
  }
  const client = await Client.findById(decoded.id).select('_id isActive').lean();
  if (!client || client.isActive === false) throw httpError('Not authenticated', 401);
  if (!decoded.staffId) throw httpError('Not authorized', 403);

  const staff = await Staff.findById(decoded.staffId).select('designation client isActive').lean();
  if (!staff || staff.isActive === false || String(staff.client) !== String(client._id)) {
    throw httpError('Not authenticated', 401);
  }
  const role = resolvePortalRole({
    isStaff: true,
    designation: staff.designation,
    staffDesignation: staff.designation,
  }, 'client');
  if (!canReadManning(role, 'client')) throw httpError('Not authorized', 403);
  const rooms = [`client:${String(client._id)}`];
  if (isVesselBound(role, 'client')) {
    return { rooms, clientId: String(client._id), role };
  }
  return { rooms, clientId: String(client._id), role };
}

module.exports = { resolveManningSocketScope };
