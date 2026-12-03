/**
 * Shared client fleet vessel list for dropdowns (F23 register, F25 accommodation, etc.)
 */
const Vessel = require('../models/Vessel');
const { backfillMissingVesselCodes } = require('./referenceIdService');

async function listClientVessels(clientId, user = {}) {
  const isAdmin = user?.userType === 'admin' || user?.role === 'super_admin' || user?.role === 'admin';
  if (!clientId && !isAdmin) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const vesselQuery = {};
  if (!isAdmin && clientId) {
    vesselQuery.client = clientId;
  }

  if (user?.isStaff) {
    const assignedIds = Array.isArray(user?.assignedVesselIds)
      ? user.assignedVesselIds.filter(Boolean)
      : [];
    if (assignedIds.length === 0) {
      return { ok: true, data: [], awaitingVesselAssignment: true };
    }
    vesselQuery._id = { $in: assignedIds };
  }

  const vessels = await Vessel.find(vesselQuery)
    .select('_id vesselCode name imo status vesselType')
    .sort({ name: 1 })
    .lean();

  if (clientId) {
    await backfillMissingVesselCodes(vessels, clientId);
  }

  const data = vessels.map((v) => ({
    _id: v._id,
    id: String(v._id),
    vesselCode: v.vesselCode || '',
    name: v.name,
    vesselName: v.name,
    imo: v.imo,
    status: v.status,
    vesselType: v.vesselType,
    isLive: true,
  }));

  return { ok: true, data, vessels: data };
}

module.exports = { listClientVessels };
