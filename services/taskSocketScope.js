const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { resolvePortalRole } = require('../config/roles');
const { canAccessTasks } = require('./taskService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function resolveTaskSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel role isActive').lean();
    if (!vesselUser || vesselUser.isActive === false || !vesselUser.vessel) {
      throw httpError('Not authenticated', 401);
    }
    const role = resolvePortalRole({ role: vesselUser.role }, 'vessel');
    if (!canAccessTasks(role)) throw httpError('Not authorized', 403);
    return {
      rooms: [`vessel:${String(vesselUser.vessel)}`, `user:${String(decoded.id)}:${String(vesselUser._id)}`],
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
  let userId = String(decoded.staffId || decoded.id);
  if (decoded.staffId) {
    const staff = await Staff.findById(decoded.staffId).select('designation client isActive').lean();
    if (!staff || staff.isActive === false) throw httpError('Not authenticated', 401);
    if (clientId && String(staff.client) !== String(clientId)) throw httpError('Not authenticated', 401);
    role = resolvePortalRole(staff, 'client');
    userId = String(staff._id);
  } else if (decoded.type !== 'admin') {
    role = resolvePortalRole(decoded, decoded.type);
  }

  if (role && !canAccessTasks(role) && decoded.type !== 'admin') {
    throw httpError('Not authorized', 403);
  }

  const tenant = clientId ? String(clientId) : 'admin';
  const rooms = [`user:${tenant}:${userId}`];
  if (role) rooms.push(`role:${tenant}:${role}`);
  return { rooms, role, clientId: tenant, userId };
}

module.exports = { resolveTaskSocketScope };
