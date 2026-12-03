const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { resolvePortalRole } = require('../config/roles');
const { canReadAccommodation } = require('./accommodationService');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function buildStaffActor(staff, decoded) {
  const designation = staff?.designation || '';
  const loginRole = decoded?.loginRole || '';
  const userStub = {
    staffDesignation: designation,
    designation,
    loginRole,
    role: designation,
  };
  return {
    role: resolvePortalRole(userStub, 'client'),
    loginRole,
    designation,
    userType: 'client',
  };
}

async function resolveAccommodationSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) throw httpError('Not authenticated', 401);

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel role isActive').lean();
    if (!vesselUser || vesselUser.isActive === false || !vesselUser.vessel) {
      throw httpError('Not authenticated', 401);
    }
    const actor = {
      role: resolvePortalRole({ role: vesselUser.role }, 'vessel'),
      userType: 'vessel',
      designation: vesselUser.role || '',
      loginRole: decoded.loginRole || '',
    };
    if (!canReadAccommodation(actor)) throw httpError('Not authorized', 403);
    return {
      rooms: [`vessel:${String(vesselUser.vessel)}`],
      role: actor.role,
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

  let actor = {
    role: null,
    loginRole: decoded.loginRole || '',
    designation: '',
    userType: decoded.type === 'admin' ? 'admin' : 'client',
  };

  if (decoded.staffId) {
    const staff = await Staff.findById(decoded.staffId).select('designation client isActive').lean();
    if (!staff || staff.isActive === false) throw httpError('Not authenticated', 401);
    if (clientId && String(staff.client) !== String(clientId)) throw httpError('Not authenticated', 401);
    actor = buildStaffActor(staff, decoded);
  } else if (decoded.type !== 'admin') {
    actor.role = resolvePortalRole({ loginRole: decoded.loginRole, designation: decoded.designation }, decoded.type);
  }

  if (decoded.type !== 'admin' && !canReadAccommodation(actor)) {
    throw httpError('Not authorized', 403);
  }

  const tenant = clientId ? String(clientId) : 'admin';
  return {
    rooms: [`client:${tenant}`],
    role: actor.role,
    clientId: tenant,
  };
}

module.exports = { resolveAccommodationSocketScope };
