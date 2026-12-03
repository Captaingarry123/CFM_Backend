/**
 * F12 — Fleet Map / Positions
 * Positions are computed from VesselLoginSession and VesselUser.location.
 * There is no positions collection and no client-supplied status.
 */

const mongoose = require('mongoose');
const Vessel = require('../models/Vessel');
const VesselUser = require('../models/VesselUser');
const VesselLoginSession = require('../models/VesselLoginSession');
const Staff = require('../models/Staff');
const Client = require('../models/Client');
const { ROLES, resolvePortalRole } = require('../config/roles');
const { isHod } = require('../utils/crewChangeRoles');

const POSITION_EVENT = 'vessel:position:updated';

const POSITION_READ_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
  ROLES.HOD,
  ROLES.CHIEF_OFFICER,
  ROLES.SECOND_OFFICER,
  ROLES.THIRD_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.SECOND_ENGINEER,
  ROLES.THIRD_ENGINEER,
  ROLES.ETO,
  ROLES.BOSUN,
  ROLES.AB,
  ROLES.OILER,
  ROLES.COOK,
];

const PROTECTED_FIELDS = [
  'status',
  'createdBy',
  'createdByName',
  'verified',
  'approvedBy',
  'approvalStatus',
  'role',
  'vessel',
  'vesselId',
  'client',
  'ownership',
  'id',
  '_id',
  'recordId',
];

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function oid(value) {
  if (!value) return null;
  const raw = value._id || value;
  if (!mongoose.Types.ObjectId.isValid(raw)) return null;
  return new mongoose.Types.ObjectId(String(raw));
}

function canReadPositions(role) {
  return Boolean(role) && POSITION_READ_ROLES.includes(role);
}

function stripClientOwnedFields(body = {}) {
  const clean = { ...(body || {}) };
  PROTECTED_FIELDS.forEach((key) => {
    delete clean[key];
  });
  return clean;
}

function mapStatus(vesselStatus) {
  if (vesselStatus === 'Active') return 'Operating';
  if (vesselStatus === 'In Maintenance') return 'Dry Dock';
  return vesselStatus || 'Operating';
}

function statusColor(status) {
  if (status === 'Operating') return 'var(--success)';
  if (status === 'Dry Dock') return 'var(--gold)';
  if (status === 'In Port') return 'var(--accent)';
  return 'var(--warn)';
}

function toPosition(row) {
  if (!row?.vessel || row.latitude == null || row.longitude == null) return null;
  const vessel = row.vessel;
  const status = mapStatus(vessel.status);
  const lastUpdated = row.lastUpdated ? new Date(row.lastUpdated) : null;
  const vesselId = String(vessel._id);
  return {
    id: vesselId,
    recordId: `computed:${vesselId}`,
    vesselId,
    vesselName: vessel.name || 'Vessel',
    vesselCode: vessel.vesselCode || null,
    imo: vessel.imo || vessel.imoNumber || null,
    callSign: vessel.callSign || null,
    clientId: vessel.client?._id ? String(vessel.client._id) : (vessel.client ? String(vessel.client) : null),
    clientName: vessel.client?.companyName || 'N/A',
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    status,
    color: statusColor(status),
    lastUpdated: lastUpdated ? lastUpdated.toISOString() : null,
    version: lastUpdated ? lastUpdated.getTime() : 0,
    sessionId: row.sessionId ? String(row.sessionId) : null,
    source: row.source,
  };
}

/**
 * Latest live fix per vessel from active login sessions, then legacy user location.
 */
async function loadLiveRows({ allowedVesselIds = null, since = null } = {}) {
  const sessionQuery = {
    isActive: true,
    'location.latitude': { $type: 'number' },
    'location.longitude': { $type: 'number' },
  };
  if (since) sessionQuery['location.lastUpdated'] = { $gte: since };
  if (Array.isArray(allowedVesselIds)) {
    sessionQuery.vessel = { $in: allowedVesselIds };
  }

  const sessions = await VesselLoginSession.find(sessionQuery)
    .populate({
      path: 'vessel',
      select: 'name client status vesselCode imo imoNumber callSign',
      populate: { path: 'client', select: 'companyName' },
    })
    .lean();

  const byVessel = new Map();
  sessions.forEach((session) => {
    const position = toPosition({
      vessel: session.vessel,
      latitude: session.location?.latitude,
      longitude: session.location?.longitude,
      lastUpdated: session.location?.lastUpdated,
      sessionId: session._id,
      source: 'session',
    });
    if (!position) return;
    const prev = byVessel.get(position.vesselId);
    if (!prev || position.version >= prev.version) byVessel.set(position.vesselId, position);
  });

  const usersWithSessions = new Set(
    (await VesselLoginSession.distinct('vesselUser', {
      isActive: true,
      ...(since ? { 'location.lastUpdated': { $gte: since } } : {}),
    })).map((id) => String(id))
  );

  const legacyQuery = {
    isActive: true,
    'location.latitude': { $type: 'number' },
    'location.longitude': { $type: 'number' },
  };
  if (since) legacyQuery['location.lastUpdated'] = { $gte: since };
  if (Array.isArray(allowedVesselIds)) legacyQuery.vessel = { $in: allowedVesselIds };

  const legacyUsers = await VesselUser.find(legacyQuery)
    .populate({
      path: 'vessel',
      select: 'name client status vesselCode imo imoNumber callSign',
      populate: { path: 'client', select: 'companyName' },
    })
    .select('vessel location')
    .lean();

  legacyUsers.forEach((entry) => {
    if (usersWithSessions.has(String(entry._id))) return;
    const position = toPosition({
      vessel: entry.vessel,
      latitude: entry.location?.latitude,
      longitude: entry.location?.longitude,
      lastUpdated: entry.location?.lastUpdated,
      sessionId: null,
      source: 'vesselUser',
    });
    if (!position) return;
    const prev = byVessel.get(position.vesselId);
    if (!prev || position.version >= prev.version) byVessel.set(position.vesselId, position);
  });

  return [...byVessel.values()].sort((a, b) => b.version - a.version);
}

async function loadHistoryRows(allowedVesselIds) {
  if (!Array.isArray(allowedVesselIds) || !allowedVesselIds.length) return [];
  const sessions = await VesselLoginSession.find({
    vessel: { $in: allowedVesselIds },
    isActive: false,
    'location.latitude': { $type: 'number' },
    'location.longitude': { $type: 'number' },
  })
    .populate({
      path: 'vessel',
      select: 'name client status vesselCode imo imoNumber callSign',
      populate: { path: 'client', select: 'companyName' },
    })
    .sort({ 'location.lastUpdated': -1 })
    .limit(50)
    .lean();

  return sessions
    .map((session) => toPosition({
      vessel: session.vessel,
      latitude: session.location?.latitude,
      longitude: session.location?.longitude,
      lastUpdated: session.location?.lastUpdated,
      sessionId: session._id,
      source: 'history',
    }))
    .filter(Boolean);
}

function resolveScope(query = {}, actor = {}) {
  const requested = String(query.vesselId || query.vessel || '').trim();
  if (actor.isVesselBound) {
    const allowed = [...new Set((actor.boundVesselIds || []).map((id) => String(id)).filter(Boolean))];
    if (requested) {
      return { vesselIds: allowed.includes(requested) ? [requested] : [] };
    }
    return { vesselIds: allowed };
  }
  if (requested && mongoose.Types.ObjectId.isValid(requested)) {
    return { vesselIds: [requested], requested };
  }
  return { vesselIds: null };
}

async function getVesselPositions(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const statusRaw = String(query.status || '').trim().toLowerCase();
  if (statusRaw === 'pending') {
    return { ok: true, live: true, data: [], history: [] };
  }

  const scope = resolveScope(query, actor);
  let allowedVesselIds = scope.vesselIds;

  if (allowedVesselIds === null) {
    const vessels = await Vessel.find({ client: clientOid }).select('_id').lean();
    allowedVesselIds = vessels.map((v) => v._id);
  } else {
    const ids = allowedVesselIds.map((id) => oid(id)).filter(Boolean);
    const vessels = ids.length
      ? await Vessel.find({ client: clientOid, _id: { $in: ids } }).select('_id').lean()
      : [];
    allowedVesselIds = vessels.map((v) => v._id);
  }

  const windowMinutes = Math.max(1, Math.min(60, Number(query.windowMinutes) || 10));
  const since = new Date(Date.now() - windowMinutes * 60 * 1000);
  const data = await loadLiveRows({ allowedVesselIds, since });

  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;
  const history = includeHistory ? await loadHistoryRows(allowedVesselIds) : [];

  return {
    ok: true,
    live: true,
    windowMinutes,
    data,
    ...(includeHistory ? { history } : {}),
  };
}

async function buildPositionForVessel(vesselId) {
  const rows = await loadLiveRows({ allowedVesselIds: [oid(vesselId)].filter(Boolean) });
  return rows[0] || null;
}

function emitPosition(position) {
  if (!position) return;
  const { emitVesselPosition } = require('./socketService');
  emitVesselPosition(position);
}

/**
 * Persist a GPS fix on the vessel user and the active login session, then broadcast.
 * Called only from the existing vessel login / location routes.
 */
async function recordVesselFix({ vesselUserId, sessionId, latitude, longitude, place }) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw httpError('Invalid location coordinates', 400);
  }

  const now = new Date();
  const locationUpdate = {
    'location.latitude': lat,
    'location.longitude': lng,
    'location.lastUpdated': now,
    lastActivity: now,
  };
  const trimmedPlace = place != null ? String(place).trim().slice(0, 200) : '';
  if (trimmedPlace) {
    locationUpdate['location.place'] = trimmedPlace;
  }

  await VesselUser.findByIdAndUpdate(vesselUserId, { $set: locationUpdate });

  const sessionFilter = sessionId
    ? { _id: sessionId, vesselUser: vesselUserId, isActive: true }
    : { vesselUser: vesselUserId, isActive: true };
  const sessionUpdate = { $set: locationUpdate };
  const sessionOptions = sessionId ? {} : { sort: { lastActivity: -1 } };

  await VesselLoginSession.findOneAndUpdate(sessionFilter, sessionUpdate, sessionOptions);

  const user = await VesselUser.findById(vesselUserId).select('vessel').lean();
  const vesselId = user?.vessel;
  const position = vesselId ? await buildPositionForVessel(vesselId) : null;
  if (position) emitPosition(position);
  return position;
}

async function resolveSocketScope(decoded) {
  if (!decoded?.type || !decoded?.id) {
    throw httpError('Not authenticated', 401);
  }

  if (decoded.type === 'admin') {
    return { rooms: ['positions:admin'], fleetWide: true };
  }

  if (decoded.type === 'vessel') {
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel isActive role').populate('vessel', 'client').lean();
    if (!vesselUser || !vesselUser.isActive) throw httpError('Not authenticated', 401);
    const vesselId = String(vesselUser.vessel?._id || vesselUser.vessel || '');
    if (!vesselId) throw httpError('Not authenticated', 401);
    return { rooms: [`vessel:${vesselId}`], vesselIds: [vesselId] };
  }

  if (decoded.type === 'client' || decoded.type === 'operation') {
    const client = await Client.findById(decoded.id).select('_id isActive').lean();
    if (!client || client.isActive === false) throw httpError('Not authenticated', 401);

    if (decoded.staffId) {
      const staff = await Staff.findById(decoded.staffId).select('designation client responsibilityVessel isActive').lean();
      if (!staff || staff.isActive === false || String(staff.client) !== String(client._id)) {
        throw httpError('Not authenticated', 401);
      }
      const user = {
        isStaff: true,
        designation: staff.designation,
        staffDesignation: staff.designation,
        assignedVesselIds: (staff.responsibilityVessel || []).map((id) => String(id)),
      };
      const role = resolvePortalRole(user, 'client');
      if (isHod(user, 'client') || role === ROLES.HOD) {
        const rooms = user.assignedVesselIds.map((id) => `vessel:${id}`);
        return { rooms, vesselIds: user.assignedVesselIds };
      }
      if (!canReadPositions(role) && role !== ROLES.ADMIN) {
        throw httpError('Not authorized', 403);
      }
      return { rooms: [`client:${String(client._id)}`], clientId: String(client._id) };
    }

    return { rooms: [`client:${String(client._id)}`], clientId: String(client._id) };
  }

  throw httpError('Not authenticated', 401);
}

module.exports = {
  POSITION_EVENT,
  POSITION_READ_ROLES,
  canReadPositions,
  stripClientOwnedFields,
  getVesselPositions,
  recordVesselFix,
  buildPositionForVessel,
  resolveSocketScope,
  emitPosition,
};
