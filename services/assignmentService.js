/**
 * STEP 21 — Contracts, Rotation & Planner (Phase 1)
 *
 * Shared Assignment collection (CrewAssignment). Employment Contracts,
 * Contract Templates, Rotation Overview, and Gantt Planner all read the
 * same records. Connected portals never get a copy.
 *
 *   GET  /api/assignments
 *   GET  /api/assignments?overdue=true
 *   GET  /api/assignments?status=active
 *   GET  /api/assignments?expiringDays=90
 *   POST /api/assignments   existing create (and update when id is present)
 *   PUT  /api/assignments   existing update of the same Assignment record
 *
 * Write: Officer, Senior Officer, Crew Manager
 * Read:  Officer, Senior Officer, Crew Manager, Fleet Director,
 *        HR Director, Master, Crew Superintendent
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const CrewAssignment = require('../models/CrewAssignment');
const Vessel = require('../models/Vessel');
require('../models/Crew');
require('../models/Staff');
const { ROLES } = require('../config/roles');
const { emitSocketEvent } = require('./socketService');

const ASSIGNMENT_WRITE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
];

const ASSIGNMENT_READ_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.MASTER,
  ROLES.CREWING_SUPERINTENDENT,
];

const COLLECTIONS = ['Assignment'];

const CREWING_OFFICE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

const COMPLETED_VIEW_ROLES = [
  ...CREWING_OFFICE_ROLES,
  ROLES.MASTER,
  ROLES.HR_DIRECTOR,
];

const ACTIVE_STATUSES = ['Active', 'Pending Joining', 'On Leave'];
const CLOSED_STATUSES = ['Completed', 'Swapped'];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessAssignments(role) {
  return roleAllowed(role, ASSIGNMENT_READ_ROLES);
}

function canWriteAssignments(role) {
  return roleAllowed(role, ASSIGNMENT_WRITE_ROLES);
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

function assertRead(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (!role) return;
    if (canAccessAssignments(role)) return;
    throw httpError('Not authorized to view Contracts, Rotation & Planner', 403);
  }
  throw httpError('Not authorized to view Contracts, Rotation & Planner', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWriteAssignments(role)) return;
    throw httpError('Role not permitted for this action', 403);
  }
  throw httpError('Role not permitted for this action', 403);
}

function truthy(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function parseDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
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

function extractId(body = {}, params = {}) {
  return body.id || body._id || body.assignmentId || params.id || null;
}

function parseAssignmentType(raw) {
  const key = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (key === 'swap' || key === 'transfer') return 'swap';
  if (key === 'contract' || key === 'sea' || key === 'employment') return 'contract';
  if (key === 'rotation' || key === 'relief') return 'rotation';
  if (key === 'joining' || key === 'join') return 'joining';
  return '';
}

function parseStatus(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'active' || key === 'onboard') return 'Active';
  if (key === 'on_leave' || key === 'leave') return 'On Leave';
  if (key === 'swapped' || key === 'transferred') return 'Swapped';
  if (key === 'pending_joining' || key === 'pending' || key === 'upcoming') return 'Pending Joining';
  if (key === 'completed' || key === 'closed' || key === 'signed_off') return 'Completed';
  if (['Active', 'On Leave', 'Swapped', 'Pending Joining', 'Completed'].includes(raw)) {
    return raw;
  }
  return null;
}

function crewNameOf(crew, fallback = '') {
  if (!crew || typeof crew !== 'object') return fallback;
  return crew.fullName
    || [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean).join(' ')
    || fallback
    || '';
}

function vesselNameOf(vessel, fallback = '') {
  if (!vessel) return fallback;
  if (typeof vessel === 'object') return vessel.name || fallback || '';
  return fallback || '';
}

function endDateOf(row) {
  return row.expectedSignOffDate || row.signOffDate || row.endDate || null;
}

function isOverdue(row, today = startOfDay()) {
  const status = String(row.status || '');
  if (CLOSED_STATUSES.includes(status)) return false;
  const end = endDateOf(row);
  if (!end) return false;
  const d = new Date(end);
  if (Number.isNaN(d.getTime())) return false;
  d.setHours(0, 0, 0, 0);
  return d < today;
}

function isActiveAssignment(row, today = startOfDay()) {
  const status = String(row.status || '');
  if (CLOSED_STATUSES.includes(status)) return false;
  if (status === 'Pending Joining') {
    const start = row.startDate || row.joiningDate;
    if (!start) return true;
    return new Date(start) >= today || ACTIVE_STATUSES.includes(status);
  }
  if (ACTIVE_STATUSES.includes(status)) return true;
  const end = endDateOf(row);
  if (end && new Date(end) < today) return false;
  return true;
}

function isExpiringWithin(row, today, days) {
  const end = endDateOf(row);
  if (!end) return false;
  const d = new Date(end);
  if (Number.isNaN(d.getTime())) return false;
  const limit = addDays(today, days);
  return d >= today && d <= limit;
}

function daysOverdue(row, today = startOfDay()) {
  const end = endDateOf(row);
  if (!end) return 0;
  const d = new Date(end);
  if (Number.isNaN(d.getTime())) return 0;
  d.setHours(0, 0, 0, 0);
  const diff = Math.round((today - d) / (1000 * 60 * 60 * 24));
  return diff > 0 ? diff : 0;
}

function serializeAssignment(doc) {
  if (!doc) return null;
  const a = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const crew = a.crew && typeof a.crew === 'object' && a.crew._id ? a.crew : null;
  const vessel = a.vessel && typeof a.vessel === 'object' && (a.vessel._id || a.vessel.name)
    ? a.vessel
    : null;
  const crewName = a.crewMember || crewNameOf(crew) || '—';
  const vesselName = a.vesselName || vesselNameOf(vessel) || '—';
  const startDate = isoDate(a.joiningDate);
  const endDate = isoDate(endDateOf(a));
  const overdue = isOverdue(a);
  return {
    id: String(a._id),
    _id: String(a._id),
    contractId: a.contractReference || '',
    contractReference: a.contractReference || '',
    source: 'assignment',
    crew: crew?._id ? String(crew._id) : (a.crew ? String(a.crew) : null),
    crewMember: crewName,
    crewMemberFull: crewName,
    rank: a.rank || crew?.rank || '',
    vessel: vesselName,
    vesselId: vessel?._id ? String(vessel._id) : (a.vessel ? String(a.vessel) : null),
    vesselName,
    startDate: startDate || '',
    endDate: endDate || '',
    joiningDate: startDate,
    expectedSignOffDate: isoDate(a.expectedSignOffDate),
    signOffDate: isoDate(a.signOffDate),
    durationLabel: a.durationLabel || '',
    durationFull: a.durationFull || '',
    contractType: a.contractType || a.assignmentType || 'Assignment',
    assignmentType: a.assignmentType || 'joining',
    status: a.status || 'Active',
    relieverName: a.relieverName || '',
    crewingOfficer: a.crewingOfficer || '',
    accommodation: a.accommodation || '',
    isTemplate: Boolean(a.isTemplate),
    templateName: a.templateName || '',
    notes: a.notes || '',
    interventionType: a.interventionType || '',
    interventionLog: a.interventionLog || '',
    gapType: a.gapType || '',
    overdue,
    daysOverdue: overdue ? daysOverdue(a) : 0,
    createdByName: a.createdByName || '',
    createdByRole: a.createdByRole || '',
    verificationStatus: a.verificationStatus || 'proposed',
    approvalId: a.approvalId ? String(a.approvalId) : null,
    verified: Boolean(a.verified),
    submittedAt: a.submittedAt || null,
    verifiedAt: a.verifiedAt || null,
    verifiedByName: a.verifiedByName || '',
    wageUSD: a.wageUSD ?? null,
    contractMonths: a.contractMonths ?? null,
    signOnPort: a.signOnPort || a.joiningPort || '',
    joiningPort: a.joiningPort || a.signOnPort || '',
    createdAt: a.createdAt || null,
    updatedAt: a.updatedAt || null,
  };
}

async function emitAssignmentUpdate(rowOrId, action = 'updated') {
  try {
    let row = rowOrId;
    if (!row || !row.rank) {
      row = await CrewAssignment.findById(rowOrId)
        .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
        .populate('vessel', 'name');
    }
    if (!row) return;
    emitSocketEvent('assignment:updated', {
      action,
      clientId: String(row.client),
      assignmentId: String(row._id),
      assignment: serializeAssignment(row),
    });
    const { notifyManningFromAssignment } = require('./manningService');
    await notifyManningFromAssignment(row, action);
    const { publishComplianceChange } = require('./complianceService');
    const vessel = row.vessel && typeof row.vessel === 'object' ? row.vessel._id : row.vessel;
    const crew = row.crew && typeof row.crew === 'object' ? row.crew._id : row.crew;
    await publishComplianceChange(row.client, {
      source: 'assignment',
      vesselId: vessel,
      crewMemberId: crew,
    });
  } catch (err) {
    console.warn('[socket] assignment emit failed:', err?.message || err);
  }
}

function stripServerOwnedFields(body = {}) {
  const clean = { ...body };
  delete clean.verified;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.createdByRole;
  delete clean.verificationStatus;
  delete clean.approvalId;
  delete clean.verifiedAt;
  delete clean.verifiedByName;
  delete clean.submittedAt;
  delete clean._id;
  delete clean.id;
  delete clean.assignmentId;
  return clean;
}

function resolveActorVesselId(actor = {}) {
  if (actor.vesselId) return oid(actor.vesselId);
  const vessel = actor.vessel;
  if (vessel && typeof vessel === 'object') return oid(vessel._id || vessel.id);
  return oid(vessel);
}

async function findDuplicateAssignment(clientOid, body, actor) {
  const crewId = oid(body.crewMemberId || body.crewId || body.crew);
  const vesselId = oid(body.vesselId || body.vessel);
  const joiningDate = parseDate(body.plannedSignOn || body.joiningDate || body.startDate);
  const createdBy = oid(actor.staffId) || oid(actor.userId);
  if (!crewId && !pickText(body.crewMember)) return null;

  const filter = { client: clientOid, createdBy };
  if (crewId) filter.crew = crewId;
  if (vesselId) filter.vessel = vesselId;
  if (joiningDate) filter.joiningDate = joiningDate;

  const recent = await CrewAssignment.findOne(filter).sort({ createdAt: -1 });
  if (recent && Date.now() - new Date(recent.createdAt).getTime() < 2 * 60 * 1000) {
    return recent;
  }
  return null;
}

async function nextContractReference(clientOid) {
  const year = new Date().getFullYear();
  const prefix = `SEA-${year}-`;
  const latest = await CrewAssignment.find({
    client: clientOid,
    contractReference: new RegExp(`^${prefix}\\d{4}$`),
  })
    .sort({ contractReference: -1 })
    .limit(1)
    .lean();

  let next = 1;
  if (latest.length) {
    const tail = String(latest[0].contractReference || '').slice(prefix.length);
    const parsed = parseInt(tail, 10);
    if (!Number.isNaN(parsed)) next = parsed + 1;
  }
  return `${prefix}${String(next).padStart(4, '0')}`;
}

function vesselNameFromBody(body = {}) {
  const named = pickText(body.vesselName);
  if (named) return named;
  if (typeof body.vessel === 'string' && !mongoose.Types.ObjectId.isValid(body.vessel)) {
    return pickText(body.vessel);
  }
  return '';
}

async function resolveVessel(clientOid, body = {}) {
  const vesselId = oid(body.vesselId || body.vessel);
  if (vesselId) {
    const doc = await Vessel.findOne({ _id: vesselId, client: clientOid }).select('_id name').lean();
    if (doc) return doc;
  }
  const name = vesselNameFromBody(body);
  if (!name) return null;
  return Vessel.findOne({ client: clientOid, name }).select('_id name').lean();
}

function applyFields(row, body = {}) {
  const crewMember = pickText(body.crewMember, body.crewMemberFull, body.crewName, body.seafarer);
  if (crewMember) row.crewMember = crewMember;
  if (!row.crewMember && !row.crew) {
    throw httpError('Crew member is required.', 400);
  }

  const rank = pickText(body.rank, body.crewRank);
  if (rank) row.rank = rank;
  if (!row.rank) {
    throw httpError('Rank is required.', 400);
  }

  const vesselName = vesselNameFromBody(body);
  if (vesselName) row.vesselName = vesselName;
  if (!row.vesselName && !row.vessel) {
    throw httpError('Vessel is required.', 400);
  }

  const joiningDate = parseDate(body.joiningDate || body.startDate || body.effectiveDate);
  if (joiningDate) row.joiningDate = joiningDate;
  if (!row.joiningDate) {
    throw httpError('Start date and end date are required.', 400);
  }

  const endDate = parseDate(
    body.plannedSignOff || body.expectedSignOffDate || body.endDate || body.signOffDate || body.contractEnd
  );
  if (endDate) {
    row.expectedSignOffDate = endDate;
    if (body.signOffDate) row.signOffDate = parseDate(body.signOffDate);
  }
  if (!row.expectedSignOffDate && !row.signOffDate && !endDate) {
    throw httpError('Start date and end date are required.', 400);
  }

  const type = parseAssignmentType(body.assignmentType || body.contractType || body.type);
  if (type) row.assignmentType = type;
  else if (!row.assignmentType) row.assignmentType = 'joining';

  const status = parseStatus(body.status);
  if (status) row.status = status;

  row.durationLabel = pickText(body.durationLabel, row.durationLabel);
  row.durationFull = pickText(body.durationFull, row.durationFull);
  row.contractType = pickText(body.contractType, row.contractType);
  row.joiningPort = pickText(body.joiningPort, body.port, row.joiningPort);
  row.joiningLocation = pickText(body.joiningLocation, row.joiningLocation);
  row.joiningNotes = pickText(body.joiningNotes, row.joiningNotes);
  row.relieverName = pickText(body.relieverName, body.reliever, row.relieverName);
  row.crewingOfficer = pickText(body.crewingOfficer, body.managedBy, row.crewingOfficer);
  const officerId = oid(body.crewingOfficerId || body.managedById);
  if (officerId) row.crewingOfficerId = officerId;
  row.accommodation = pickText(body.accommodation, body.hotel, row.accommodation);
  row.notes = pickText(body.notes, row.notes);
  row.interventionType = pickText(body.interventionType, row.interventionType);
  row.interventionLog = pickText(body.interventionLog, body.intervention, row.interventionLog);
  row.gapType = pickText(body.gapType, row.gapType);
  if (body.isTemplate != null) row.isTemplate = truthy(body.isTemplate);
  row.templateName = pickText(body.templateName, row.templateName);
  row.signOnPort = pickText(body.signOnPort, body.joiningPort, row.signOnPort, row.joiningPort);
  if (row.signOnPort) row.joiningPort = row.signOnPort;
  if (body.wageUSD != null && body.wageUSD !== '') row.wageUSD = Number(body.wageUSD);
  if (body.contractMonths != null && body.contractMonths !== '') {
    row.contractMonths = Number(body.contractMonths);
  }
  const crewId = oid(body.crewMemberId || body.crew || body.crewId);
  if (crewId) row.crew = crewId;
  const relieverCrew = oid(body.relieverCrew || body.relieverId);
  if (relieverCrew) row.relieverCrew = relieverCrew;
}

function groupByVessel(records) {
  const map = new Map();
  records.forEach((row) => {
    const key = row.vesselId || row.vesselName || row.vessel || 'Unassigned';
    if (!map.has(key)) {
      map.set(key, {
        vesselId: row.vesselId || null,
        vessel: row.vesselName || row.vessel || '—',
        assignments: [],
        totalCrew: 0,
        overdue: 0,
        gaps: 0,
      });
    }
    const bucket = map.get(key);
    bucket.assignments.push(row);
    bucket.totalCrew += 1;
    if (row.overdue) bucket.overdue += 1;
    if (row.gapType || /vacant|gap/i.test(row.crewMember || '')) bucket.gaps += 1;
  });
  return [...map.values()];
}

function groupByCrewingOfficer(records) {
  const map = new Map();
  records.forEach((row) => {
    const key = row.crewingOfficer || 'Unassigned';
    if (!map.has(key)) {
      map.set(key, {
        crewingOfficer: key,
        assignments: [],
        total: 0,
        overdue: 0,
      });
    }
    const bucket = map.get(key);
    bucket.assignments.push(row);
    bucket.total += 1;
    if (row.overdue) bucket.overdue += 1;
  });
  return [...map.values()];
}

function gapRows(records) {
  return records.filter((row) => (
    Boolean(row.gapType)
    || row.overdue
    || /vacant|gap|unassigned/i.test(`${row.crewMember || ''} ${row.notes || ''}`)
    || (!row.relieverName && row.overdue)
  )).map((row) => ({
    ...row,
    gapType: row.gapType || (row.overdue ? 'Overdue' : 'Coverage gap'),
    severity: row.overdue && row.daysOverdue > 14 ? 'High' : row.overdue ? 'Medium' : 'Low',
    days: row.daysOverdue || 0,
  }));
}

function buildViews(records) {
  const contracts = records.filter((row) => !row.isTemplate);
  const templates = records.filter((row) => row.isTemplate);
  const overdue = records.filter((row) => row.overdue);
  const accommodation = records.filter((row) => Boolean(row.accommodation));
  const interventions = records.filter((row) => Boolean(row.interventionType || row.interventionLog));
  return {
    contracts,
    templates: templates.length ? templates : contracts,
    rotation: {
      schedule: contracts,
      byVessel: groupByVessel(contracts),
      byCrewingOfficer: groupByCrewingOfficer(contracts),
      overdue,
      accommodation,
    },
    planner: {
      fleetGantt: contracts,
      vesselGantt: contracts,
      rotationTimeline: contracts,
      gapAnalysis: gapRows(contracts),
      interventionLog: interventions,
      aiOptimization: contracts,
    },
    overdue,
    accommodation,
  };
}

async function loadAssignmentDocs(clientOid) {
  return CrewAssignment.find({ client: clientOid })
    .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
    .populate('vessel', 'name')
    .sort({ createdAt: -1, joiningDate: -1 })
    .lean();
}

/**
 * Array of serialized Assignment records.
 * Used by STEP 11 compliance / STEP 12 reports as well as STEP 21.
 * Does not enforce portal RBAC — callers that need RBAC use getAssignments().
 */
async function listAssignments(clientId, options = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) return [];

  const today = startOfDay();
  let items = (await loadAssignmentDocs(clientOid)).map(serializeAssignment).filter(Boolean);

  const overdueOnly = truthy(options.overdue);
  const statusNorm = String(options.status || '').toLowerCase();
  if (overdueOnly) {
    items = items.filter((item) => item.overdue);
  } else if (statusNorm === 'active') {
    items = items.filter((item) => isActiveAssignment(item, today));
  } else if (statusNorm === 'pending' || statusNorm === 'completed') {
    // Tab filters use verificationStatus — applied in applyAssignmentVisibilityFilters (getAssignments).
  } else if (statusNorm) {
    items = items.filter((item) => String(item.status || '').toLowerCase() === statusNorm);
  }

  if (options.expiringDays != null && options.expiringDays !== '') {
    const days = Math.max(1, parseInt(options.expiringDays, 10) || 90);
    items = items.filter((item) => isExpiringWithin(item, today, days));
  }

  items.sort((a, b) => {
    const da = a.createdAt || a.startDate || '';
    const db = b.createdAt || b.startDate || '';
    return new Date(db) - new Date(da);
  });

  return items;
}

function applyAssignmentVisibilityFilters(records, query = {}, actor = {}) {
  let items = records;
  const statusQuery = String(query.status || '').trim().toLowerCase();
  const includeHistory =
    query.includeHistory === 'true'
    || query.includeHistory === true
    || statusQuery === 'completed';

  if (statusQuery === 'pending') {
    if (!roleAllowed(actor.role, CREWING_OFFICE_ROLES)) {
      return [];
    }
    items = items.filter((row) => ['proposed', 'pending_approval', 'draft'].includes(
      String(row.verificationStatus || '').toLowerCase()
    ));
  } else if (statusQuery === 'completed') {
    if (!roleAllowed(actor.role, COMPLETED_VIEW_ROLES)) {
      return [];
    }
    items = items.filter((row) => {
      const vs = String(row.verificationStatus || '').toLowerCase();
      return vs === 'approved' || vs === 'completed' || String(row.status || '') === 'Completed';
    });
    if (!includeHistory) {
      items = items.filter((row) => String(row.status || '') !== 'Completed');
    }
  }

  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER || actor.role === ROLES.HOD) {
    const vesselId = resolveActorVesselId(actor);
    if (vesselId) {
      items = items.filter(
        (row) => !row.vesselId || String(row.vesselId) === String(vesselId)
      );
    }
  }

  return items;
}

async function getAssignments(clientId, query = {}, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const all = (await loadAssignmentDocs(clientOid)).map(serializeAssignment).filter(Boolean);
  let records = await listAssignments(clientOid, query);
  records = applyAssignmentVisibilityFilters(records, query, actor);
  const views = buildViews(all);
  const filteredViews = truthy(query.overdue) ? buildViews(records) : views;

  return {
    ok: true,
    data: {
      source: 'assignments',
      collections: COLLECTIONS,
      records,
      assignments: records,
      contracts: filteredViews.contracts,
      templates: filteredViews.templates,
      rotation: filteredViews.rotation,
      planner: filteredViews.planner,
      overdue: filteredViews.overdue,
      accommodation: filteredViews.accommodation,
      count: records.length,
    },
  };
}

async function loadAssignment(clientOid, assignmentId) {
  if (assignmentId == null || assignmentId === '') {
    throw httpError('Assignment id is required', 400);
  }
  if (!mongoose.Types.ObjectId.isValid(String(assignmentId))) {
    throw httpError('Invalid assignment id', 400);
  }
  const row = await CrewAssignment.findById(assignmentId);
  if (!row) throw httpError('Assignment not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

/**
 * Crew login uses the contract id plus the vessel and rank chosen on this form.
 * Keep the crew record and the login contract on that same vessel and rank.
 */
async function bindCrewToContractVessel(clientOid, row, actor = {}) {
  const Crew = require('../models/Crew');
  const CrewContract = require('../models/CrewContract');

  const vesselName = String(row.vesselName || '').trim();
  const rank = String(row.rank || '').trim();
  const contractId = String(row.contractReference || '').trim().toUpperCase();

  if (row.crew && (row.vessel || rank)) {
    const patch = {};
    if (row.vessel) {
      patch.currentVessel = row.vessel;
      patch.currentAssignment = row._id;
      patch.assignmentStatus = 'Pending Joining';
    }
    if (rank) patch.rank = rank;
    if (Object.keys(patch).length) {
      await Crew.updateOne({ _id: row.crew }, { $set: patch });
    }
  }

  if (!contractId || !row.joiningDate || !vesselName || !rank) return;

  const existing = await CrewContract.findOne({ contractId }).select('client').lean();
  if (existing && String(existing.client) !== String(clientOid)) return;

  const endDate = row.expectedSignOffDate || row.signOffDate || row.joiningDate;
  await CrewContract.findOneAndUpdate(
    { contractId },
    {
      $set: {
        contractId,
        client: clientOid,
        crewMember: row.crewMember || '',
        crewMemberFull: row.crewMember || '',
        rank,
        vessel: vesselName,
        startDate: row.joiningDate,
        endDate,
        contractType: row.contractType || 'SEA Contract (MLC 2006)',
        status: 'Active',
        basicWage: Number(row.wageUSD) || 0,
        ...(oid(actor.staffId) ? { createdBy: oid(actor.staffId) } : {}),
      },
    },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

async function createAssignment(clientId, body = {}, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  body = stripServerOwnedFields(body);
  const duplicate = await findDuplicateAssignment(clientOid, body, actor);
  if (duplicate) {
    const populatedDup = await CrewAssignment.findById(duplicate._id)
      .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
      .populate('vessel', 'name');
    return {
      ok: true,
      data: {
        assignment: serializeAssignment(populatedDup || duplicate),
        message: 'Assignment updated/created',
      },
      duplicate: true,
      statusCode: 200,
    };
  }

  const vesselDoc = await resolveVessel(clientOid, body);
  const row = new CrewAssignment({
    client: clientOid,
    assignmentType: parseAssignmentType(body.assignmentType || body.contractType) || 'contract',
    joiningDate: parseDate(body.plannedSignOn || body.joiningDate || body.startDate) || new Date(),
    status: 'Pending Joining',
    verificationStatus: 'proposed',
    verified: false,
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
  });
  if (vesselDoc) {
    row.vessel = vesselDoc._id;
    row.vesselName = vesselDoc.name;
  }
  applyFields(row, body);
  if (vesselDoc) {
    row.vessel = vesselDoc._id;
    row.vesselName = vesselDoc.name;
  }
  if (row.crew && !row.crewMember) {
    const Crew = require('../models/Crew');
    const crewDoc = await Crew.findById(row.crew).select('fullName personalInfo').lean();
    row.crewMember = crewNameOf(crewDoc);
  }
  row.contractReference = pickText(body.contractId, body.contractReference)
    || await nextContractReference(clientOid);
  await row.save();
  await bindCrewToContractVessel(clientOid, row, actor);
  const populated = await CrewAssignment.findById(row._id)
    .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
    .populate('vessel', 'name');

  await emitAssignmentUpdate(populated || row, 'created');
  return {
    ok: true,
    data: {
      assignment: serializeAssignment(populated || row),
      message: 'Assignment created',
    },
    statusCode: 201,
  };
}

async function updateAssignment(clientId, body = {}, actor = {}, params = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const assignmentId = extractId(body, params);
  const row = await loadAssignment(clientOid, assignmentId);
  const vesselDoc = await resolveVessel(clientOid, body);
  if (vesselDoc) {
    row.vessel = vesselDoc._id;
    row.vesselName = vesselDoc.name;
  }
  applyFields(row, { ...body, crewMember: body.crewMember || row.crewMember, rank: body.rank || row.rank });
  if (vesselDoc) {
    row.vessel = vesselDoc._id;
    row.vesselName = vesselDoc.name;
  }
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  await row.save();
  await bindCrewToContractVessel(clientOid, row, actor);

  const populated = await CrewAssignment.findById(row._id)
    .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
    .populate('vessel', 'name');

  await emitAssignmentUpdate(populated || row, 'updated');
  return {
    ok: true,
    data: {
      assignment: serializeAssignment(populated || row),
      message: 'Assignment updated',
    },
  };
}

async function createContractApproval(assignment, actor = {}) {
  const Approval = require('../models/Approval');
  const { buildChainSteps, nextApprovalReferenceCode } = require('./approvalService');
  const steps = buildChainSteps('contract');
  const referenceCode = await nextApprovalReferenceCode(assignment.client);
  const approval = await Approval.create({
    client: assignment.client,
    referenceCode,
    type: 'contract',
    relatedType: 'other',
    relatedModel: 'CrewAssignment',
    relatedId: assignment._id,
    vessel: assignment.vessel || undefined,
    title: `Contract approval: ${assignment.contractReference || assignment.crewMember}`,
    description: [
      assignment.crewMember,
      assignment.rank,
      assignment.vesselName,
    ].filter(Boolean).join(' — '),
    requestedBy: actor.staffId || null,
    requestedByName: actor.staffName || '',
    status: 'pending',
    currentStep: 1,
    steps,
    submittedAt: new Date(),
  });

  try {
    const { notifyContractApproversSubmitted } = require('./approvalService');
    await notifyContractApproversSubmitted(approval, assignment.client);
  } catch (notifyErr) {
    console.error('[assignment] approval notification failed', notifyErr);
  }
  emitSocketEvent('approval:updated', {
    action: 'submitted',
    clientId: String(assignment.client),
    approvalId: String(approval._id),
    type: approval.type,
    relatedId: String(assignment._id),
  });
  return approval;
}

async function submitAssignmentForApproval(clientId, assignmentId, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const row = await loadAssignment(clientOid, assignmentId);
  if (row.verified) {
    throw httpError('Assignment is already approved', 400);
  }
  if (row.verificationStatus === 'pending_approval' && row.approvalId) {
    return {
      ok: true,
      data: {
        assignment: serializeAssignment(row),
        status: 'pending_approval',
        approvalId: String(row.approvalId),
      },
      alreadySubmitted: true,
    };
  }

  const approval = await createContractApproval(row, actor);
  row.approvalId = approval._id;
  row.verificationStatus = 'pending_approval';
  row.submittedAt = new Date();
  await row.save();

  const populated = await CrewAssignment.findById(row._id)
    .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
    .populate('vessel', 'name');

  await emitAssignmentUpdate(populated || row, 'submitted');
  return {
    ok: true,
    data: {
      assignment: serializeAssignment(populated || row),
      status: 'pending_approval',
      approvalId: String(approval._id),
    },
  };
}

async function applyAssignmentVerificationApproved(approval, actor = {}) {
  if (!approval?.relatedId) return null;
  const row = await CrewAssignment.findById(approval.relatedId);
  if (!row) return null;
  row.verified = true;
  row.verificationStatus = 'approved';
  row.status = 'Active';
  row.verifiedAt = new Date();
  row.verifiedByName = actor.staffName || '';
  await row.save();
  await emitAssignmentUpdate(row, 'approved');
  return serializeAssignment(row);
}

async function applyAssignmentVerificationRejected(approval, comments = '') {
  if (!approval?.relatedId) return null;
  const row = await CrewAssignment.findById(approval.relatedId);
  if (!row) return null;
  row.verified = false;
  row.verificationStatus = 'rejected';
  if (comments) row.notes = pickText(comments, row.notes);
  await row.save();
  await emitAssignmentUpdate(row, 'rejected');
  return serializeAssignment(row);
}

async function upsertAssignment(clientId, body = {}, actor = {}, params = {}) {
  const existingId = extractId(body, params);
  if (existingId) {
    return updateAssignment(clientId, body, actor, params);
  }
  return createAssignment(clientId, body, actor);
}

module.exports = {
  ASSIGNMENT_WRITE_ROLES,
  ASSIGNMENT_READ_ROLES,
  COLLECTIONS,
  roleAllowed,
  canAccessAssignments,
  canWriteAssignments,
  serializeAssignment,
  listAssignments,
  getAssignments,
  createAssignment,
  updateAssignment,
  upsertAssignment,
  submitAssignmentForApproval,
  applyAssignmentVerificationApproved,
  applyAssignmentVerificationRejected,
  emitAssignmentUpdate,
  CREWING_OFFICE_ROLES,
  COMPLETED_VIEW_ROLES,
};
