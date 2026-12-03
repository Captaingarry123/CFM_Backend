const VesselUser = require('../models/VesselUser');
const VesselLoginSession = require('../models/VesselLoginSession');

const getActiveWindowSince = (windowMinutes) => {
  const minutes = Math.max(1, Math.min(60, Number(windowMinutes) || 10));
  return {
    windowMinutes: minutes,
    since: new Date(Date.now() - minutes * 60 * 1000)
  };
};

const mapSessionToLocation = (session) => {
  const vessel = session.vessel;
  const vesselUser = session.vesselUser;
  if (!vessel || !session.location) return null;

  return {
    sessionId: session._id,
    vesselId: vessel._id,
    vesselName: vessel.name,
    userName: vesselUser?.fullName || null,
    userRole: vesselUser?.role || null,
    clientName: vessel.client?.companyName || 'N/A',
    latitude: session.location.latitude,
    longitude: session.location.longitude,
    lastUpdated: session.location.lastUpdated,
    lastLogin: session.lastLogin,
    status: vessel.status === 'Active' ? 'Operating' : (vessel.status || 'Operating'),
    color: vessel.status === 'Active' ? 'var(--success)' : 'var(--warn)'
  };
};

const mapLegacyUserToLocation = (entry) => {
  if (!entry.vessel || !entry.location) return null;

  return {
    sessionId: null,
    vesselId: entry.vessel._id,
    vesselName: entry.vessel.name,
    userName: entry.fullName || null,
    userRole: entry.role || null,
    clientName: entry.vessel.client?.companyName || 'N/A',
    latitude: entry.location.latitude,
    longitude: entry.location.longitude,
    lastUpdated: entry.location.lastUpdated,
    lastLogin: entry.lastLogin,
    status: entry.vessel.status === 'Active' ? 'Operating' : (entry.vessel.status || 'Operating'),
    color: entry.vessel.status === 'Active' ? 'var(--success)' : 'var(--warn)'
  };
};

const sortLocations = (locations) =>
  locations.sort((a, b) => {
    const ta = new Date(a.lastUpdated || 0).getTime();
    const tb = new Date(b.lastUpdated || 0).getTime();
    return tb - ta;
  });

/**
 * Returns one location entry per active login session (multiple per vessel allowed).
 * Falls back to legacy VesselUser.location for users without active sessions.
 */
const getActiveVesselLocations = async ({ windowMinutes = 10, allowedVesselIds = null } = {}) => {
  const { since, windowMinutes: resolvedWindow } = getActiveWindowSince(windowMinutes);

  const sessionQuery = {
    isActive: true,
    'location.latitude': { $type: 'number' },
    'location.longitude': { $type: 'number' },
    'location.lastUpdated': { $gte: since }
  };

  if (Array.isArray(allowedVesselIds)) {
    sessionQuery.vessel = { $in: allowedVesselIds };
  }

  const sessions = await VesselLoginSession.find(sessionQuery)
    .populate({
      path: 'vessel',
      select: 'name client status',
      populate: { path: 'client', select: 'companyName' }
    })
    .populate({ path: 'vesselUser', select: 'fullName role' })
    .lean();

  const sessionLocations = sessions
    .map(mapSessionToLocation)
    .filter(Boolean);

  const usersWithSessions = await VesselLoginSession.distinct('vesselUser', {
    isActive: true,
    'location.lastUpdated': { $gte: since }
  });

  const legacyUserQuery = {
    isActive: true,
    _id: { $nin: usersWithSessions },
    'location.latitude': { $type: 'number' },
    'location.longitude': { $type: 'number' },
    'location.lastUpdated': { $gte: since }
  };

  if (Array.isArray(allowedVesselIds)) {
    legacyUserQuery.vessel = { $in: allowedVesselIds };
  }

  const legacyUsers = await VesselUser.find(legacyUserQuery)
    .populate({
      path: 'vessel',
      select: 'name client status',
      populate: { path: 'client', select: 'companyName' }
    })
    .select('vessel fullName role location lastLogin')
    .lean();

  const legacyLocations = legacyUsers
    .map(mapLegacyUserToLocation)
    .filter(Boolean);

  return {
    windowMinutes: resolvedWindow,
    locations: sortLocations([...sessionLocations, ...legacyLocations])
  };
};

const clearVesselLocationsForVessels = async (vesselIds) => {
  const [userResult, sessionResult] = await Promise.all([
    VesselUser.updateMany(
      { vessel: { $in: vesselIds }, isActive: true },
      { $unset: { location: '' } }
    ),
    VesselLoginSession.updateMany(
      { vessel: { $in: vesselIds }, isActive: true },
      { $unset: { location: '' }, isActive: false }
    )
  ]);

  return {
    clearedUsers: userResult.modifiedCount || 0,
    clearedSessions: sessionResult.modifiedCount || 0
  };
};

module.exports = {
  getActiveWindowSince,
  getActiveVesselLocations,
  clearVesselLocationsForVessels
};
