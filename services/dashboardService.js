/**
 * F09 — Dashboard & KPI (Phase 1)
 *
 * Computed snapshot. There is no Dashboard collection and no create path.
 * Figures are read from Vessel, CrewMember (Crew), Certificate, CrewChange, Approval.
 * Record id is derived from client + vessel scope, so every shore portal sees the same row.
 */

const mongoose = require('mongoose');
const { ROLES } = require('../config/roles');
const Vessel = require('../models/Vessel');
const Crew = require('../models/Crew');
const Certificate = require('../models/Certificate');
const CrewChange = require('../models/CrewChange');
const Approval = require('../models/Approval');

const DASHBOARD_READ_ROLES = [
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
];

const SERVER_STATUS = 'computed';
const SERVER_CREATED_BY = 'system';
const SERVER_VERIFIED = true;

const OPEN_CREW_CHANGE_STATUSES = ['draft', 'pending_approval', 'approved'];

const FIGURE_KEYS = [
  'vessels',
  'crewMembers',
  'certificates',
  'certificatesExpiring30',
  'certificatesExpired',
  'crewChanges',
  'openCrewChanges',
  'completedCrewChanges',
  'approvals',
  'pendingApprovals',
  'completedApprovals',
];

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function oid(value) {
  if (!value) return null;
  const raw = value && value._id ? value._id : value;
  const id = String(raw);
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d, days) {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

function canReadDashboard(role) {
  return Boolean(role) && DASHBOARD_READ_ROLES.includes(role);
}

function emptyFigures() {
  return {
    vessels: 0,
    crewMembers: 0,
    certificates: 0,
    certificatesExpiring30: 0,
    certificatesExpired: 0,
    crewChanges: 0,
    openCrewChanges: 0,
    completedCrewChanges: 0,
    approvals: 0,
    pendingApprovals: 0,
    completedApprovals: 0,
  };
}

function crewScope(clientOid) {
  return {
    $or: [
      { clientShortlists: clientOid },
      { clientCreated: true, clientShortlists: clientOid },
    ],
  };
}

/**
 * Vessel-bound roles keep their own vessels. A query vesselId is ignored for them.
 * Shore roles see the whole client fleet unless they explicitly filter.
 */
function resolveVesselScope(query = {}, actor = {}) {
  if (actor.isVesselBound) {
    const vesselIds = [...new Set((actor.boundVesselIds || []).map((id) => String(id)).filter(Boolean))].sort();
    return { mode: 'vessel', vesselIds };
  }

  const requested = String(query.vesselId || query.vessel || '').trim();
  if (requested && mongoose.Types.ObjectId.isValid(requested)) {
    return { mode: 'vessel', vesselIds: [requested] };
  }
  return { mode: 'fleet', vesselIds: [] };
}

function computedRecordId(clientId, scope) {
  if (scope.mode !== 'vessel') return `computed:${clientId}`;
  const suffix = scope.vesselIds.length ? scope.vesselIds.join('+') : 'none';
  return `computed:${clientId}:${suffix}`;
}

async function computeFigures(clientId, scope) {
  if (scope.mode === 'vessel' && scope.vesselIds.length === 0) {
    return emptyFigures();
  }

  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const vesselOids = scope.vesselIds.map((id) => oid(id)).filter(Boolean);
  const vesselClause = scope.mode === 'vessel' ? { $in: vesselOids } : null;

  const vesselMatch = scope.mode === 'vessel'
    ? { client: clientOid, _id: vesselClause }
    : { client: clientOid };

  const crewMatch = { ...crewScope(clientOid) };
  if (scope.mode === 'vessel') crewMatch.currentVessel = vesselClause;

  const changeMatch = { client: clientOid };
  if (scope.mode === 'vessel') changeMatch.vessel = vesselClause;

  const approvalMatch = { client: clientOid };
  if (scope.mode === 'vessel') approvalMatch.vessel = vesselClause;

  const certMatch = { client: clientOid };
  if (scope.mode === 'vessel') {
    const crewOnVessel = await Crew.find(crewMatch).select('_id').lean();
    const crewIds = crewOnVessel.map((row) => row._id);
    const certOr = [{ vesselId: vesselClause }];
    if (crewIds.length) certOr.push({ crewMemberId: { $in: crewIds } });
    certMatch.$or = certOr;
  }

  const today = startOfDay();
  const in30 = addDays(today, 30);

  const [
    vessels,
    crewMembers,
    certificates,
    certificatesExpiring30,
    certificatesExpired,
    crewChanges,
    openCrewChanges,
    completedCrewChanges,
    approvals,
    pendingApprovals,
    completedApprovals,
  ] = await Promise.all([
    Vessel.countDocuments(vesselMatch),
    Crew.countDocuments(crewMatch),
    Certificate.countDocuments(certMatch),
    Certificate.countDocuments({
      ...certMatch,
      expiryDate: { $gte: today, $lte: in30 },
    }),
    Certificate.countDocuments({
      ...certMatch,
      expiryDate: { $lt: today },
    }),
    CrewChange.countDocuments(changeMatch),
    CrewChange.countDocuments({
      ...changeMatch,
      status: { $in: OPEN_CREW_CHANGE_STATUSES },
    }),
    CrewChange.countDocuments({
      ...changeMatch,
      status: 'completed',
    }),
    Approval.countDocuments(approvalMatch),
    Approval.countDocuments({ ...approvalMatch, status: 'pending' }),
    Approval.countDocuments({ ...approvalMatch, status: 'approved' }),
  ]);

  return {
    vessels,
    crewMembers,
    certificates,
    certificatesExpiring30,
    certificatesExpired,
    crewChanges,
    openCrewChanges,
    completedCrewChanges,
    approvals,
    pendingApprovals,
    completedApprovals,
  };
}

function buildRecord(clientId, scope, figures, { includeHistory = false } = {}) {
  const id = computedRecordId(clientId, scope);
  const record = {
    id,
    recordId: id,
    dashboardId: id,
    status: SERVER_STATUS,
    createdBy: SERVER_CREATED_BY,
    verified: SERVER_VERIFIED,
    phase: 1,
    scope: scope.mode,
    vesselId: scope.vesselIds.length === 1 ? scope.vesselIds[0] : null,
    vesselIds: scope.vesselIds,
    ...figures,
  };

  if (includeHistory) {
    record.history = [{
      status: SERVER_STATUS,
      ...figures,
    }];
  }

  return record;
}

/**
 * GET /api/dashboard
 * Pending visibility is N/A — ?status=pending returns an empty list.
 * Completed / history is the same computed snapshot, scoped.
 */
async function getDashboard(clientId, query = {}, actor = {}) {
  if (!oid(clientId)) throw httpError('Client context required', 400);

  const statusRaw = String(query.status || '').trim().toLowerCase();
  if (statusRaw === 'pending') {
    return { ok: true, data: [] };
  }

  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;
  const scope = resolveVesselScope(query, actor);
  const figures = await computeFigures(clientId, scope);
  const record = buildRecord(clientId, scope, figures, { includeHistory });
  return { ok: true, data: [record] };
}

/**
 * Client cannot set workflow fields. Dashboard writes are rejected;
 * these keys are dropped so they are never applied.
 */
function stripClientOwnedFields(body = {}) {
  const clean = { ...(body || {}) };
  delete clean.status;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.verified;
  delete clean.id;
  delete clean._id;
  delete clean.recordId;
  delete clean.dashboardId;
  return clean;
}

module.exports = {
  DASHBOARD_READ_ROLES,
  SERVER_STATUS,
  SERVER_CREATED_BY,
  SERVER_VERIFIED,
  FIGURE_KEYS,
  canReadDashboard,
  getDashboard,
  stripClientOwnedFields,
  resolveVesselScope,
  computeFigures,
};
