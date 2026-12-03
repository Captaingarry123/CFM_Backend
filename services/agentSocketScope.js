const Client = require('../models/Client');
const Staff = require('../models/Staff');
const { resolvePortalRole } = require('../config/roles');
const { AGENT_VIEW_ROLES, roleAllowed } = require('./agentService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function resolveAgentSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);
  if (decoded.type === 'admin') {
    return { rooms: ['agents:admin'], fleetWide: true };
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
  if (!roleAllowed(role, AGENT_VIEW_ROLES)) throw httpError('Not authorized', 403);
  return { rooms: [`client:${String(client._id)}`], clientId: String(client._id), role };
}

module.exports = { resolveAgentSocketScope };
