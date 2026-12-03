/**
 * F27 — Grievances, Complaints & Discipline
 */

const mongoose = require('mongoose');
const Grievance = require('../models/Grievance');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const {
  CATEGORIES,
  SEVERITIES,
  GRIEVANCE_STATUSES,
  isMlcCategory,
} = require('../config/grievance');
const { emitSocketEvent } = require('./socketService');

const GRIEVANCE_EVENTS = {
  created: 'grievance:created',
  updated: 'grievance:updated',
  status: 'grievance:status:updated',
  escalated: 'grievance:escalated',
  closed: 'grievance:closed',
};

const CREATE_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
];

const HR_MANAGE_ROLES = [ROLES.HR_DIRECTOR];
const CM_ROLES = [ROLES.CREWING_MANAGER];
const CO_ROLES = [ROLES.CREWING_OFFICER, ROLES.SENIOR_CREWING_OFFICER];
const SUPT_ROLES = [ROLES.CREWING_SUPERINTENDENT];
const DPA_ROLES = [ROLES.DPA];

const READ_ROLES = [
  ...HR_MANAGE_ROLES,
  ...CM_ROLES,
  ...CO_ROLES,
  ...SUPT_ROLES,
  ...DPA_ROLES,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CREWING_MANAGER,
];

function roleAllowed(role, list) {
  return Boolean(role && list.includes(role));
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

function pickText(...values) {
  for (const v of values) {
    if (v == null) continue;
    const t = String(v).trim();
    if (t) return t;
  }
  return '';
}

function normalizeCategory(raw) {
  const c = String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (CATEGORIES.includes(c)) return c;
  const map = {
    harassment: 'harassment',
    working_conditions: 'working_conditions',
    wage_dispute: 'wage_dispute',
    wages: 'wage_dispute',
    discrimination: 'discrimination',
    safety: 'safety_violation',
    safety_violation: 'safety_violation',
    insubordination: 'insubordination',
    substance_abuse: 'substance_abuse',
    working_hours: 'working_hours',
    food_provisions: 'food_provisions',
    food_quality: 'food_provisions',
    accommodation: 'accommodation',
    bullying: 'bullying',
    medical: 'medical',
    shore_leave: 'shore_leave',
    other: 'other',
  };
  return map[c] || null;
}

function normalizeSeverity(raw) {
  const s = String(raw || 'medium').trim().toLowerCase();
  return SEVERITIES.includes(s) ? s : 'medium';
}

function actorVesselId(actor) {
  return oid(actor.vesselId || actor.activeStaffVesselId);
}

function isRaiser(doc, actor) {
  if (!doc || !actor) return false;
  if (actor.staffId && doc.reporterStaffId && String(doc.reporterStaffId) === String(actor.staffId)) {
    return true;
  }
  if (actor.staffId && doc.createdBy && String(doc.createdBy) === String(actor.staffId)) {
    return true;
  }
  if (actor.userId && doc.createdBy && String(doc.createdBy) === String(actor.userId)) {
    return true;
  }
  return false;
}

function canReadCase(doc, actor) {
  if (actor.userType === 'admin') return true;
  if (roleAllowed(actor.role, HR_MANAGE_ROLES)) return true;
  if (isRaiser(doc, actor)) return true;
  if (roleAllowed(actor.role, DPA_ROLES) && doc.mlcCategory) return true;
  if (roleAllowed(actor.role, SUPT_ROLES)) {
    if (doc.stage === 'supt_investigation' || doc.escalationTargetRole === ROLES.CREWING_SUPERINTENDENT) {
      return true;
    }
    if (doc.status === 'escalated' && /superintendent|supt/.test(String(doc.escalationTargetRole || ''))) {
      return true;
    }
  }
  if (roleAllowed(actor.role, CO_ROLES)) return true;
  if (roleAllowed(actor.role, CM_ROLES)) {
    if (doc.recordType === 'disciplinary') return true;
    if (doc.disciplinary?.pendingCmDecision) return true;
    if (doc.anonymous && doc.status === 'open' && doc.stage === 'filed') return false;
    if (doc.status === 'escalated' || doc.stage !== 'filed') return true;
    return !doc.anonymous;
  }
  if (roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER])) {
    const bound = actorVesselId(actor);
    if (!bound) return isRaiser(doc, actor);
    if (doc.vessel && String(doc.vessel) === String(bound)) return true;
    return isRaiser(doc, actor);
  }
  return false;
}

function canSeeIdentity(doc, actor) {
  if (actor.userType === 'admin') return true;
  if (roleAllowed(actor.role, HR_MANAGE_ROLES)) return true;
  if (isRaiser(doc, actor)) return true;
  if (doc.anonymous) return false;
  return roleAllowed(actor.role, [...CO_ROLES, ...SUPT_ROLES, ...CM_ROLES]);
}

function canSeeFullDescription(doc, actor) {
  if (!doc.anonymous) return canReadCase(doc, actor);
  if (roleAllowed(actor.role, HR_MANAGE_ROLES)) return true;
  if (isRaiser(doc, actor)) return true;
  if (roleAllowed(actor.role, DPA_ROLES) && doc.mlcCategory) return true;
  if (roleAllowed(actor.role, SUPT_ROLES) && doc.stage === 'supt_investigation') return true;
  return false;
}

function serializeGrievance(doc, actor, { listView = false } = {}) {
  if (!doc) return null;
  const row = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const readOk = canReadCase(row, actor);
  if (!readOk) return null;

  const showIdentity = canSeeIdentity(row, actor);
  const showDesc = canSeeFullDescription(row, actor);

  let filedByLabel = 'Confidential';
  if (showIdentity) {
    filedByLabel = row.anonymous
      ? 'Anonymous (authorized view)'
      : (row.crewName || row.reporterName || row.createdByName || 'Named crew');
  } else if (!row.anonymous && row.crewName) {
    filedByLabel = row.crewName;
  }

  const base = {
    id: String(row._id),
    grievanceId: String(row._id),
    grievanceCode: row.grievanceCode || '',
    recordType: row.recordType || 'grievance',
    status: row.status,
    stage: row.stage,
    category: row.category,
    mlcCategory: Boolean(row.mlcCategory),
    severity: row.severity,
    description: showDesc ? row.description : (listView ? '[Confidential]' : '[Confidential — insufficient access]'),
    vesselId: row.vessel
      ? String(typeof row.vessel === 'object' ? (row.vessel._id || row.vessel.id) : row.vessel)
      : null,
    vesselName: row.vesselName
      || (row.vessel && typeof row.vessel === 'object' ? row.vessel.name : '')
      || '',
    crewId: showIdentity && row.crew ? String(row.crew) : null,
    crewName: showIdentity ? (row.crewName || '') : (row.anonymous ? 'Confidential' : (row.crewName || '—')),
    filedBy: filedByLabel,
    anonymous: Boolean(row.anonymous),
    incidentDate: row.incidentDate || null,
    receivedDate: row.receivedDate || row.createdAt,
    initialResponse: row.initialResponse || '',
    escalationTargetRole: row.escalationTargetRole || '',
    targetResolutionDate: row.targetResolutionDate || null,
    assignedInvestigatorName: row.assignedInvestigatorName || '',
    coPriority: row.coPriority || '',
    coAction: row.coAction || '',
    coReviewNotes: listView && row.anonymous && !canSeeFullDescription(row, actor) ? '' : (row.coReviewNotes || ''),
    resolutionNotes: row.resolutionNotes || '',
    closureNotes: row.closureNotes || '',
    dpaVerified: Boolean(row.dpaVerified),
    dpaVerifiedAt: row.dpaVerifiedAt || null,
    disciplinary: row.disciplinary || {},
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    closedAt: row.closedAt || null,
    createdByName: showIdentity ? row.createdByName : '',
  };

  if (!listView && canReadCase(row, actor)) {
    base.history = (row.history || []).map((h) => ({
      action: h.action,
      notes: h.notes,
      actedByName: h.actedByName,
      actedByRole: h.actedByRole,
      createdAt: h.createdAt,
    }));
  }

  return base;
}

function emitGrievance(event, clientOid, record, extra = {}) {
  emitSocketEvent(event, {
    action: extra.action || 'updated',
    clientId: String(clientOid),
    id: String(record._id || record.id || ''),
    grievanceCode: record.grievanceCode || '',
    status: record.status,
    stage: record.stage,
    recordType: record.recordType,
    mlcCategory: record.mlcCategory,
  });
}

/** F27 — always broadcast updated + status so all portals refresh badges (~1s debounce on client). */
function emitGrievanceLive(clientOid, record, extra = {}) {
  emitGrievance(GRIEVANCE_EVENTS.updated, clientOid, record, extra);
  emitGrievance(GRIEVANCE_EVENTS.status, clientOid, record, extra);
}

function emitGrievanceLifecycle(clientOid, record, lifecycleEvent, extra = {}) {
  emitGrievanceLive(clientOid, record, extra);
  if (lifecycleEvent) {
    emitGrievance(lifecycleEvent, clientOid, record, extra);
  }
}

async function nextGrievanceCode(clientOid) {
  const year = new Date().getUTCFullYear();
  const prefix = `GRV-${year}-`;
  const latest = await Grievance.findOne({
    client: clientOid,
    grievanceCode: new RegExp(`^${prefix}`),
  })
    .sort({ grievanceCode: -1 })
    .select('grievanceCode')
    .lean();
  let seq = 1;
  if (latest?.grievanceCode) {
    const n = parseInt(String(latest.grievanceCode).split('-').pop(), 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function pushHistory(doc, action, actor, notes = '', meta = null) {
  doc.history = doc.history || [];
  doc.history.push({
    action,
    notes,
    actedBy: oid(actor.staffId) || oid(actor.userId),
    actedByName: actor.staffName || '',
    actedByRole: actor.role || '',
    meta,
  });
  doc.markModified('history');
}

function assertRead(actor) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, READ_ROLES)) return;
  if (actor.userType === 'vessel') return;
  throw httpError('Not authorized to view grievances', 403);
}

function assertCreate(actor) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, CREATE_ROLES)) return;
  if (actor.userType === 'vessel') return;
  throw httpError('Not authorized to file grievances', 403);
}

async function applyVesselScope(filter, clientOid, actor, query = {}) {
  const bound = actorVesselId(actor);
  if (actor.userType === 'vessel' || roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER])) {
    if (bound) filter.vessel = bound;
    return;
  }
  const requested = pickText(query.vesselId, query.vessel);
  if (requested) {
    const v = oid(requested);
    if (v) filter.vessel = v;
  }
}

async function listGrievances(clientId, query = {}, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  await applyVesselScope(filter, clientOid, actor, query);

  const status = pickText(query.status).toLowerCase();
  if (status && status !== 'all' && GRIEVANCE_STATUSES.includes(status)) {
    filter.status = status;
  }
  const severity = normalizeSeverity(query.severity);
  if (query.severity && query.severity !== 'all') filter.severity = severity;
  const category = normalizeCategory(query.category);
  if (category && query.category !== 'all') filter.category = category;
  const recordType = pickText(query.recordType).toLowerCase();
  if (recordType && recordType !== 'all') filter.recordType = recordType;
  if (query.mlcOnly === 'true' || query.mlc === 'true') filter.mlcCategory = true;
  if (query.own === 'true' || query.mine === 'true') {
    filter.$or = [
      { reporterStaffId: oid(actor.staffId) },
      { createdBy: oid(actor.staffId) || oid(actor.userId) },
    ];
  }
  if (query.pendingCm === 'true') {
    filter['disciplinary.pendingCmDecision'] = true;
  }

  let rows = await Grievance.find(filter)
    .populate('vessel', 'name imoNumber')
    .sort({ createdAt: -1 })
    .limit(Math.min(Number(query.limit) || 200, 500));

  const search = pickText(query.search, query.q).toLowerCase();
  if (search) {
    rows = rows.filter((row) => {
      const hay = [
        row.grievanceCode,
        row.category,
        row.status,
        row.stage,
        canSeeIdentity(row, actor) ? row.crewName : '',
        canSeeFullDescription(row, actor) ? row.description : '',
      ].join(' ').toLowerCase();
      return hay.includes(search);
    });
  }

  const serialized = rows
    .map((row) => {
      const withVessel = row.toObject ? row.toObject() : row;
      if (withVessel.vessel && typeof withVessel.vessel === 'object') {
        withVessel.vesselName = withVessel.vessel.name;
      }
      return serializeGrievance(withVessel, actor, { listView: true });
    })
    .filter(Boolean);

  return { ok: true, data: { grievances: serialized, count: serialized.length } };
}

async function getGrievanceById(clientId, grievanceId, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  if (!clientOid || !id) throw httpError('Invalid grievance id', 400);

  const row = await Grievance.findOne({ _id: id, client: clientOid }).populate('vessel', 'name imoNumber');
  if (!row) throw httpError('Grievance not found', 404);
  if (!canReadCase(row, actor)) throw httpError('Access denied', 403);

  const obj = row.toObject();
  if (obj.vessel && typeof obj.vessel === 'object') obj.vesselName = obj.vessel.name;

  return { ok: true, data: serializeGrievance(obj, actor, { listView: false }) };
}

async function createGrievance(clientId, body = {}, actor = {}, options = {}) {
  assertCreate(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const category = normalizeCategory(body.category);
  if (!category) throw httpError(`category is required. Allowed: ${CATEGORIES.join(', ')}`, 400);

  const description = pickText(body.description);
  if (!description) throw httpError('description is required', 400);

  if (pickText(body.status, body.verified, body.stage)) {
    throw httpError('status, stage and verified are server-controlled', 400);
  }

  const idempotencyKey = pickText(options.idempotencyKey, body.idempotencyKey);
  const scopedKey = idempotencyKey ? `${clientOid}:${idempotencyKey}` : '';
  if (scopedKey) {
    const existing = await Grievance.findOne({ idempotencyKey: scopedKey });
    if (existing) {
      return {
        ok: true,
        data: {
          grievance: serializeGrievance(existing, actor),
          duplicate: true,
        },
      };
    }
  }

  const vesselOid = oid(body.vesselId || body.vessel);
  if (vesselOid) {
    const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid });
    if (!vessel) throw httpError('Vessel not found', 400);
    if (roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER]) || actor.userType === 'vessel') {
      const bound = actorVesselId(actor);
      if (bound && String(bound) !== String(vesselOid)) {
        throw httpError('Not authorized for this vessel', 403);
      }
    }
  }

  const anonymous = body.anonymous === true || body.anonymous === 'true';
  const recordType = pickText(body.recordType).toLowerCase() === 'complaint'
    ? 'complaint'
    : pickText(body.recordType).toLowerCase() === 'disciplinary'
      ? 'disciplinary'
      : 'grievance';

  if (recordType === 'disciplinary' && !roleAllowed(actor.role, HR_MANAGE_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only HR Director may file disciplinary cases', 403);
  }
  if (recordType === 'complaint' && roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER])) {
    throw httpError('Onboard filing uses grievance record type', 400);
  }

  const doc = new Grievance({
    client: clientOid,
    grievanceCode: await nextGrievanceCode(clientOid),
    recordType,
    status: 'open',
    stage: recordType === 'disciplinary' ? 'disciplinary' : 'filed',
    category,
    mlcCategory: isMlcCategory(category),
    severity: normalizeSeverity(body.severity),
    description,
    vessel: vesselOid || undefined,
    crew: oid(body.crewId || body.crew) || undefined,
    crewName: pickText(body.crewName),
    anonymous,
    reporterStaffId: oid(actor.staffId) || undefined,
    reporterName: anonymous ? '' : pickText(body.reporterName, actor.staffName),
    incidentDate: body.incidentDate ? new Date(body.incidentDate) : null,
    receivedDate: body.receivedDate ? new Date(body.receivedDate) : new Date(),
    initialResponse: pickText(body.initialResponse),
    escalationTargetRole: pickText(body.escalationTargetRole, body.escalationRequired),
    targetResolutionDate: body.targetResolutionDate ? new Date(body.targetResolutionDate) : null,
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
    idempotencyKey: scopedKey || undefined,
    disciplinary: recordType === 'disciplinary' ? {
      offence: pickText(body.offence),
      proposedAction: pickText(body.proposedAction),
      pendingCmDecision: true,
    } : {},
  });

  pushHistory(doc, 'created', actor, 'Case filed');
  await doc.save();
  emitGrievanceLifecycle(clientOid, doc, GRIEVANCE_EVENTS.created, { action: 'created' });

  return {
    ok: true,
    data: {
      grievance: serializeGrievance(doc, actor),
      grievanceId: String(doc._id),
      message: 'Grievance created',
    },
  };
}

async function loadAndAuthorize(clientOid, id, actor) {
  const row = await Grievance.findOne({ _id: id, client: clientOid });
  if (!row) throw httpError('Grievance not found', 404);
  if (!canReadCase(row, actor)) throw httpError('Access denied', 403);
  return row;
}

async function patchGrievance(clientId, grievanceId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  if (!clientOid || !id) throw httpError('Invalid id', 400);

  if (!roleAllowed(actor.role, HR_MANAGE_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only HR Director may update case assignment metadata', 403);
  }

  const row = await loadAndAuthorize(clientOid, id, actor);
  if (['closed'].includes(row.status)) throw httpError('Case is closed', 400);

  const wantsAssign = body.status === 'under_investigation'
    || (body.assignedInvestigatorName != null && String(body.assignedInvestigatorName).trim() !== '');
  if (wantsAssign) {
    const investigatorName = pickText(body.assignedInvestigatorName);
    if (!investigatorName) {
      throw httpError('assignedInvestigatorName is required to assign an investigator', 400);
    }
    row.assignedInvestigatorName = investigatorName;
  }
  if (body.assignedInvestigatorStaffId != null) {
    row.assignedInvestigatorStaffId = oid(body.assignedInvestigatorStaffId);
  }
  if (body.status && GRIEVANCE_STATUSES.includes(body.status)) {
    row.status = body.status;
    if (body.status === 'under_investigation') row.stage = 'hr_investigation';
  }

  pushHistory(row, 'patched', actor, pickText(body.notes));
  await row.save();
  emitGrievanceLive(clientOid, row, { action: wantsAssign ? 'assigned' : 'patched' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

function assertCaseOpenForWorkflow(row, actionLabel = 'update') {
  if (['closed'].includes(row.status)) {
    throw httpError(`Cannot ${actionLabel} a closed case`, 400);
  }
}

async function reviewGrievance(clientId, grievanceId, body = {}, actor = {}) {
  if (!roleAllowed(actor.role, CO_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Officer may submit initial review', 403);
  }
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);
  assertCaseOpenForWorkflow(row, 'review');
  if (row.status !== 'open') {
    throw httpError('Initial review applies to open cases only', 400);
  }

  row.coPriority = pickText(body.coPriority, body.priority) || row.coPriority;
  const actionLabel = pickText(body.coAction, body.action) || row.coAction || '';
  row.coAction = actionLabel;
  row.coReviewNotes = pickText(body.coReviewNotes, body.notes, body.comments) || row.coReviewNotes;
  row.stage = 'co_review';

  const actionLower = actionLabel.toLowerCase();
  if (actionLower.includes('request more info')) {
    row.status = 'open';
    row.escalationTargetRole = ROLES.MASTER;
    pushHistory(row, 'co_review_request_info', actor, row.coReviewNotes, { coAction: actionLabel });
  } else if (actionLower.includes('forward to master')) {
    row.status = 'open';
    row.escalationTargetRole = ROLES.MASTER;
    pushHistory(row, 'co_review_forward_master', actor, row.coReviewNotes, { coAction: actionLabel });
  } else {
    row.status = 'under_investigation';
    pushHistory(row, 'co_review', actor, row.coReviewNotes, { coAction: actionLabel });
  }
  await row.save();
  emitGrievanceLive(clientOid, row, { action: 'co_review' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function escalateGrievance(clientId, grievanceId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);

  const isVesselActor =
    actor.userType === 'vessel'
    || roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER]);
  if (isVesselActor) {
    throw httpError(
      'Vessel cannot escalate directly — Crewing Officer reviews in Complaints and escalates to Superintendent',
      403,
    );
  }

  const allowed =
    roleAllowed(actor.role, [...CO_ROLES, ...HR_MANAGE_ROLES])
    || actor.userType === 'admin';
  if (!allowed) throw httpError('Not authorized to escalate', 403);

  if (['closed', 'resolved'].includes(row.status)) {
    throw httpError('Cannot escalate a resolved or closed case', 400);
  }

  if (roleAllowed(actor.role, CO_ROLES) && !['open', 'under_investigation'].includes(row.status)) {
    throw httpError('Crewing Officer may escalate open or under-investigation cases only', 400);
  }
  const target = pickText(body.escalationTargetRole, body.escalatedTo, body.targetRole)
    || ROLES.CREWING_SUPERINTENDENT;

  row.escalationTargetRole = target;
  row.status = 'escalated';
  row.stage = target.includes('superintendent') ? 'supt_investigation' : 'hr_investigation';

  pushHistory(row, 'escalated', actor, pickText(body.notes), { target });
  await row.save();
  emitGrievanceLifecycle(clientOid, row, GRIEVANCE_EVENTS.escalated, { action: 'escalated' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function resolveGrievance(clientId, grievanceId, body = {}, actor = {}) {
  if (!roleAllowed(actor.role, HR_MANAGE_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only HR Director may resolve cases', 403);
  }
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);
  if (['closed', 'resolved'].includes(row.status)) {
    throw httpError('Case is already resolved or closed', 400);
  }
  if (!['open', 'under_investigation', 'escalated'].includes(row.status)) {
    throw httpError('Resolve applies to open, under-investigation, or escalated cases', 400);
  }

  const resolutionNotes = pickText(body.resolutionNotes, body.notes);
  if (!resolutionNotes) {
    throw httpError('resolutionNotes is required to resolve a case', 400);
  }
  row.resolutionNotes = resolutionNotes;
  row.status = 'resolved';
  row.stage = 'hr_investigation';
  pushHistory(row, 'resolved', actor, row.resolutionNotes);
  await row.save();
  emitGrievanceLive(clientOid, row, { action: 'resolved' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function closeGrievance(clientId, grievanceId, body = {}, actor = {}) {
  if (!roleAllowed(actor.role, HR_MANAGE_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only HR Director may close cases', 403);
  }
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);

  if (row.status === 'closed') {
    throw httpError('Case is already closed', 400);
  }
  if (row.status !== 'resolved') {
    throw httpError('Case must be resolved before close', 400);
  }
  if (row.mlcCategory && !row.dpaVerified) {
    throw httpError('MLC cases require DPA verification before close', 400);
  }

  row.closureNotes = pickText(body.closureNotes, body.notes) || row.closureNotes;
  row.status = 'closed';
  row.stage = 'closed';
  row.closedAt = new Date();
  pushHistory(row, 'closed', actor, row.closureNotes);
  await row.save();
  emitGrievanceLifecycle(clientOid, row, GRIEVANCE_EVENTS.closed, { action: 'closed' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function verifyGrievance(clientId, grievanceId, body = {}, actor = {}) {
  if (!roleAllowed(actor.role, DPA_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only DPA may verify MLC cases', 403);
  }
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);
  if (!row.mlcCategory) throw httpError('DPA verification applies to MLC categories only', 403);
  if (row.status === 'closed') throw httpError('Cannot verify a closed case', 400);
  if (row.dpaVerified) throw httpError('Case already DPA verified', 400);

  row.dpaVerified = true;
  row.dpaVerifiedAt = new Date();
  row.dpaVerifiedByName = actor.staffName || '';
  row.stage = 'dpa_verification';
  pushHistory(row, 'dpa_verified', actor, pickText(body.notes));
  await row.save();
  emitGrievanceLive(clientOid, row, { action: 'dpa_verified' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function disciplinaryDecision(clientId, grievanceId, body = {}, actor = {}) {
  if (!roleAllowed(actor.role, CM_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Manager may decide disciplinary cases', 403);
  }
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);

  if (row.status === 'closed') {
    throw httpError('Cannot decide on a closed case', 400);
  }
  if (row.recordType !== 'disciplinary' && !row.disciplinary?.pendingCmDecision) {
    throw httpError('Not a pending disciplinary case', 400);
  }

  row.disciplinary = row.disciplinary || {};
  const cmDecisionVal = pickText(body.cmDecision, body.decision);
  if (!cmDecisionVal) {
    throw httpError('cmDecision is required', 400);
  }
  row.disciplinary.cmDecision = cmDecisionVal;
  row.disciplinary.warningType = pickText(body.warningType) || row.disciplinary.warningType;
  row.disciplinary.blacklistPermanent = body.blacklistPermanent === true;
  row.disciplinary.appealOutcome = pickText(body.appealOutcome) || row.disciplinary.appealOutcome;
  row.disciplinary.pendingCmDecision = false;
  row.recordType = 'disciplinary';
  row.status = 'resolved';

  pushHistory(row, 'disciplinary_decision', actor, row.disciplinary.cmDecision);
  await row.save();
  emitGrievanceLive(clientOid, row, { action: 'disciplinary_decision' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

async function getGrievanceHistory(clientId, grievanceId, actor = {}) {
  const result = await getGrievanceById(clientId, grievanceId, actor);
  return {
    ok: true,
    data: { history: result.data?.history || [] },
  };
}

function coActionNeedsVesselResponse(row) {
  const action = String(row.coAction || '').toLowerCase();
  if (!action || action.includes('vessel response received')) return false;
  return action.includes('request more info') || action.includes('forward to master');
}

function assertVesselActorOnCase(row, actor) {
  const isVesselRole =
    actor.userType === 'vessel'
    || roleAllowed(actor.role, [ROLES.MASTER, ROLES.CHIEF_OFFICER])
    || actor.userType === 'admin';
  if (!isVesselRole) {
    throw httpError('Only vessel Master or Chief Officer may submit onboard responses', 403);
  }
  const bound = actorVesselId(actor);
  if (bound && row.vessel && String(row.vessel) !== String(bound)) {
    throw httpError('Not authorized for this vessel', 403);
  }
}

async function recordVesselResponse(clientId, grievanceId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(grievanceId);
  const row = await loadAndAuthorize(clientOid, id, actor);
  assertVesselActorOnCase(row, actor);

  if (row.status !== 'open') {
    throw httpError('Vessel response applies to open cases only', 400);
  }
  if (!coActionNeedsVesselResponse(row)) {
    throw httpError('No pending Crewing Officer request for vessel response on this case', 400);
  }

  const notes = pickText(body.responseNotes, body.notes, body.initialResponse);
  if (!notes) {
    throw httpError('responseNotes is required', 400);
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const block = `[Onboard response ${stamp}]: ${notes}`;
  row.initialResponse = row.initialResponse ? `${row.initialResponse}\n\n${block}` : block;
  row.escalationTargetRole = ROLES.CREWING_OFFICER;
  row.stage = 'co_review';
  row.coAction = 'Vessel response received';
  pushHistory(row, 'vessel_response', actor, notes);
  await row.save();
  emitGrievanceLive(clientOid, row, { action: 'vessel_response' });
  return { ok: true, data: serializeGrievance(row, actor) };
}

module.exports = {
  GRIEVANCE_EVENTS,
  READ_ROLES,
  CREATE_ROLES,
  listGrievances,
  getGrievanceById,
  createGrievance,
  patchGrievance,
  reviewGrievance,
  escalateGrievance,
  resolveGrievance,
  closeGrievance,
  verifyGrievance,
  disciplinaryDecision,
  getGrievanceHistory,
  recordVesselResponse,
  serializeGrievance,
  coActionNeedsVesselResponse,
};
