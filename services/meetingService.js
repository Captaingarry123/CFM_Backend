/**
 * F29 — Meetings & Management Review
 * One Meeting document shared by DPA, Crewing Manager, and Crewing Superintendent.
 * DPA and Crewing Manager create. Crewing Superintendent is read-only.
 * No approval chain.
 */

const mongoose = require('mongoose');
const Meeting = require('../models/Meeting');
const {
  REVIEW_PERIODS,
  DPA_LOCATIONS,
  LOCATIONS,
  CHAIRED_BY,
  DPA_ATTENDEES,
  MEETING_TYPES,
  PRIORITIES,
  DURATIONS,
  RECURRING,
  ACTION_STATUSES,
} = require('../models/Meeting');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { nextSequentialReferenceCode } = require('./referenceIdService');
const { emitSocketEvent } = require('./socketService');

const MEETING_SOCKET = {
  created: 'meeting:created',
  updated: 'meeting:updated',
  minutes: 'meeting:minutes:updated',
  actionItem: 'meeting:action-item:updated',
  completed: 'meeting:completed',
  closed: 'meeting:closed',
};

function emitMeetingLive(clientOid, record, extra = {}) {
  const payload = {
    action: extra.action || 'updated',
    clientId: String(clientOid),
    id: String(record._id || record.id || ''),
    referenceCode: record.referenceCode || '',
    status: record.status,
  };
  emitSocketEvent(MEETING_SOCKET.updated, payload);
  if (extra.lifecycle) {
    emitSocketEvent(extra.lifecycle, payload);
  }
}

function pushHistory(row, action, actor, notes = '') {
  if (!Array.isArray(row.history)) row.history = [];
  row.history.push({
    action,
    notes: notes || '',
    actedByName: actor.staffName || '',
    actedByRole: actor.role || '',
    createdAt: new Date(),
  });
}

const READ_ROLES = [ROLES.DPA, ROLES.CREWING_MANAGER, ROLES.CREWING_SUPERINTENDENT];
const CREATE_ROLES = [ROLES.DPA, ROLES.CREWING_MANAGER];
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

const ROLE_LABELS = {
  [ROLES.DPA]: 'DPA',
  [ROLES.MD_DIRECTOR]: 'MD Director',
  [ROLES.HR_DIRECTOR]: 'HR Director',
  [ROLES.FLEET_DIRECTOR]: 'Fleet Director',
  [ROLES.CREWING_MANAGER]: 'Crewing Manager',
  [ROLES.CREWING_SUPERINTENDENT]: 'Crewing Superintendent',
  [ROLES.TECH_DIRECTOR]: 'Technical Manager',
  [ROLES.HOD]: 'HOD',
  [ROLES.MASTER]: 'Master',
  [ROLES.CHIEF_OFFICER]: 'Chief Officer',
  [ROLES.CHIEF_ENGINEER]: 'Chief Engineer',
};

function roleAllowed(role, list) {
  return Boolean(role) && list.includes(role);
}

function oid(id) {
  if (!id) return null;
  const value = id._id || id;
  const str = String(value);
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isDupKey(error) {
  return error && (error.code === 11000 || error.code === 11001);
}

function roleAllowedValue(value, list) {
  return list.includes(value);
}

function parseDateOnly(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      Number.isNaN(date.getTime())
      || date.getUTCFullYear() !== year
      || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

function normalizeToken(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function businessKeyOf(clientOid, title, date, attendees) {
  const people = [...attendees].map(normalizeToken).filter(Boolean).sort();
  return [String(clientOid), normalizeToken(title), dateKey(date), people.join('|')].join('|');
}

function isVesselBound(actor = {}) {
  return actor.userType === 'vessel' || roleAllowed(actor.role, VESSEL_BOUND_ROLES);
}

function ownVesselIds(actor = {}) {
  const ids = [];
  if (actor.vesselId) ids.push(String(actor.vesselId));
  if (actor.activeStaffVesselId) ids.push(String(actor.activeStaffVesselId));
  if (Array.isArray(actor.assignedVesselIds)) {
    actor.assignedVesselIds.forEach((id) => ids.push(String(id)));
  }
  return [...new Set(ids.filter((id) => oid(id)))];
}

function assertRead(actor = {}) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, READ_ROLES)) return;
  if (isVesselBound(actor)) return;
  throw httpError('Role not permitted for this action', 403);
}

function assertCreate(actor = {}) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, CREATE_ROLES)) return;
  throw httpError('Role not permitted for this action', 403);
}

function optionalString(value, field) {
  if (value == null) return '';
  if (typeof value !== 'string') throw httpError(`${field} must be a string`, 400);
  return value.trim();
}

function enumOrDefault(value, allowed, fallback, field) {
  const text = optionalString(value, field);
  if (!text) return fallback;
  if (!roleAllowedValue(text, allowed)) throw httpError(`${field} is not allowed`, 400);
  return text;
}

function isDpaContract(actor = {}, body = {}, existing = null) {
  if (actor.role === ROLES.DPA) return true;
  if (String(body.reviewPeriod || existing?.reviewPeriod || '').trim()) return true;
  const meetingType = String(body.meetingType || existing?.meetingType || '').trim();
  return meetingType === 'Management';
}

function normalizeAttendees(value) {
  if (value == null || value === '') return [];
  let parts = [];
  if (Array.isArray(value)) {
    parts = value.flatMap((item) => {
      if (typeof item !== 'string') return [null];
      return String(item).split(/[,\n\r]+/);
    });
  } else if (typeof value === 'string') {
    parts = value.split(/[,\n\r]+/);
  } else {
    return [];
  }
  if (parts.some((item) => item == null)) {
    throw httpError('attendees is required', 400);
  }
  const seen = new Set();
  const attendees = [];
  parts.forEach((item) => {
    const text = String(item || '').trim().replace(/\s+/g, ' ');
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    attendees.push(text);
  });
  return attendees;
}

function normalizeStringList(value, field) {
  if (value == null || value === '') return [];
  let parts = [];
  if (Array.isArray(value)) {
    parts = value.map((item) => {
      if (typeof item !== 'string') throw httpError(`${field} must be a list of strings`, 400);
      return item;
    });
  } else if (typeof value === 'string') {
    parts = value.split(/[,\n\r]+/);
  } else {
    throw httpError(`${field} must be a list of strings`, 400);
  }
  const seen = new Set();
  const list = [];
  parts.forEach((item) => {
    const text = String(item || '').trim().replace(/\s+/g, ' ');
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(text);
  });
  return list;
}

function assignActionRefs(items) {
  const used = new Set(items.map((item) => item.ref).filter(Boolean));
  let seq = 1;
  return items.map((item) => {
    if (item.ref) return item;
    let ref = '';
    do {
      ref = `AI-${String(seq).padStart(3, '0')}`;
      seq += 1;
    } while (used.has(ref));
    used.add(ref);
    return { ...item, ref };
  });
}

function normalizeActionItems(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw httpError('actionItems must be an array', 400);
  const items = value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw httpError('actionItems must be an array', 400);
    }
    const statusText = item.status == null || item.status === ''
      ? 'In Progress'
      : String(item.status).trim();
    if (!ACTION_STATUSES.includes(statusText)) {
      throw httpError('action item status is not allowed', 400);
    }
    const priorityText = item.priority == null || item.priority === ''
      ? 'Normal'
      : String(item.priority).trim();
    if (!PRIORITIES.includes(priorityText)) {
      throw httpError('priority is not allowed', 400);
    }
    let dueDate = null;
    if (item.dueDate != null && String(item.dueDate).trim() !== '') {
      dueDate = parseDateOnly(item.dueDate);
      if (!dueDate) throw httpError('dueDate is invalid', 400);
    }
    const ref = item.ref == null ? '' : String(item.ref).trim();
    const title = item.title == null ? '' : String(item.title).trim();
    const description = item.description == null ? '' : String(item.description).trim();
    const owner = item.owner == null ? '' : String(item.owner).trim();
    return {
      ref,
      title,
      description,
      owner,
      dueDate,
      priority: priorityText,
      status: statusText,
    };
  }).filter((item) => item.title || item.description || item.owner || item.dueDate);

  return assignActionRefs(items.map((item) => {
    const title = item.title || item.description;
    const description = item.description || item.title;
    if (!title) throw httpError('Action title is required', 400);
    if (!item.owner) throw httpError('Action assignee is required', 400);
    if (!item.dueDate) throw httpError('Action due date is required', 400);
    return { ...item, title, description };
  }));
}

function actorTokens(actor = {}) {
  const tokens = new Set();
  const add = (value) => {
    const token = normalizeToken(value);
    if (token) tokens.add(token);
  };
  add(actor.role);
  add(ROLE_LABELS[actor.role]);
  add(actor.staffName);
  add(actor.userId);
  add(actor.staffId);
  return tokens;
}

function listMatchesActor(values, actor) {
  const tokens = actorTokens(actor);
  return (values || []).some((value) => tokens.has(normalizeToken(value)));
}

function isOrganizer(row, actor) {
  const createdBy = row.createdBy ? String(row.createdBy._id || row.createdBy) : '';
  if (!createdBy) return false;
  const staffId = actor.staffId ? String(actor.staffId) : '';
  const userId = actor.userId ? String(actor.userId) : '';
  return createdBy === staffId || createdBy === userId;
}

function passesVisibility(row, actor, mode) {
  if (mode === 'all') return true;
  if (mode === 'pending') return listMatchesActor(row.attendees, actor) || isOrganizer(row, actor);
  return listMatchesActor(row.attendees, actor) || listMatchesActor(row.invitedRoles, actor);
}

function serializeActionItem(item) {
  return {
    ref: item.ref || '',
    title: item.title || item.description || '',
    description: item.description || '',
    owner: item.owner || '',
    dueDate: item.dueDate ? dateKey(new Date(item.dueDate)) : '',
    priority: item.priority || 'Normal',
    status: item.status || 'In Progress',
  };
}

function serializeMeeting(doc, actor = {}) {
  if (!doc) return null;
  const row = doc.toObject ? doc.toObject() : doc;
  const vesselObj = row.vessel && typeof row.vessel === 'object' ? row.vessel : null;
  const minutes = row.minutes || '';
  const actionItems = Array.isArray(row.actionItems) ? row.actionItems.map(serializeActionItem) : [];
  const openActionItems = actionItems.filter((a) => a.status !== 'Completed').length;
  const vesselId = vesselObj?._id
    ? String(vesselObj._id)
    : (row.vessel ? String(row.vessel) : '');
  return {
    meetingId: String(row._id),
    referenceCode: row.referenceCode || '',
    title: row.title || '',
    reviewPeriod: row.reviewPeriod || '',
    date: row.date ? dateKey(new Date(row.date)) : '',
    time: row.time || '',
    location: row.location || '',
    chairedBy: row.chairedBy || '',
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
    invitedRoles: Array.isArray(row.invitedRoles) ? row.invitedRoles : [],
    agenda: row.agenda || '',
    minutes,
    decisions: row.decisions || '',
    additionalNotes: row.additionalNotes || '',
    hasMinutes: Boolean(String(minutes).trim()),
    actionItems,
    actionItemCount: actionItems.length,
    openActionItems,
    meetingType: row.meetingType || 'Management',
    priority: row.priority || 'Normal',
    duration: row.duration || '',
    recurring: row.recurring || 'No',
    preMeetingMaterials: row.preMeetingMaterials || '',
    vesselId,
    vesselName: vesselId ? (row.vesselName || vesselObj?.name || '') : (row.vesselName || 'Fleet'),
    status: row.status,
    verified: row.verified === true,
    minutesPublished: row.minutesPublished === true,
    isOrganizer: isOrganizer(row, actor),
    canManage: canManageMeeting(row, actor),
    createdBy: row.createdBy ? String(row.createdBy._id || row.createdBy) : '',
    createdByName: row.createdByName || '',
    history: Array.isArray(row.history)
      ? row.history.map((h) => ({
        action: h.action,
        notes: h.notes,
        actedByName: h.actedByName,
        actedByRole: h.actedByRole,
        createdAt: h.createdAt,
      }))
      : [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function canManageMeeting(row, actor) {
  if (actor.userType === 'admin') return true;
  if (!roleAllowed(actor.role, CREATE_ROLES)) return false;
  return isOrganizer(row, actor);
}

function assertManage(row, actor) {
  if (!canManageMeeting(row, actor)) {
    throw httpError('Only the meeting organizer may perform this action', 403);
  }
}

function canUpdateActionItem(row, ref, actor) {
  if (canManageMeeting(row, actor)) return true;
  const item = (row.actionItems || []).find((a) => a.ref === ref);
  if (!item) return false;
  return listMatchesActor([item.owner], actor);
}

async function loadMeetingAuthorized(clientOid, id, actor) {
  const row = await Meeting.findOne({ _id: id, client: clientOid });
  if (!row) throw httpError('Meeting not found', 404);
  if (!canReadCase(row, actor)) throw httpError('Access denied', 403);
  return row;
}

function canReadCase(row, actor) {
  if (actor.userType === 'admin') return true;
  if (roleAllowed(actor.role, READ_ROLES)) return true;
  if (isOrganizer(row, actor)) return true;
  if (listMatchesActor(row.attendees, actor)) return true;
  if (listMatchesActor(row.invitedRoles, actor)) return true;
  if (isVesselBound(actor)) {
    const ids = ownVesselIds(actor);
    if (row.vessel && ids.includes(String(row.vessel))) return true;
  }
  return false;
}

async function resolveVessel(clientOid, rawVesselId, actor) {
  if (rawVesselId == null || String(rawVesselId).trim() === '') {
    return { vesselId: null, vesselName: 'Fleet' };
  }
  const vesselOid = oid(rawVesselId);
  if (!vesselOid) throw httpError('Vessel not found', 400);
  const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid }).select('name');
  if (!vessel) throw httpError('Vessel not found', 400);
  if (isVesselBound(actor)) {
    const own = new Set(ownVesselIds(actor));
    if (!own.has(String(vessel._id))) throw httpError('Vessel not found', 400);
  }
  return { vesselId: vessel._id, vesselName: vessel.name || '' };
}

async function applyVesselScope(filter, query, actor, clientOid) {
  if (isVesselBound(actor)) {
    const ids = ownVesselIds(actor).map((id) => oid(id)).filter(Boolean);
    filter.vessel = { $in: ids };
    return;
  }
  const raw = query.vesselId == null ? '' : String(query.vesselId).trim();
  if (!raw) return;
  const vesselOid = oid(raw);
  if (!vesselOid) throw httpError('Vessel not found', 400);
  const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid }).select('_id');
  if (!vessel) throw httpError('Vessel not found', 400);
  filter.vessel = vessel._id;
}

function validatePayload(body, actor) {
  const meetingType = enumOrDefault(body.meetingType, MEETING_TYPES, actor.role === ROLES.DPA ? 'Management' : 'Operations', 'meetingType');
  const dpaForm = isDpaContract(actor, { ...body, meetingType });
  const title = optionalString(body.title, 'title');
  if (!title) throw httpError('title is required', 400);

  let reviewPeriod = optionalString(body.reviewPeriod, 'reviewPeriod');
  if (dpaForm || meetingType === 'Management') {
    if (!reviewPeriod && REVIEW_PERIODS.includes(title)) reviewPeriod = title;
    if (!reviewPeriod) throw httpError('review period is required for management review', 400);
    if (!REVIEW_PERIODS.includes(reviewPeriod)) throw httpError('review period is not allowed', 400);
  } else {
    reviewPeriod = '';
  }

  const date = parseDateOnly(body.date);
  if (!date) throw httpError('date is required', 400);

  const attendees = normalizeAttendees(body.attendees);
  if (!attendees.length) throw httpError('attendees is required', 400);
  if (dpaForm) {
    const unknown = attendees.find((name) => !DPA_ATTENDEES.includes(name));
    if (unknown) throw httpError('attendees contains an invalid value', 400);
  }

  const location = dpaForm
    ? enumOrDefault(body.location, DPA_LOCATIONS, '', 'location')
    : enumOrDefault(body.location, LOCATIONS, '', 'location');
  if (!location) throw httpError('location is required', 400);
  const chairedBy = dpaForm
    ? enumOrDefault(body.chairedBy, CHAIRED_BY, 'MD Director', 'chairedBy')
    : enumOrDefault(body.chairedBy, CHAIRED_BY, '', 'chairedBy');
  if (!chairedBy) throw httpError('chairperson is required', 400);

  const time = optionalString(body.time, 'time');
  if (!time) throw httpError('time is required', 400);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw httpError('time is invalid', 400);
  }

  const agenda = optionalString(body.agenda, 'agenda');
  if (!agenda) throw httpError('agenda is required', 400);

  return {
    title,
    reviewPeriod,
    date,
    attendees,
    location,
    chairedBy,
    time,
    meetingType,
    priority: enumOrDefault(body.priority, PRIORITIES, 'Normal', 'priority'),
    duration: enumOrDefault(body.duration, DURATIONS, '', 'duration'),
    recurring: enumOrDefault(body.recurring, RECURRING, 'No', 'recurring'),
    agenda,
    minutes: optionalString(body.minutes, 'minutes'),
    decisions: optionalString(body.decisions, 'decisions'),
    additionalNotes: optionalString(body.additionalNotes, 'additionalNotes'),
    preMeetingMaterials: optionalString(body.preMeetingMaterials, 'preMeetingMaterials'),
    invitedRoles: normalizeStringList(body.invitedRoles, 'invitedRoles'),
    actionItems: normalizeActionItems(body.actionItems),
  };
}

async function findExisting(clientOid, { idempotencyKey, businessKey }) {
  if (idempotencyKey) {
    const byKey = await Meeting.findOne({ client: clientOid, idempotencyKey });
    if (byKey) return byKey;
  }
  if (businessKey) {
    const openMatch = await Meeting.findOne({
      client: clientOid,
      businessKey,
      status: 'scheduled',
    });
    if (openMatch) return openMatch;
  }
  return null;
}

async function insertMeeting(clientOid, payload) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const referenceCode = await nextSequentialReferenceCode({
      model: Meeting,
      field: 'referenceCode',
      prefix: 'MR',
      filter: { client: clientOid },
    });
    try {
      const row = await Meeting.create({ ...payload, referenceCode });
      return { row, duplicate: false };
    } catch (error) {
      if (!isDupKey(error)) throw error;
      const existing = await findExisting(clientOid, payload);
      if (existing) return { row: existing, duplicate: true };
    }
  }
  throw httpError('Failed to create meeting', 500);
}

async function listMeetings(clientId, query = {}, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  await applyVesselScope(filter, query, actor, clientOid);

  const status = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;
  let visibility = 'all';

  if (!status || status === 'all') {
    visibility = 'all';
  } else if (status === 'pending') {
    filter.status = 'scheduled';
    visibility = 'pending';
  } else if (status === 'completed') {
    filter.status = includeHistory ? { $in: ['completed', 'closed'] } : 'completed';
    visibility = 'done';
  } else if (status === 'scheduled') {
    filter.status = 'scheduled';
  } else if (status === 'closed') {
    filter.status = 'closed';
    visibility = 'done';
  } else {
    throw httpError('status is not allowed', 400);
  }

  const meetingType = String(query.meetingType || '').trim();
  if (meetingType && meetingType !== 'all') filter.meetingType = meetingType;

  const priority = String(query.priority || '').trim();
  if (priority && priority !== 'all') {
    if (!PRIORITIES.includes(priority)) throw httpError('priority is not allowed', 400);
    filter.priority = priority;
  }

  const dateFrom = parseDateOnly(query.dateFrom);
  const dateTo = parseDateOnly(query.dateTo);
  if (dateFrom || dateTo) {
    filter.date = {};
    if (dateFrom) filter.date.$gte = dateFrom;
    if (dateTo) filter.date.$lte = dateTo;
  }

  const rows = await Meeting.find(filter).sort({ date: -1, createdAt: -1 }).limit(500);
  let visible = rows.filter((row) => passesVisibility(row, actor, visibility));

  const search = String(query.search || '').trim().toLowerCase();
  if (search) {
    visible = visible.filter((row) => {
      const code = String(row.referenceCode || '').toLowerCase();
      const title = String(row.title || '').toLowerCase();
      return code.includes(search) || title.includes(search);
    });
  }

  return { ok: true, data: visible.map((row) => serializeMeeting(row, actor)) };
}

async function getMeeting(clientId, meetingId, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  if (!clientOid || !id) throw httpError('Invalid id', 400);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function updateMeeting(clientId, meetingId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  if (!clientOid || !id) throw httpError('Invalid id', 400);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  assertManage(row, actor);
  if (row.status === 'closed') throw httpError('Cannot update a closed meeting', 400);
  if (body.status != null) throw httpError('status cannot be set directly — use complete or close', 400);

  const dpaForm = isDpaContract(actor, body, row);
  if (body.title != null) {
    const titleInput = optionalString(body.title, 'title');
    if (!titleInput) throw httpError('title is required', 400);
    row.title = titleInput;
  }
  if (body.reviewPeriod != null || body.meetingType != null) {
    const meetingType = body.meetingType != null
      ? enumOrDefault(body.meetingType, MEETING_TYPES, row.meetingType, 'meetingType')
      : row.meetingType;
    const needsPeriod = dpaForm || meetingType === 'Management';
    const period = optionalString(body.reviewPeriod != null ? body.reviewPeriod : row.reviewPeriod, 'reviewPeriod');
    if (needsPeriod) {
      if (!period) throw httpError('review period is required for management review', 400);
      if (!REVIEW_PERIODS.includes(period)) throw httpError('review period is not allowed', 400);
      row.reviewPeriod = period;
    } else {
      row.reviewPeriod = '';
    }
  }
  if (body.date != null) {
    const date = parseDateOnly(body.date);
    if (!date) throw httpError('date is invalid', 400);
    row.date = date;
  }
  if (body.time != null) {
    const time = optionalString(body.time, 'time');
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw httpError('time is invalid', 400);
    row.time = time;
  }
  if (body.location != null) {
    row.location = dpaForm
      ? enumOrDefault(body.location, DPA_LOCATIONS, row.location, 'location')
      : enumOrDefault(body.location, LOCATIONS, row.location, 'location');
  }
  if (body.chairedBy != null) {
    row.chairedBy = enumOrDefault(body.chairedBy, CHAIRED_BY, row.chairedBy, 'chairedBy');
  }
  if (body.attendees != null) {
    const attendees = normalizeAttendees(body.attendees);
    if (!attendees.length) throw httpError('attendees is required', 400);
    row.attendees = attendees;
  }
  if (body.invitedRoles != null) row.invitedRoles = normalizeStringList(body.invitedRoles, 'invitedRoles');
  if (body.agenda != null) row.agenda = optionalString(body.agenda, 'agenda');
  if (body.minutes != null) row.minutes = optionalString(body.minutes, 'minutes');
  if (body.decisions != null) row.decisions = optionalString(body.decisions, 'decisions');
  if (body.additionalNotes != null) row.additionalNotes = optionalString(body.additionalNotes, 'additionalNotes');
  if (body.preMeetingMaterials != null) {
    row.preMeetingMaterials = optionalString(body.preMeetingMaterials, 'preMeetingMaterials');
  }
  if (body.meetingType != null) {
    row.meetingType = enumOrDefault(body.meetingType, MEETING_TYPES, row.meetingType, 'meetingType');
  }
  if (body.priority != null) {
    row.priority = enumOrDefault(body.priority, PRIORITIES, row.priority, 'priority');
  }
  if (body.duration != null) {
    row.duration = enumOrDefault(body.duration, DURATIONS, row.duration, 'duration');
  }
  if (body.recurring != null) {
    row.recurring = enumOrDefault(body.recurring, RECURRING, row.recurring, 'recurring');
  }
  if (body.actionItems != null) {
    row.actionItems = normalizeActionItems(body.actionItems);
  }
  if (body.vesselId !== undefined) {
    const { vesselId, vesselName } = await resolveVessel(clientOid, body.vesselId, actor);
    row.vessel = vesselId || undefined;
    row.vesselName = vesselName;
  }

  row.businessKey = businessKeyOf(clientOid, row.title, row.date, row.attendees);
  pushHistory(row, 'updated', actor, optionalString(body.notes, 'notes'));
  await row.save();
  emitMeetingLive(clientOid, row, { action: 'updated' });
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function publishMinutes(clientId, meetingId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  assertManage(row, actor);
  if (row.status === 'closed') throw httpError('Cannot publish minutes on a closed meeting', 400);
  const minutes = optionalString(body.minutes, 'minutes') || row.minutes;
  if (!String(minutes).trim()) throw httpError('minutes are required to publish', 400);
  row.minutes = minutes.trim();
  row.minutesPublished = true;
  pushHistory(row, 'minutes_published', actor, minutes.slice(0, 200));
  await row.save();
  emitMeetingLive(clientOid, row, { action: 'minutes_published', lifecycle: MEETING_SOCKET.minutes });
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function updateActionItem(clientId, meetingId, ref, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  const actionRef = String(ref || '').trim();
  if (!actionRef) throw httpError('action item ref is required', 400);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  if (row.status === 'closed') throw httpError('Cannot update action items on a closed meeting', 400);
  if (!canUpdateActionItem(row, actionRef, actor)) {
    throw httpError('Not authorized to update this action item', 403);
  }
  const items = row.actionItems || [];
  const idx = items.findIndex((a) => a.ref === actionRef);
  if (idx < 0) throw httpError('Action item not found', 404);
  const item = items[idx];
  const manage = canManageMeeting(row, actor);
  if (body.title != null && manage) item.title = String(body.title).trim();
  if (body.description != null && manage) item.description = String(body.description).trim();
  if (body.owner != null && manage) item.owner = String(body.owner).trim();
  if (body.dueDate !== undefined && manage) {
    item.dueDate = body.dueDate ? parseDateOnly(body.dueDate) : null;
  }
  if (body.priority != null && manage) {
    item.priority = enumOrDefault(body.priority, PRIORITIES, item.priority, 'priority');
  }
  if (body.status != null) {
    item.status = enumOrDefault(body.status, ACTION_STATUSES, item.status, 'status');
  }
  items[idx] = item;
  row.actionItems = items;
  pushHistory(row, 'action_item_updated', actor, `${actionRef}: ${item.status}`);
  await row.save();
  emitMeetingLive(clientOid, row, { action: 'action_item_updated', lifecycle: MEETING_SOCKET.actionItem });
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function completeMeeting(clientId, meetingId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  assertManage(row, actor);
  if (row.status !== 'scheduled') {
    throw httpError('Only scheduled meetings can be marked completed', 400);
  }
  row.status = 'completed';
  row.verified = true;
  pushHistory(row, 'completed', actor, optionalString(body.notes, 'notes'));
  await row.save();
  emitMeetingLive(clientOid, row, { action: 'completed', lifecycle: MEETING_SOCKET.completed });
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function closeMeeting(clientId, meetingId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(meetingId);
  const row = await loadMeetingAuthorized(clientOid, id, actor);
  assertManage(row, actor);
  if (row.status !== 'completed') {
    throw httpError('Meeting must be completed before close', 400);
  }
  if (!row.minutesPublished || !String(row.minutes || '').trim()) {
    throw httpError('Published minutes are required before close', 400);
  }
  row.status = 'closed';
  pushHistory(row, 'closed', actor, optionalString(body.notes, 'notes'));
  await row.save();
  emitMeetingLive(clientOid, row, { action: 'closed', lifecycle: MEETING_SOCKET.closed });
  return { ok: true, data: serializeMeeting(row, actor) };
}

async function createMeeting(clientId, body = {}, actor = {}, options = {}) {
  assertCreate(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  if (body.status != null || body.referenceCode != null || body.createdBy != null || body.verified != null) {
    throw httpError('Protected fields cannot be set on create', 400);
  }

  const idempotencyKey = String(options.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const byKey = await Meeting.findOne({ client: clientOid, idempotencyKey });
    if (byKey) return { ok: true, data: serializeMeeting(byKey, actor), duplicate: true };
  }

  const payload = validatePayload(body || {}, actor);
  const { vesselId, vesselName } = await resolveVessel(clientOid, body.vesselId, actor);
  const businessKey = businessKeyOf(clientOid, payload.title, payload.date, payload.attendees);

  const openMatch = await Meeting.findOne({
    client: clientOid,
    businessKey,
    status: 'scheduled',
  });
  if (openMatch) return { ok: true, data: serializeMeeting(openMatch, actor), duplicate: true };

  const inserted = await insertMeeting(clientOid, {
    client: clientOid,
    title: payload.title,
    reviewPeriod: payload.reviewPeriod,
    date: payload.date,
    time: payload.time,
    location: payload.location,
    chairedBy: payload.chairedBy,
    attendees: payload.attendees,
    invitedRoles: payload.invitedRoles,
    agenda: payload.agenda,
    minutes: payload.minutes,
    decisions: payload.decisions,
    additionalNotes: payload.additionalNotes,
    actionItems: payload.actionItems,
    meetingType: payload.meetingType,
    priority: payload.priority,
    duration: payload.duration,
    recurring: payload.recurring,
    preMeetingMaterials: payload.preMeetingMaterials,
    vessel: vesselId || undefined,
    vesselName,
    businessKey,
    idempotencyKey,
    status: 'scheduled',
    verified: false,
    createdBy: oid(actor.staffId) || oid(actor.userId) || undefined,
    createdByName: actor.staffName || '',
  });

  const row = inserted.row;
  if (!inserted.duplicate) {
    pushHistory(row, 'created', actor, 'Meeting scheduled');
    await row.save();
    emitMeetingLive(clientOid, row, { action: 'created', lifecycle: MEETING_SOCKET.created });
  }

  if (inserted.duplicate) {
    return { ok: true, data: serializeMeeting(row, actor), duplicate: true };
  }
  return { ok: true, data: serializeMeeting(row, actor) };
}

module.exports = {
  listMeetings,
  getMeeting,
  createMeeting,
  updateMeeting,
  publishMinutes,
  updateActionItem,
  completeMeeting,
  closeMeeting,
  serializeMeeting,
  MEETING_SOCKET,
};
