const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { resolvePortalRole } = require('../config/roles');
const { COMPLIANCE_READ_ROLES, roleAllowed } = require('./complianceService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function resolveComplianceSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);

  if (decoded.type === 'admin') {
    return { rooms: ['compliance:admin'], fleetWide: true, role: 'admin' };
  }

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel role isActive crewRef').lean();
    if (!vesselUser || vesselUser.isActive === false || !vesselUser.vessel) {
      throw httpError('Not authenticated', 401);
    }
    const role = resolvePortalRole({ role: vesselUser.role }, 'vessel');
    if (!roleAllowed(role, COMPLIANCE_READ_ROLES)) throw httpError('Not authorized', 403);
    return {
      rooms: [`vessel:${String(vesselUser.vessel)}`],
      vesselId: String(vesselUser.vessel),
      crewMemberId: vesselUser.crewRef ? String(vesselUser.crewRef) : null,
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
  if (!roleAllowed(role, COMPLIANCE_READ_ROLES)) throw httpError('Not authorized', 403);

  return {
    rooms: [`client:${String(client._id)}`],
    clientId: String(client._id),
    role,
  };
}

module.exports = { resolveComplianceSocketScope };
