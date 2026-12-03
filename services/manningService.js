/**
 * STEP 19 — Manning Plan & Pool (Phase 1)
 *
 * Shared backend for every connected portal. No portal-wise copies.
 *
 *   GET  /api/manning                 Manning Status / Requirements / Crew Pool /
 *                                    Officers / Ratings / Available /
 *                                    Availability Matrix / Skills Matching /
 *                                    Pool Analytics / Vessel Manning Detail
 *   GET  /api/manning?page=&limit=    All Crew pagination
 *   PUT  /api/manning                 Update Manning Scale
 *   POST /api/manning                 Update Manning Scale (same write)
 *
 * Underlying collections:
 *   Vessel.manningScale  → required positions
 *   CrewAssignment       → Assignment (current / availability)
 *   Crew                 → CrewMember
 *
 * Do NOT invent GET /api/manning?status=available — Available is a
 * client-side slice of the same GET payload.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const Vessel = require('../models/Vessel');
const Crew = require('../models/Crew');
const CrewAssignment = require('../models/CrewAssignment');
const CrewChange = require('../models/CrewChange');
const { ROLES } = require('../config/roles');

const MANNING_WRITE_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

const MANNING_READ_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.DPA,
];

const MANNING_PRIMARY_ROLES = [...MANNING_READ_ROLES];

/** F14 — pending gaps: Crewing Office + DPA */
const MANNING_PENDING_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.DPA,
];

/** F14 — completed / history: Manager, Superintendent, Fleet Director, DPA */
const MANNING_COMPLETED_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.FLEET_DIRECTOR,
  ROLES.DPA,
];

const VESSEL_BOUND_ROLES = [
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

const SERVER_OWNED_FIELDS = [
  'status',
  'flowStatus',
  'gap',
  'assigned',
  'current',
  'createdBy',
  'createdByName',
  'verified',
  'verifiedBy',
  'verifiedByName',
  'approvedBy',
  'approvalStatus',
  'createdAt',
  'updatedAt',
];

const COLLECTIONS = ['Vessel.manningScale', 'Assignment', 'CrewMember'];

const ACTIVE_ASSIGNMENT_STATUSES = ['Active', 'Pending Joining'];

const OFFICER_RANK_RE =
  /\b(master|captain|chief officer|c\/o|2nd officer|second officer|3rd officer|third officer|chief engineer|c\/e|2nd engineer|second engineer|3rd engineer|third engineer|eto|electro.?technical|officer)\b/i;

const RATING_RANK_RE =
  /\b(ab|able seaman|able bodied|os\b|ordinary seaman|bosun|boatswain|oiler|wiper|cook|steward|rating|seaman|motorman|fitter|pumpman|cadet)\b/i;

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessManning(role) {
  return roleAllowed(role, MANNING_READ_ROLES);
}

function canWriteManning(role) {
  return roleAllowed(role, MANNING_WRITE_ROLES);
}

function isVesselBound(role, userType) {
  return userType === 'vessel' || roleAllowed(role, VESSEL_BOUND_ROLES);
}

function canReadManning(role, userType) {
  if (userType === 'admin') return true;
  if (canAccessManning(role)) return true;
  return isVesselBound(role, userType);
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function positionsMatch(a, b) {
  const left = normalizeKey(a);
  const right = normalizeKey(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  return false;
}

function classifyRank(rank) {
  const raw = String(rank || '').trim();
  if (!raw) return 'other';
  if (RATING_RANK_RE.test(raw) && !OFFICER_RANK_RE.test(raw)) return 'rating';
  if (OFFICER_RANK_RE.test(raw)) return 'officer';
  if (RATING_RANK_RE.test(raw)) return 'rating';
  return 'other';
}

function deriveOperationalStatus(crew = {}, assignment = null) {
  const explicit = String(crew.operationalStatus || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (explicit === 'onboard' || explicit === 'on_leave' || explicit === 'available') {
    return explicit;
  }
  const as = String(crew.assignmentStatus || assignment?.status || '').trim().toLowerCase();
  if (as === 'assigned' || as === 'active' || as === 'onboard') return 'onboard';
  if (as === 'on leave' || as === 'on_leave') return 'on_leave';
  if (as === 'pending joining') return 'onboard';
  return 'available';
}

function crewNameOf(crew) {
  if (!crew) return '';
  if (crew.fullName) return String(crew.fullName).trim();
  const parts = [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean);
  return parts.join(' ').trim();
}

function crewSkills(crew = {}) {
  const skills = new Set();
  const rank = String(crew.rank || '').trim();
  if (rank) skills.add(rank);
  const training = Array.isArray(crew.trainingRecords) ? crew.trainingRecords : [];
  for (const row of training) {
    const name = String(row.courseName || row.trainingType || '').trim();
    if (name) skills.add(name);
  }
  const certs = Array.isArray(crew.certificateRecords) ? crew.certificateRecords : [];
  for (const row of certs) {
    const name = String(row.certificateTypeLabel || row.certificateType || '').trim();
    if (name) skills.add(name);
  }
  return [...skills];
}

function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function toInt(value, fallback = 0) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function crewScope(clientOid) {
  return { clientShortlists: clientOid };
}

function serializeScaleRow(row = {}, current = 0) {
  const required = Math.max(0, toInt(row.required, 0));
  const minFlagRequired = Math.max(0, toInt(row.minFlagRequired, 0));
  const assigned = current;
  const gap = Math.max(0, required - assigned);
  const flagGap = Math.max(0, minFlagRequired - assigned);
  let scaleStatus = 'met';
  if (flagGap > 0) scaleStatus = 'critical';
  else if (gap > 0) scaleStatus = 'gap';
  const flowStatus = gap > 0 ? 'PENDING' : 'COMPLETED';
  const rank = String(row.position || row.rank || '').trim();
  return {
    position: rank,
    rank,
    required,
    current: assigned,
    assigned,
    gap,
    minFlagRequired,
    flagGap,
    variance: assigned - required,
    status: scaleStatus,
    flowStatus,
    updatedAt: row.updatedAt || null,
    updatedByName: row.updatedByName || '',
  };
}

function assertAccess(role, userType, write = false) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (write) {
      if (canWriteManning(role)) return;
      throw httpError('Role not permitted for this action', 403);
    }
    if (canReadManning(role, userType)) return;
    throw httpError('Not authorized to view Manning Plan & Pool', 403);
  }
  throw httpError(
    write ? 'Not authorized to update Manning Scale' : 'Not authorized to view Manning Plan & Pool',
    403
  );
}

async function resolveVessel(clientId, body = {}, query = {}) {
  const clientOid = oid(clientId);
  const rawId = body.vesselId || body.vessel_id || query.vesselId || query.vessel_id;
  const rawName = body.vessel || body.vesselName || query.vessel || query.vesselName;
  const id = oid(rawId) || (mongoose.Types.ObjectId.isValid(String(rawName || '')) ? oid(rawName) : null);

  if (id) {
    const vessel = await Vessel.findOne({ _id: id, client: clientOid });
    if (vessel) return vessel;
  }

  const name = String(rawName || '').trim();
  if (name) {
    const vessel = await Vessel.findOne({
      client: clientOid,
      name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
    });
    if (vessel) return vessel;
  }

  return null;
}

function actorVesselIds(actor = {}) {
  const ids = [];
  if (actor.vesselId) ids.push(String(actor.vesselId));
  if (Array.isArray(actor.vesselIds)) {
    actor.vesselIds.forEach((id) => {
      if (id) ids.push(String(id));
    });
  }
  return [...new Set(ids.filter(Boolean))];
}

function applyVesselScope(vessels, actor = {}) {
  if (!isVesselBound(actor.role, actor.userType)) return vessels;
  const allowed = new Set(actorVesselIds(actor));
  if (!allowed.size) return [];
  return vessels.filter((v) => allowed.has(String(v._id || v.id)));
}

function flowStatusOf(row) {
  return row.flowStatus || (Number(row.gap) > 0 ? 'PENDING' : 'COMPLETED');
}

function matchesStatusFilter(row, statusFilter) {
  if (!statusFilter) return true;
  const flow = flowStatusOf(row).toLowerCase();
  const scale = String(row.status || '').toLowerCase();
  if (statusFilter === 'pending') return flow === 'pending' || scale === 'gap' || scale === 'critical';
  if (statusFilter === 'completed') return flow === 'completed' || scale === 'met';
  return flow === statusFilter || scale === statusFilter;
}

function assertStatusVisibility(actor, statusFilter) {
  if (!statusFilter) return;
  if (actor.userType === 'admin') return;
  const role = actor.role;
  if (statusFilter === 'pending' && !roleAllowed(role, MANNING_PENDING_ROLES)) {
    throw httpError('Not authorized to view pending Manning requirements', 403);
  }
  if (statusFilter === 'completed' && !roleAllowed(role, MANNING_COMPLETED_ROLES)) {
    throw httpError('Not authorized to view completed Manning requirements', 403);
  }
}

function stripServerOwned(body = {}) {
  const clean = { ...body };
  SERVER_OWNED_FIELDS.forEach((key) => {
    delete clean[key];
  });
  if (Array.isArray(clean.manningScale)) {
    clean.manningScale = clean.manningScale.map((row) => {
      const next = { ...row };
      SERVER_OWNED_FIELDS.forEach((key) => {
        delete next[key];
      });
      return next;
    });
  }
  return clean;
}

function parseRequiredCount(value) {
  if (value == null || value === '') throw httpError('required is required', 400);
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw httpError('required must be a non-negative integer', 400);
  }
  return n;
}

function countOnboardForPosition(position, assignments = []) {
  let count = 0;
  for (const row of assignments) {
    const rank = row.crew?.rank || row.rank || '';
    if (positionsMatch(position, rank)) count += 1;
  }
  return count;
}

function serializeCrewMember(crew, assignment = null) {
  const vesselObj = assignment?.vessel && typeof assignment.vessel === 'object'
    ? assignment.vessel
    : (crew.currentVessel && typeof crew.currentVessel === 'object' ? crew.currentVessel : null);
  const operationalStatus = deriveOperationalStatus(crew, assignment);
  const skills = crewSkills(crew);
  return {
    id: String(crew._id),
    _id: crew._id,
    fullName: crewNameOf(crew),
    rank: crew.rank || '',
    category: classifyRank(crew.rank),
    nationality: crew.nationality || '',
    email: crew.email || '',
    phone: crew.phone || '',
    operationalStatus,
    assignmentStatus: crew.assignmentStatus || assignment?.status || 'Unassigned',
    availabilityDate: isoDate(crew.availabilityDate),
    vesselId: vesselObj?._id ? String(vesselObj._id) : (crew.currentVessel ? String(crew.currentVessel) : null),
    vesselName: vesselObj?.name || '',
    assignmentId: assignment?._id ? String(assignment._id) : (crew.currentAssignment ? String(crew.currentAssignment) : null),
    joiningDate: isoDate(assignment?.joiningDate),
    signOffDate: isoDate(assignment?.signOffDate),
    relieverName: assignment?.relieverName || '',
    skills,
    source: 'CrewMember',
  };
}

function serializeAssignment(doc) {
  const a = doc.toObject ? doc.toObject() : doc;
  const crew = a.crew && typeof a.crew === 'object' ? a.crew : null;
  const vessel = a.vessel && typeof a.vessel === 'object' ? a.vessel : null;
  return {
    id: String(a._id),
    _id: a._id,
    status: a.status || '',
    assignmentType: a.assignmentType || '',
    joiningDate: isoDate(a.joiningDate),
    joiningPort: a.joiningPort || '',
    signOffDate: isoDate(a.signOffDate),
    relieverName: a.relieverName || '',
    crewId: crew?._id ? String(crew._id) : a.crew ? String(a.crew) : null,
    crewName: crewNameOf(crew),
    rank: crew?.rank || a.rank || '',
    vesselId: vessel?._id ? String(vessel._id) : a.vessel ? String(a.vessel) : null,
    vesselName: vessel?.name || '',
    source: 'Assignment',
  };
}

function serializeCrewChange(doc) {
  const c = doc.toObject ? doc.toObject() : doc;
  const vessel = c.vessel && typeof c.vessel === 'object' ? c.vessel : null;
  const onSigners = Array.isArray(c.onSigners) ? c.onSigners : [];
  const offSigners = Array.isArray(c.offSigners) ? c.offSigners : [];
  return {
    id: String(c._id),
    referenceCode: c.referenceCode || '',
    vesselId: vessel?._id ? String(vessel._id) : c.vessel ? String(c.vessel) : null,
    vesselName: vessel?.name || '',
    changeType: c.changeType || '',
    port: c.port || '',
    targetDate: isoDate(c.targetDate),
    status: c.status || '',
    rank: offSigners[0]?.rank || onSigners[0]?.rank || '',
    signOff: offSigners.map((s) => s.name || '').filter(Boolean).join(', '),
    signOn: onSigners.map((s) => s.name || '').filter(Boolean).join(', '),
    createdByName: c.createdByName || '',
  };
}

function buildVesselStatus(vessel, assignments, crewById) {
  const active = assignments.filter((a) => String(a.vessel?._id || a.vessel) === String(vessel._id));
  const scale = Array.isArray(vessel.manningScale) ? vessel.manningScale : [];
  const rows = scale.map((row) => {
    const current = countOnboardForPosition(row.position, active);
    return serializeScaleRow(row, current);
  });
  const required = rows.reduce((sum, r) => sum + r.required, 0);
  const onboard = active.length;
  const currentFromScale = rows.reduce((sum, r) => sum + r.current, 0);
  const current = required > 0 ? currentFromScale : onboard;
  const gap = Math.max(0, required - current);
  const critical = rows.some((r) => r.status === 'critical');
  const fillRate = required > 0 ? Math.round((Math.min(current, required) / required) * 1000) / 10 : 100;
  let status = 'fully_manned';
  if (critical || (required > 0 && fillRate < 90)) status = 'critical';
  else if (gap > 0) status = 'undermanned';

  return {
    id: String(vessel._id),
    name: vessel.name || '',
    vesselType: vessel.vesselType || '',
    flagState: vessel.flagState || '',
    status: vessel.status || 'Active',
    manningStatus: status,
    required,
    current,
    onboard,
    gap,
    fillRate,
    manningScale: rows,
    manningScaleUpdatedAt: vessel.manningScaleUpdatedAt || null,
    source: 'Vessel.manningScale',
    crewOnBoard: active.map((a) => {
      const crew = a.crew && typeof a.crew === 'object' ? a.crew : crewById.get(String(a.crew));
      return serializeCrewMember(crew || {}, a);
    }),
  };
}

function buildSkillsMatching(vessels, crewMembers) {
  const results = [];
  for (const vessel of vessels) {
    for (const row of vessel.manningScale || []) {
      const requiredSkills = [row.position].filter(Boolean);
      const matches = crewMembers.filter((c) => positionsMatch(c.rank, row.position));
      const availableMatches = matches.filter((c) => c.operationalStatus === 'available');
      let matchStatus = 'matched';
      if (row.gap > 0 && availableMatches.length === 0) matchStatus = 'unmatched';
      else if (row.gap > 0 && availableMatches.length < row.gap) matchStatus = 'partial';
      results.push({
        vesselId: vessel.id,
        vesselName: vessel.name,
        position: row.position,
        required: row.required,
        current: row.current,
        gap: row.gap,
        requiredSkills,
        crewSkills: matches.map((c) => ({
          crewId: c.id,
          crewName: c.fullName,
          rank: c.rank,
          skills: c.skills,
          operationalStatus: c.operationalStatus,
        })),
        matchingResult: matchStatus,
        availableMatches: availableMatches.length,
      });
    }
  }
  return results;
}

function paginate(list, page, limit) {
  const total = list.length;
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(500, Math.max(1, limit));
  const start = (safePage - 1) * safeLimit;
  return {
    items: list.slice(start, start + safeLimit),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
}

async function getManning(clientId, query = {}, actor = {}) {
  assertAccess(actor.role, actor.userType, false);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = toInt(query.page, 1);
  const limit = toInt(query.limit, 50) || 50;
  const statusFilter = String(query.status || '').trim().toLowerCase();
  const includeHistory = String(query.includeHistory || '').toLowerCase() === 'true';
  assertStatusVisibility(actor, statusFilter);

  const vesselQuery = { client: clientOid };
  if (!includeHistory) vesselQuery.status = { $ne: 'Archived' };

  const [vesselDocs, assignments, crewDocs, crewChanges] = await Promise.all([
    Vessel.find(vesselQuery)
      .select('name vesselType flagState status manningScale manningScaleUpdatedAt client')
      .sort({ name: 1 })
      .lean(),
    CrewAssignment.find({ client: clientOid, status: { $in: ACTIVE_ASSIGNMENT_STATUSES } })
      .populate('crew', 'fullName rank nationality email phone operationalStatus assignmentStatus availabilityDate currentVessel currentAssignment trainingRecords certificateRecords')
      .populate('vessel', 'name')
      .sort({ joiningDate: -1 })
      .lean(),
    Crew.find(crewScope(clientOid))
      .select('fullName rank nationality email phone operationalStatus assignmentStatus availabilityDate currentVessel currentAssignment trainingRecords certificateRecords')
      .populate('currentVessel', 'name')
      .sort({ fullName: 1 })
      .lean(),
    CrewChange.find({ client: clientOid })
      .populate('vessel', 'name')
      .sort({ targetDate: 1, createdAt: -1 })
      .limit(200)
      .lean(),
  ]);

  const vessels = applyVesselScope(vesselDocs, actor);
  const scopedIds = new Set(vessels.map((v) => String(v._id)));
  const visibleAssignments = isVesselBound(actor.role, actor.userType)
    ? assignments.filter((row) => scopedIds.has(String(row.vessel?._id || row.vessel)))
    : assignments;

  const assignmentByCrew = new Map();
  for (const row of visibleAssignments) {
    const crewId = row.crew?._id ? String(row.crew._id) : String(row.crew || '');
    if (crewId && !assignmentByCrew.has(crewId)) assignmentByCrew.set(crewId, row);
  }

  const crewById = new Map(crewDocs.map((c) => [String(c._id), c]));
  const crewMembers = crewDocs.map((c) => serializeCrewMember(c, assignmentByCrew.get(String(c._id)) || null));

  const vesselStatuses = vessels.map((v) => buildVesselStatus(v, visibleAssignments, crewById));

  let selectedVessel = await resolveVessel(clientOid, {}, query);
  if (selectedVessel && isVesselBound(actor.role, actor.userType) && !scopedIds.has(String(selectedVessel._id))) {
    selectedVessel = null;
  }
  const detailVessel = selectedVessel
    ? vesselStatuses.find((v) => v.id === String(selectedVessel._id))
    : vesselStatuses[0] || null;

  const officers = crewMembers.filter((c) => c.category === 'officer');
  const ratings = crewMembers.filter((c) => c.category === 'rating');
  const available = crewMembers.filter((c) => c.operationalStatus === 'available');
  const onboard = crewMembers.filter((c) => c.operationalStatus === 'onboard');
  const onLeave = crewMembers.filter((c) => c.operationalStatus === 'on_leave');

  const pagedCrew = paginate(crewMembers, page, limit);

  const rankFilter = String(query.rank || query.position || '').trim().toLowerCase();
  const vesselNameFilter = String(query.vessel || query.vesselName || '').trim().toLowerCase();
  const vesselIdFilter = String(query.vesselId || query.vessel_id || '').trim();
  const search = String(query.q || query.search || '').trim().toLowerCase();

  const requirements = [];
  for (const vessel of vesselStatuses) {
    if (vesselIdFilter && !isVesselBound(actor.role, actor.userType) && vessel.id !== vesselIdFilter) {
      continue;
    }
    if (vesselNameFilter && !String(vessel.name || '').toLowerCase().includes(vesselNameFilter)) continue;
    for (const row of vessel.manningScale) {
      const rank = row.rank || row.position;
      if (rankFilter && !positionsMatch(rank, rankFilter) && !String(rank).toLowerCase().includes(rankFilter)) {
        continue;
      }
      const item = {
        id: `${vessel.id}:${normalizeKey(rank)}`,
        vesselId: vessel.id,
        vesselName: vessel.name,
        position: row.position,
        rank,
        required: row.required,
        current: row.current,
        assigned: row.assigned ?? row.current,
        gap: row.gap,
        minFlagRequired: row.minFlagRequired,
        status: row.status,
        flowStatus: row.flowStatus,
        updatedAt: row.updatedAt || null,
      };
      if (!matchesStatusFilter(item, statusFilter)) continue;
      if (search) {
        const hay = `${item.vesselName} ${item.vesselId} ${item.rank} ${item.flowStatus}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }
      requirements.push(item);
    }
  }

  const fullyManned = vesselStatuses.filter((v) => v.manningStatus === 'fully_manned').length;
  const undermanned = vesselStatuses.filter((v) => v.manningStatus === 'undermanned').length;
  const critical = vesselStatuses.filter((v) => v.manningStatus === 'critical').length;
  const totalRequired = vesselStatuses.reduce((s, v) => s + v.required, 0);
  const totalCurrent = vesselStatuses.reduce((s, v) => s + v.current, 0);
  const totalGap = vesselStatuses.reduce((s, v) => s + v.gap, 0);

  const availabilityMatrix = [
    ...requirements.map((row) => ({
      kind: 'requirement',
      id: row.id,
      vesselId: row.vesselId,
      vesselName: row.vesselName,
      rank: row.rank,
      position: row.position,
      required: row.required,
      assigned: row.assigned,
      gap: row.gap,
      flowStatus: row.flowStatus,
      status: row.flowStatus,
    })),
    ...crewMembers.map((c) => ({
      kind: 'crew',
      crewId: c.id,
      crewName: c.fullName,
      rank: c.rank,
      position: c.rank,
      availability: c.operationalStatus,
      availabilityDate: c.availabilityDate,
      vesselName: c.vesselName,
      skills: c.skills,
    })),
  ];

  const skillsMatching = buildSkillsMatching(vesselStatuses, crewMembers);

  const changePlan = crewChanges
    .filter((row) => !detailVessel || String(row.vessel?._id || row.vessel) === detailVessel.id)
    .map(serializeCrewChange);

  const positionMatrix = (detailVessel?.manningScale || []).map((row) => {
    const holders = (detailVessel.crewOnBoard || []).filter((c) => positionsMatch(c.rank, row.position));
    const currentCrew = holders[0] || null;
    return {
      position: row.position,
      required: row.required,
      current: row.current,
      currentName: currentCrew?.fullName || holders.map((h) => h.fullName).join(', ') || '—',
      reliever: currentCrew?.relieverName || '—',
      nextChange: currentCrew?.signOffDate || null,
      contractEnd: currentCrew?.signOffDate || null,
      status: row.status,
    };
  });

  const vesselCompliance = detailVessel
    ? {
        vesselId: detailVessel.id,
        vesselName: detailVessel.name,
        flagState: detailVessel.flagState,
        minManning: (detailVessel.manningScale || []).reduce((s, r) => s + (r.minFlagRequired || 0), 0),
        required: detailVessel.required,
        actual: detailVessel.current,
        gap: detailVessel.gap,
        fillRate: detailVessel.fillRate,
        stcw: detailVessel.gap > 0 ? 'attention' : 'met',
        mlc: detailVessel.manningStatus === 'critical' ? 'gap' : 'met',
        status: detailVessel.manningStatus === 'fully_manned' ? 'compliant' : detailVessel.manningStatus,
      }
    : null;

  const viewRaw = String(query.view || query.section || '').toLowerCase().replace(/[^a-z]+/g, '');

  return {
    ok: true,
    data: {
      view: viewRaw || 'status',
      collections: COLLECTIONS,
      source: 'manning',
      status: {
        vessels: vesselStatuses,
        summary: {
          totalVessels: vesselStatuses.length,
          fullyManned,
          undermanned,
          critical,
          totalRequired,
          totalCurrent,
          totalGap,
          fillRate: totalRequired > 0
            ? Math.round((Math.min(totalCurrent, totalRequired) / totalRequired) * 1000) / 10
            : 100,
        },
      },
      requirements,
      manningScale: detailVessel?.manningScale || [],
      pool: {
        crew: pagedCrew.items,
        officers,
        ratings,
        available,
        onboard,
        onLeave,
        pagination: pagedCrew.pagination,
      },
      availabilityMatrix,
      skillsMatching,
      analytics: {
        totalCrew: crewMembers.length,
        officers: officers.length,
        ratings: ratings.length,
        available: available.length,
        onboard: onboard.length,
        onLeave: onLeave.length,
        vessels: vesselStatuses.length,
        fullyManned,
        undermanned,
        critical,
        totalGap,
        fillRate: totalRequired > 0
          ? Math.round((Math.min(totalCurrent, totalRequired) / totalRequired) * 1000) / 10
          : 100,
      },
      vesselDetail: detailVessel
        ? {
            vessel: {
              id: detailVessel.id,
              name: detailVessel.name,
              vesselType: detailVessel.vesselType,
              flagState: detailVessel.flagState,
            },
            crewManifest: detailVessel.crewOnBoard,
            manningScale: detailVessel.manningScale,
            positionMatrix,
            crewChangePlan: changePlan,
            compliance: vesselCompliance,
          }
        : null,
      assignments: visibleAssignments.map(serializeAssignment),
      vessels: vesselStatuses.map((v) => ({
        id: v.id,
        name: v.name,
        vesselType: v.vesselType,
        flagState: v.flagState,
      })),
    },
  };
}

function pickScaleRows(body = {}, actor = {}) {
  const now = new Date();
  const actorName = actor.staffName || '';
  const source = stripServerOwned(body);

  if (Array.isArray(source.manningScale) && source.manningScale.length) {
    return source.manningScale
      .map((row) => {
        const position = String(row.position || row.rank || row.title || '').trim();
        if (!position) throw httpError('rank is required', 400);
        const required = parseRequiredCount(row.required ?? row.minRequired ?? row.count);
        const flagRaw = row.minFlagRequired ?? row.minFlag ?? row.flagRequired;
        const minFlagRequired = flagRaw == null || flagRaw === '' ? 0 : parseRequiredCount(flagRaw);
        return {
          position,
          required,
          minFlagRequired,
          updatedAt: now,
          updatedByName: actorName,
        };
      })
      .filter((row) => row.position);
  }

  const position = String(source.position || source.rank || source.title || '').trim();
  if (!position) throw httpError('rank is required', 400);
  if (source.required == null && source.minRequired == null && source.count == null) {
    throw httpError('required is required', 400);
  }
  const required = parseRequiredCount(source.required ?? source.minRequired ?? source.count);
  const flagRaw = source.minFlagRequired ?? source.minFlag ?? source.flagRequired;
  const minFlagRequired = flagRaw == null || flagRaw === '' ? 0 : parseRequiredCount(flagRaw);
  return [{
    position,
    required,
    minFlagRequired,
    updatedAt: now,
    updatedByName: actorName,
  }];
}

function mergeScale(existing = [], incoming = []) {
  const next = (Array.isArray(existing) ? existing : []).map((row) => ({
    position: row.position,
    required: row.required,
    minFlagRequired: row.minFlagRequired,
    updatedAt: row.updatedAt,
    updatedByName: row.updatedByName,
  }));

  for (const row of incoming) {
    const idx = next.findIndex((item) => positionsMatch(item.position, row.position));
    if (idx >= 0) {
      next[idx] = {
        ...next[idx],
        position: row.position || next[idx].position,
        required: row.required,
        minFlagRequired: row.minFlagRequired || next[idx].minFlagRequired || 0,
        updatedAt: row.updatedAt,
        updatedByName: row.updatedByName,
      };
    } else {
      next.push(row);
    }
  }
  return next;
}

function requirementFromScale(vessel, row, assignments = []) {
  const active = assignments.filter((a) => String(a.vessel?._id || a.vessel) === String(vessel._id));
  const current = countOnboardForPosition(row.position, active);
  const computed = serializeScaleRow(row, current);
  return {
    id: `${String(vessel._id)}:${normalizeKey(computed.rank)}`,
    vesselId: String(vessel._id),
    vesselName: vessel.name || '',
    position: computed.position,
    rank: computed.rank,
    required: computed.required,
    current: computed.assigned,
    assigned: computed.assigned,
    gap: computed.gap,
    status: computed.status,
    flowStatus: computed.flowStatus,
    updatedAt: computed.updatedAt,
  };
}

async function emitManningChange(clientId, vessel, rows, created, assignments = []) {
  const { emitManningEvent } = require('./socketService');
  const requirements = rows.map((row) => requirementFromScale(vessel, row, assignments));
  const payload = {
    clientId: String(clientId),
    vesselId: String(vessel._id),
    requirements,
    requirement: requirements[0] || null,
    updatedAt: vessel.manningScaleUpdatedAt || new Date().toISOString(),
  };
  if (created) emitManningEvent('manning:created', payload);
  else emitManningEvent('manning:updated', payload);
  emitManningEvent('manning:status:updated', payload);
}

async function notifyManningFromAssignment(assignment, action = 'updated') {
  if (!assignment) return;
  const clientId = assignment.client;
  const vesselId = assignment.vessel?._id || assignment.vessel;
  if (!clientId || !vesselId) return;
  const vessel = await Vessel.findOne({ _id: vesselId, client: clientId });
  if (!vessel) return;
  const assignments = await CrewAssignment.find({
    client: clientId,
    vessel: vesselId,
    status: { $in: ACTIVE_ASSIGNMENT_STATUSES },
  }).populate('crew', 'rank').lean();
  const rank = assignment.rank || assignment.crew?.rank || '';
  const rows = (vessel.manningScale || []).filter((row) => !rank || positionsMatch(row.position, rank));
  const { emitManningEvent } = require('./socketService');
  emitManningEvent(action === 'created' ? 'assignment:created' : 'assignment:updated', {
    clientId: String(clientId),
    vesselId: String(vesselId),
    assignmentId: String(assignment._id),
    rank,
  });
  if (rows.length) await emitManningChange(clientId, vessel, rows, false, assignments);
}

async function updateManningScale(clientId, body = {}, actor = {}, query = {}) {
  assertAccess(actor.role, actor.userType, true);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const clean = stripServerOwned(body);
  const hasVessel = Boolean(
    clean.vesselId || clean.vessel_id || query.vesselId || query.vessel_id
    || clean.vessel || clean.vesselName || query.vessel || query.vesselName
  );
  if (!hasVessel) throw httpError('vesselId is required', 400);

  const incoming = pickScaleRows(clean, actor);
  if (!incoming.length) {
    throw httpError('rank is required', 400);
  }

  const vessel = await resolveVessel(clientOid, clean, query);
  if (!vessel) throw httpError('Vessel not found', 404);
  if (isVesselBound(actor.role, actor.userType)) {
    const allowed = new Set(actorVesselIds(actor));
    if (!allowed.has(String(vessel._id))) {
      throw httpError('Not authorized for this vessel', 403);
    }
  }

  const existingKeys = new Set((vessel.manningScale || []).map((row) => normalizeKey(row.position)));
  const created = incoming.some((row) => !existingKeys.has(normalizeKey(row.position))
    && !(vessel.manningScale || []).some((item) => positionsMatch(item.position, row.position)));

  vessel.manningScale = mergeScale(vessel.manningScale, incoming);
  vessel.manningScaleUpdatedAt = new Date();
  vessel.updatedAt = new Date();
  await vessel.save();

  const assignments = await CrewAssignment.find({
    client: clientOid,
    vessel: vessel._id,
    status: { $in: ACTIVE_ASSIGNMENT_STATUSES },
  }).populate('crew', 'rank').lean();

  const savedRows = incoming.map((row) => {
    const stored = (vessel.manningScale || []).find((item) => positionsMatch(item.position, row.position)) || row;
    return requirementFromScale(vessel, stored, assignments);
  });

  await emitManningChange(clientId, vessel, incoming.map((row) => (
    (vessel.manningScale || []).find((item) => positionsMatch(item.position, row.position)) || row
  )), created, assignments);

  const result = await getManning(clientId, { ...query, vesselId: String(vessel._id) }, actor);
  result.created = created;
  result.statusCode = created ? 201 : 200;
  result.data.message = 'Manning scale updated';
  result.data.requirement = savedRows[0] || null;
  result.data.requirements = savedRows.length === 1
    ? [savedRows[0], ...(result.data.requirements || []).filter((row) => row.id !== savedRows[0].id)]
    : result.data.requirements;
  result.data.updatedVessel = {
    id: String(vessel._id),
    name: vessel.name,
    manningScale: (vessel.manningScale || []).map((row) => ({
      position: row.position,
      rank: row.position,
      required: row.required,
      minFlagRequired: row.minFlagRequired || 0,
      updatedAt: row.updatedAt || null,
      updatedByName: row.updatedByName || '',
    })),
  };
  return result;
}

module.exports = {
  MANNING_WRITE_ROLES,
  MANNING_READ_ROLES,
  MANNING_PENDING_ROLES,
  MANNING_COMPLETED_ROLES,
  MANNING_PRIMARY_ROLES,
  COLLECTIONS,
  roleAllowed,
  canAccessManning,
  canWriteManning,
  canReadManning,
  isVesselBound,
  classifyRank,
  positionsMatch,
  getManning,
  updateManningScale,
  notifyManningFromAssignment,
};
