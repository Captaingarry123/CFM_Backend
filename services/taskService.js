/**
 * STEP 33 — Tasks & Delegation
 *
 * Shared Task collection. Create / assign / progress / complete all mutate
 * the same record. Connected portals never get a copy.
 *
 *   GET  /api/tasks                                      Task Board / My Delegated / Team Workload
 *   GET  /api/tasks?status=active                        My Tasks / Active Tasks
 *   GET  /api/tasks?status=completed&includeHistory=true Completed History
 *   POST /api/tasks                                      Create Task (or Update Progress if id present)
 *   PUT  /api/tasks                                      Update Progress / Complete
 *
 * Connected portals: MD, Fleet Director, Crew Manager, Crew Superintendent,
 * Senior Officer, Officer, Coordinator.
 *
 * Update Progress is restricted to the assignee, the creator, or oversight
 * roles. Other users receive HTTP 403.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const { emitTaskEvent } = require('./socketService');
const Task = require('../models/Task');
const Staff = require('../models/Staff');
const { ROLES, DESIGNATION_TO_ROLE, resolvePortalRole, getEscalationTarget } = require('../config/roles');

const WORKING_STATUSES = ['open', 'active', 'in_progress', 'overdue'];

/** Higher rank may assign to, and see work of, strictly lower ranks. */
const ROLE_RANK = {
  [ROLES.CREWING_COORDINATOR]: 10,
  [ROLES.CREWING_OFFICER]: 20,
  [ROLES.SENIOR_CREWING_OFFICER]: 30,
  [ROLES.CREWING_SUPERINTENDENT]: 40,
  [ROLES.CREWING_MANAGER]: 50,
  [ROLES.DPA]: 55,
  [ROLES.HR_DIRECTOR]: 55,
  [ROLES.FLEET_DIRECTOR]: 60,
  [ROLES.TECH_DIRECTOR]: 60,
  [ROLES.MD_DIRECTOR]: 70,
  [ROLES.ADMIN]: 100,
};

function roleRank(role) {
  if (!role || !Object.prototype.hasOwnProperty.call(ROLE_RANK, role)) return -1;
  return ROLE_RANK[role];
}

function outranks(actorRole, subjectRole) {
  const actor = roleRank(actorRole);
  const subject = roleRank(subjectRole);
  return actor >= 0 && subject >= 0 && actor > subject;
}

function canDelegateTo(assignerRole, assigneeRole) {
  if (assignerRole === ROLES.ADMIN) return roleRank(assigneeRole) >= 0;
  return outranks(assignerRole, assigneeRole);
}

function taskEventRooms(clientOid, row) {
  const cid = String(clientOid);
  const rooms = [];
  if (row.assignedToUserId) rooms.push(`user:${cid}:${String(row.assignedToUserId)}`);
  if (row.createdBy) rooms.push(`user:${cid}:${String(row.createdBy)}`);
  const floor = roleRank(row.createdByRole);
  if (floor >= 0) {
    Object.entries(ROLE_RANK).forEach(([role, rank]) => {
      if (rank > floor) rooms.push(`role:${cid}:${role}`);
    });
  }
  const vessel = row.vessel && typeof row.vessel === 'object' ? row.vessel._id : row.vessel;
  if (vessel) rooms.push(`vessel:${String(vessel)}`);
  return rooms;
}

function publishTask(action, clientOid, row, options = {}) {
  if (!row) return;
  const record = serializeTask(row);
  const payload = {
    action,
    clientId: String(clientOid),
    id: String(row._id),
    taskId: record.taskId,
    record,
    rooms: taskEventRooms(clientOid, row),
  };
  const specific = {
    created: 'task:created',
    assigned: 'task:assigned',
    progress: 'task:progress:updated',
    completed: 'task:completed',
    overdue: 'task:overdue',
    escalated: 'task:escalated',
    updated: 'task:updated',
  }[action] || 'task:updated';
  emitTaskEvent(specific, payload);
  if (specific !== 'task:updated' && options.mirror !== false) {
    emitTaskEvent('task:updated', { ...payload, action: 'updated' });
  }
}

const TASK_ACCESS_ROLES = Object.values(ROLES);

const TASK_PRIMARY_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const TASK_WRITE_ROLES = TASK_ACCESS_ROLES;

const TASK_OVERSIGHT_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
];

const ROLE_LABELS = {
  [ROLES.MD_DIRECTOR]: 'MD Director',
  [ROLES.HR_DIRECTOR]: 'HR Director',
  [ROLES.FLEET_DIRECTOR]: 'Fleet Director',
  [ROLES.TECH_DIRECTOR]: 'Tech Director',
  [ROLES.CREWING_MANAGER]: 'Crew Manager',
  [ROLES.CREWING_SUPERINTENDENT]: 'Crewing Superintendent',
  [ROLES.SENIOR_CREWING_OFFICER]: 'Senior Officer',
  [ROLES.CREWING_OFFICER]: 'Crewing Officer',
  [ROLES.CREWING_COORDINATOR]: 'Coordinator',
  [ROLES.DPA]: 'DPA',
  [ROLES.MASTER]: 'Master',
};

const ASSIGN_ALIASES = {
  'senior officer': ROLES.SENIOR_CREWING_OFFICER,
  'senior crewing officer': ROLES.SENIOR_CREWING_OFFICER,
  'sr crewing officer': ROLES.SENIOR_CREWING_OFFICER,
  'sr officer': ROLES.SENIOR_CREWING_OFFICER,
  'crewing officer': ROLES.CREWING_OFFICER,
  'crew officer': ROLES.CREWING_OFFICER,
  'officer': ROLES.CREWING_OFFICER,
  'crew manager': ROLES.CREWING_MANAGER,
  'crewing manager': ROLES.CREWING_MANAGER,
  'manager': ROLES.CREWING_MANAGER,
  'coordinator': ROLES.CREWING_COORDINATOR,
  'crewing coordinator': ROLES.CREWING_COORDINATOR,
  'crewing assistant': ROLES.CREWING_COORDINATOR,
  'superintendent': ROLES.CREWING_SUPERINTENDENT,
  'crewing superintendent': ROLES.CREWING_SUPERINTENDENT,
  'crew supt': ROLES.CREWING_SUPERINTENDENT,
  'md': ROLES.MD_DIRECTOR,
  'md director': ROLES.MD_DIRECTOR,
  'fleet director': ROLES.FLEET_DIRECTOR,
  'dpa': ROLES.DPA,
  'hr director': ROLES.HR_DIRECTOR,
};

const PRIORITY_SET = new Set(['low', 'normal', 'high', 'urgent', 'critical']);

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessTasks(role) {
  return roleAllowed(role, TASK_ACCESS_ROLES);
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

function assertAccess(role, userType, write = false) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (!role) return;
    if (canAccessTasks(role)) return;
    throw httpError(
      write ? 'Not authorized to write Tasks' : 'Not authorized to access Tasks',
      403
    );
  }
  throw httpError('Not authorized to access Tasks', 403);
}

function truthy(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function normalizeKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function roleLabel(role) {
  if (!role) return '';
  return ROLE_LABELS[role] || String(role).replace(/_/g, ' ');
}

function resolveAssignRole(raw) {
  if (raw == null || raw === '') return null;
  const asString = String(raw).trim();
  if (!asString) return null;

  const underscored = asString.toLowerCase().replace(/[\s-]+/g, '_');
  if (Object.values(ROLES).includes(underscored)) return underscored;
  if (Object.values(ROLES).includes(asString)) return asString;

  const compact = normalizeKey(asString);
  if (ASSIGN_ALIASES[compact]) return ASSIGN_ALIASES[compact];

  const fromDesignation = resolvePortalRole({ designation: asString, staffDesignation: asString }, 'client');
  if (fromDesignation) return fromDesignation;

  for (const row of DESIGNATION_TO_ROLE) {
    if (row.match.test(compact)) return row.role;
  }
  return underscored || null;
}

function parsePriority(raw) {
  if (raw == null || raw === '') return 'normal';
  const key = String(raw).trim().toLowerCase();
  if (PRIORITY_SET.has(key)) return key;
  return 'normal';
}

function parseProgress(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(100, Math.round(raw)));
  }
  const text = String(raw).trim();
  if (!text) return null;
  const match = text.match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  return Math.max(0, Math.min(100, Math.round(Number(match[0]))));
}

function parseStatus(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'completed' || key === 'complete' || key === 'done') return 'completed';
  if (
    key === 'active'
    || key === 'in_progress'
    || key === 'not_started'
    || key === 'overdue'
    || key === 'blocked'
    || key === 'pending'
  ) {
    return 'active';
  }
  return null;
}

function parseDueDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function parseView(query = {}) {
  const raw = String(query.view || query.section || query.tab || query.kind || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  if (!raw) return null;
  if (/workload|teamworkload/.test(raw)) return 'workload';
  if (/delegat/.test(raw)) return 'delegated';
  if (/mytask|mine|assignedtome/.test(raw)) return 'mine';
  if (/history|completed/.test(raw)) return 'history';
  if (/board|taskboard/.test(raw)) return 'board';
  return raw;
}

function isAssignedToActor(task, actor = {}) {
  if (!task) return false;
  const actorIds = [actor.staffId, actor.userId].map((id) => (id ? String(id) : '')).filter(Boolean);
  if (task.assignedToUserId) {
    return actorIds.includes(String(task.assignedToUserId));
  }
  if (actor.role && task.assignedToRole && task.assignedToRole === actor.role) return true;
  return false;
}

function canModifyTask(task, actor = {}) {
  if (!task) return false;
  if (actor.userType === 'admin') return true;
  if (isCreatedByActor(task, actor)) return true;
  if (isAssignedToActor(task, actor)) return true;
  if (roleAllowed(actor.role, TASK_OVERSIGHT_ROLES)) return true;
  return false;
}

function isCreatedByActor(task, actor = {}) {
  if (!task) return false;
  const actorIds = [actor.staffId, actor.userId].map((id) => (id ? String(id) : '')).filter(Boolean);
  if (task.createdBy && actorIds.includes(String(task.createdBy))) return true;
  if (!task.createdBy && actor.role && task.createdByRole && task.createdByRole === actor.role) return true;
  return false;
}

function taskVesselId(task) {
  if (!task || !task.vessel) return '';
  if (typeof task.vessel === 'object') return String(task.vessel._id || '');
  return String(task.vessel);
}

function passesVesselScope(task, actor = {}) {
  if (actor.userType !== 'vessel') return true;
  if (!actor.vesselId) return false;
  return taskVesselId(task) === String(actor.vesselId);
}

function canSeeTask(task, actor = {}) {
  if (!task) return false;
  if (actor.userType === 'admin') return true;
  if (!passesVesselScope(task, actor)) return false;
  if (actor.userType === 'vessel') return true;
  if (isAssignedToActor(task, actor)) return true;
  if (isCreatedByActor(task, actor)) return true;
  if (outranks(actor.role, task.createdByRole)) return true;
  return false;
}

function serializeTask(doc) {
  if (!doc) return null;
  const t = doc.toObject ? doc.toObject() : doc;
  const vessel = t.vessel && typeof t.vessel === 'object'
    ? { _id: t.vessel._id, name: t.vessel.name || '' }
    : t.vessel || null;
  const due = t.dueDate ? new Date(t.dueDate) : null;
  const overdue = Boolean(
    t.status !== 'completed' && due && due.getTime() < Date.now()
  );
  return {
    _id: t._id,
    id: String(t._id),
    taskCode: t.taskCode || '',
    title: t.title || '',
    description: t.description || '',
    priority: t.priority || 'normal',
    category: t.category || '',
    assignedTo: roleLabel(t.assignedToRole) || t.assignedToName || t.assignedToRole || '',
    assignedToRole: t.assignedToRole || '',
    assignedToName: t.assignedToName || '',
    assignedToUserId: t.assignedToUserId || null,
    role: t.role || roleLabel(t.assignedToRole),
    dueDate: t.dueDate || null,
    vessel,
    relatedCrewMember: t.relatedCrewMember || '',
    estimatedEffort: t.estimatedEffort || '',
    expectedDeliverable: t.expectedDeliverable || '',
    dependencies: t.dependencies || '',
    notifyAssignee: t.notifyAssignee || '',
    ccTo: t.ccTo || '',
    recurring: t.recurring || '',
    entityType: t.entityType || '',
    entityId: t.entityId || '',
    progress: Number.isFinite(t.progress) ? t.progress : 0,
    taskId: t.taskCode || String(t._id),
    status: t.status || 'open',
    progressStatus: t.progressStatus || '',
    progressNotes: t.progressNotes || '',
    completionNotes: t.completionNotes || '',
    createdBy: t.createdBy || null,
    createdByName: t.createdByName || '',
    createdByRole: t.createdByRole || '',
    updatedBy: t.updatedBy || null,
    updatedByName: t.updatedByName || '',
    completedAt: t.completedAt || null,
    startedAt: t.startedAt || null,
    assignedBy: t.assignedBy || t.createdBy || null,
    assignedByName: t.assignedByName || t.createdByName || '',
    assignedByRole: t.assignedByRole || t.createdByRole || '',
    verified: Boolean(t.verified),
    verifiedBy: t.verifiedBy || null,
    verifiedAt: t.verifiedAt || null,
    escalatedAt: t.escalatedAt || null,
    escalatedToRole: t.escalatedToRole || '',
    overdue: overdue || t.status === 'overdue',
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function buildWorkload(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = row.assignedToRole || row.assignedToName || 'unassigned';
    if (!map.has(key)) {
      map.set(key, {
        member: row.assignedToName || roleLabel(row.assignedToRole) || key,
        role: row.assignedToRole || '',
        assignedTasks: 0,
        currentTasks: 0,
        overdue: 0,
        completed: 0,
        progressSum: 0,
      });
    }
    const bucket = map.get(key);
    bucket.assignedTasks += 1;
    if (row.status === 'completed') bucket.completed += 1;
    else bucket.currentTasks += 1;
    if (row.overdue) bucket.overdue += 1;
    bucket.progressSum += Number(row.progress) || 0;
  }
  return [...map.values()].map((b) => ({
    member: b.member,
    role: b.role,
    assignedTasks: b.assignedTasks,
    currentTasks: b.currentTasks,
    overdue: b.overdue,
    completed: b.completed,
    workload: b.assignedTasks
      ? Math.round(b.progressSum / b.assignedTasks)
      : 0,
  }));
}

async function nextTaskCode(clientOid) {
  const count = await Task.countDocuments({ client: clientOid });
  return `TSK-${String(count + 1).padStart(3, '0')}`;
}

function pickCreateFields(body = {}) {
  const title = String(body.title || body.taskTitle || body.task || '').trim();
  const description = String(
    body.description || body.taskDescription || body.message || ''
  ).trim();
  return { title, description };
}

async function resolveAssignee(clientId, body = {}) {
  const rawUser = body.assignedToUserId || body.assignToUserId || body.assigneeId || body.staffId;
  const rawRole = body.assignTo || body.assignedTo || body.assignToRole || body.assignee || body.role;
  let assignedToUserId = oid(rawUser);
  let assignedToName = String(body.assignedToName || body.assignToName || '').trim();
  const rawRoleIsId = rawRole && mongoose.Types.ObjectId.isValid(String(rawRole));
  let assignedToRole = rawRoleIsId ? null : resolveAssignRole(rawRole);

  if (!assignedToUserId && rawRoleIsId) {
    assignedToUserId = oid(rawRole);
  }

  if (assignedToUserId) {
    const staff = await Staff.findById(assignedToUserId).select('fullName designation client');
    if (!staff) throw httpError('Assignee not found', 404);
    if (String(staff.client) !== String(clientId)) {
      throw httpError('Assignee does not belong to this client', 403);
    }
    assignedToName = assignedToName || staff.fullName || '';
    assignedToRole = assignedToRole || resolvePortalRole(staff, 'client');
  }

  return {
    assignedToRole: assignedToRole || null,
    assignedToName,
    assignedToUserId,
    role: String(body.role || '').trim() || roleLabel(assignedToRole),
  };
}

function submissionFingerprint(clientOid, actor, fields) {
  const raw = [
    String(clientOid),
    String(actor.staffId || actor.userId || ''),
    fields.title,
    fields.description,
    String(fields.assignedToUserId || ''),
    fields.assignedToRole || '',
    fields.dueDate ? fields.dueDate.toISOString() : '',
    fields.priority,
    fields.entityType || '',
    fields.entityId || '',
  ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function findDuplicateTask(clientOid, { idempotencyKey, fingerprint }) {
  if (idempotencyKey) {
    const byKey = await Task.findOne({ client: clientOid, idempotencyKey });
    if (byKey) return byKey;
  }
  if (fingerprint) {
    const byFingerprint = await Task.findOne({ client: clientOid, submissionFingerprint: fingerprint });
    if (byFingerprint) return byFingerprint;
  }
  return null;
}

async function createTask(clientId, body = {}, actor = {}) {
  assertAccess(actor.role, actor.userType, true);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const { title, description } = pickCreateFields(body);
  if (!title) throw httpError('Task title is required', 400);

  const assignee = await resolveAssignee(clientOid, body);
  if (!assignee.assignedToRole && !assignee.assignedToUserId) {
    throw httpError('Assign To is required', 400);
  }
  if (!assignee.assignedToRole || !canDelegateTo(actor.role, assignee.assignedToRole)) {
    throw httpError('Not authorized to assign tasks to this user', 403);
  }

  const dueDate = parseDueDate(body.dueDate || body.due);
  const priority = parsePriority(body.priority);
  const entityType = String(body.entityType || '').trim();
  const entityId = String(body.entityId || '').trim();
  const rawKey = String(body.idempotencyKey || '').trim();
  const idempotencyKey = rawKey ? `${String(clientOid)}:${rawKey}` : undefined;
  const fingerprint = submissionFingerprint(clientOid, actor, {
    title,
    description,
    assignedToUserId: assignee.assignedToUserId,
    assignedToRole: assignee.assignedToRole,
    dueDate,
    priority,
    entityType,
    entityId,
  });

  const duplicate = await findDuplicateTask(clientOid, { idempotencyKey, fingerprint });
  if (duplicate) {
    return { ok: true, data: serializeTask(duplicate), created: false };
  }

  const creatorId = oid(actor.staffId) || oid(actor.userId);
  let task;
  try {
    task = await Task.create({
      client: clientOid,
      taskCode: await nextTaskCode(clientOid),
      title,
      description,
      priority,
      category: String(body.category || body.taskCategory || '').trim(),
      assignedToRole: assignee.assignedToRole,
      assignedToName: assignee.assignedToName,
      assignedToUserId: assignee.assignedToUserId,
      role: assignee.role,
      dueDate,
      vessel: oid(body.vesselId || body.vessel || body.relatedVessel),
      relatedCrewMember: String(body.relatedCrewMember || body.crewMember || '').trim(),
      estimatedEffort: String(body.estimatedEffort || '').trim(),
      expectedDeliverable: String(body.expectedDeliverable || '').trim(),
      dependencies: String(body.dependencies || body.blockers || '').trim(),
      notifyAssignee: String(body.notifyAssignee || '').trim(),
      ccTo: String(body.ccTo || body.cc || '').trim(),
      recurring: String(body.recurring || '').trim(),
      entityType,
      entityId,
      progress: 0,
      status: 'open',
      createdBy: creatorId,
      createdByName: actor.staffName || '',
      createdByRole: actor.role || '',
      assignedBy: creatorId,
      assignedByName: actor.staffName || '',
      assignedByRole: actor.role || '',
      completedAt: null,
      verified: false,
      verifiedBy: null,
      verifiedAt: null,
      idempotencyKey,
      submissionFingerprint: fingerprint,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await findDuplicateTask(clientOid, { idempotencyKey, fingerprint });
      if (existing) return { ok: true, data: serializeTask(existing), created: false };
    }
    throw err;
  }

  const overdueAction = await reconcileOverdue(task);
  publishTask('created', clientOid, task);
  publishTask('assigned', clientOid, task, { mirror: false });
  if (overdueAction === 'escalated') {
    publishTask('overdue', clientOid, task, { mirror: false });
    publishTask('escalated', clientOid, task, { mirror: false });
  } else if (overdueAction === 'overdue') {
    publishTask('overdue', clientOid, task, { mirror: false });
  }
  return { ok: true, data: serializeTask(task), created: true };
}

function extractTaskId(body = {}, params = {}) {
  return body.id || body.taskId || body._id || params.id || params.taskId || null;
}

function isUpdatePayload(body = {}) {
  const id = extractTaskId(body);
  if (id) return true;
  if (body.progress != null || body.status != null || body.complete === true) return false;
  return false;
}

async function loadTask(clientOid, taskId) {
  if (taskId == null || taskId === '') {
    throw httpError('Task id is required', 400);
  }
  if (!mongoose.Types.ObjectId.isValid(String(taskId))) {
    throw httpError('Invalid task id', 400);
  }
  const id = oid(taskId);
  const row = await Task.findById(id).populate('vessel', 'name imoNumber');
  if (!row) throw httpError('Task not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

async function reconcileOverdue(row) {
  if (!row || row.status === 'completed') return null;
  const due = row.dueDate ? new Date(row.dueDate) : null;
  if (!due || Number.isNaN(due.getTime()) || due.getTime() >= Date.now()) return null;
  if (row.status === 'overdue' && row.escalatedAt) return null;
  row.status = 'overdue';
  const firstEscalation = !row.escalatedAt;
  if (firstEscalation) {
    row.escalatedAt = new Date();
    row.escalatedToRole = getEscalationTarget(row.createdByRole) || '';
  }
  await row.save();
  return firstEscalation ? 'escalated' : 'overdue';
}

function canVerifyTask(task, actor = {}) {
  if (!task) return false;
  if (actor.userType === 'admin') return true;
  if (isCreatedByActor(task, actor)) return true;
  return outranks(actor.role, task.createdByRole);
}

async function updateTask(clientId, body = {}, actor = {}, params = {}) {
  assertAccess(actor.role, actor.userType, true);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const taskId = extractTaskId(body, params);
  const row = await loadTask(clientOid, taskId);

  if (!canSeeTask(row, actor)) {
    throw httpError('Not authorized to access this task', 403);
  }
  if (!canModifyTask(row, actor)) {
    throw httpError('Not authorized to modify this task', 403);
  }

  const verifyRequested = body.verify === true;
  if (verifyRequested) {
    if (!canVerifyTask(row, actor)) {
      throw httpError('Not authorized to verify this task', 403);
    }
    if (row.status !== 'completed') {
      throw httpError('Task must be completed before verification', 400);
    }
    row.verified = true;
    row.verifiedBy = oid(actor.staffId) || oid(actor.userId);
    row.verifiedAt = new Date();
    row.updatedBy = oid(actor.staffId) || oid(actor.userId);
    row.updatedByName = actor.staffName || '';
    await row.save();
    publishTask('updated', clientOid, row);
    return { ok: true, data: serializeTask(row), created: false };
  }

  const progress = parseProgress(body.progress);
  const notes = String(body.progressNotes || body.notes || '').trim();
  const completionNotes = String(body.completionNotes || '').trim();
  const progressStatus = String(body.progressStatus || '').trim();
  const startRequested = body.start === true || body.action === 'start';
  const completeRequested = body.complete === true || (progress != null && progress >= 100);

  if (
    progress == null
    && !notes
    && !completionNotes
    && !progressStatus
    && !startRequested
    && !completeRequested
  ) {
    throw httpError('Progress or status is required to update a task', 400);
  }

  if (progress != null) row.progress = progress;
  if (progressStatus) row.progressStatus = progressStatus;
  if (notes) row.progressNotes = notes;
  if (completionNotes) row.completionNotes = completionNotes;

  if (completeRequested) {
    row.status = 'completed';
    row.progress = 100;
    row.completedAt = new Date();
    row.submissionFingerprint = null;
  } else if (row.status !== 'completed') {
    const due = row.dueDate ? new Date(row.dueDate) : null;
    const pastDue = Boolean(due && !Number.isNaN(due.getTime()) && due.getTime() < Date.now());
    if (pastDue) {
      if (!row.escalatedAt) {
        row.escalatedAt = new Date();
        row.escalatedToRole = getEscalationTarget(row.createdByRole) || '';
      }
      row.status = 'overdue';
    } else if ((progress != null && progress > 0) || startRequested) {
      row.status = 'in_progress';
      row.startedAt = row.startedAt || new Date();
    }
  }

  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  await row.save();

  if (row.status === 'completed') publishTask('completed', clientOid, row);
  else if ((progress != null && progress > 0 && progress < 100) || startRequested) {
    publishTask('progress', clientOid, row);
  } else publishTask('updated', clientOid, row);

  return { ok: true, data: serializeTask(row), created: false };
}

async function upsertTask(clientId, body = {}, actor = {}, params = {}) {
  if (extractTaskId(body, params)) {
    return updateTask(clientId, body, actor, params);
  }
  return createTask(clientId, body, actor);
}

async function listTasks(clientId, query = {}, actor = {}) {
  assertAccess(actor.role, actor.userType, false);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;
  const view = parseView(query);
  const includeHistory = truthy(query.includeHistory) || view === 'history';

  const filter = { client: clientOid };
  const statusRaw = String(query.status || '').trim().toLowerCase();

  if (includeHistory || statusRaw === 'completed') {
    filter.status = 'completed';
  } else if (statusRaw === 'open') {
    filter.status = 'open';
  } else if (statusRaw === 'in_progress' || statusRaw === 'in progress') {
    filter.status = 'in_progress';
  } else if (statusRaw === 'overdue') {
    filter.status = 'overdue';
  } else if (statusRaw === 'active' || statusRaw === 'pending') {
    filter.status = { $in: WORKING_STATUSES };
  } else if (statusRaw && statusRaw !== 'all') {
    const parsed = parseStatus(statusRaw);
    if (parsed) filter.status = parsed === 'active' ? { $in: WORKING_STATUSES } : parsed;
  }

  if (query.priority) filter.priority = parsePriority(query.priority);
  if (query.assignedToRole) filter.assignedToRole = resolveAssignRole(query.assignedToRole);
  const assignedUser = oid(query.assignedToUserId || query.assignedTo);
  if (assignedUser) filter.assignedToUserId = assignedUser;
  if (query.entityType) filter.entityType = String(query.entityType).trim();
  if (query.entityId) filter.entityId = String(query.entityId).trim();
  if (actor.userType === 'vessel' && actor.vesselId) {
    filter.vessel = oid(actor.vesselId);
  } else if (query.vesselId && actor.userType !== 'vessel') {
    const vesselFilter = oid(query.vesselId);
    if (vesselFilter) filter.vessel = vesselFilter;
  }

  let rows = await Task.find(filter)
    .populate('vessel', 'name imoNumber')
    .sort({ updatedAt: -1, createdAt: -1 });

  for (const row of rows) {
    const overdueAction = await reconcileOverdue(row);
    if (overdueAction === 'escalated') {
      publishTask('overdue', clientOid, row);
      publishTask('escalated', clientOid, row);
    } else if (overdueAction === 'overdue') {
      publishTask('overdue', clientOid, row);
    }
  }

  rows = rows.filter((row) => canSeeTask(row, actor));

  if (view === 'mine' || truthy(query.mine)) {
    rows = rows.filter((row) => isAssignedToActor(row, actor));
  } else if (view === 'delegated') {
    rows = rows.filter((row) => {
      if (!isCreatedByActor(row, actor)) return false;
      if (row.assignedToUserId && actor.staffId && String(row.assignedToUserId) === String(actor.staffId)) {
        return false;
      }
      return true;
    });
  }

  const needle = String(query.q || query.search || query.taskId || query.title || '').trim().toLowerCase();
  if (needle) {
    rows = rows.filter((row) => {
      const hay = [
        row.taskCode,
        row._id,
        row.title,
        row.description,
        row.assignedToName,
        row.assignedToRole,
        row.createdByName,
        row.createdByRole,
        row.entityType,
        row.entityId,
      ].map((value) => String(value || '').toLowerCase()).join(' ');
      return hay.includes(needle);
    });
  }
  if (query.assignee) {
    const assigneeNeedle = String(query.assignee).trim().toLowerCase();
    rows = rows.filter((row) => (
      String(row.assignedToName || '').toLowerCase().includes(assigneeNeedle)
      || String(row.assignedToRole || '').toLowerCase().includes(assigneeNeedle)
      || String(row.assignedToUserId || '') === String(query.assignee)
    ));
  }
  if (query.assigner) {
    const assignerNeedle = String(query.assigner).trim().toLowerCase();
    rows = rows.filter((row) => (
      String(row.createdByName || '').toLowerCase().includes(assignerNeedle)
      || String(row.createdByRole || '').toLowerCase().includes(assignerNeedle)
      || String(row.createdBy || '') === String(query.assigner)
    ));
  }
  if (query.dueDate) {
    const day = parseDueDate(query.dueDate);
    if (day) {
      const start = new Date(day);
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      rows = rows.filter((row) => row.dueDate && row.dueDate >= start && row.dueDate < end);
    }
  }

  const serialized = rows.map(serializeTask);
  const total = serialized.length;
  const pageRows = serialized.slice(skip, skip + limit);
  const result = {
    ok: true,
    data: pageRows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };

  if (view === 'workload') {
    result.workload = buildWorkload(serialized);
  }

  return result;
}

async function getTaskById(clientId, taskId, actor = {}) {
  assertAccess(actor.role, actor.userType, false);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const row = await loadTask(clientOid, taskId);
  if (!canSeeTask(row, actor)) {
    throw httpError('Not authorized to access this task', 403);
  }
  const overdueAction = await reconcileOverdue(row);
  if (overdueAction === 'escalated') {
    publishTask('overdue', clientOid, row);
    publishTask('escalated', clientOid, row);
  } else if (overdueAction === 'overdue') {
    publishTask('overdue', clientOid, row);
  }
  return { ok: true, data: serializeTask(row) };
}

async function listAssignableStaff(clientId, actor = {}) {
  assertAccess(actor.role, actor.userType, false);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const staff = await Staff.find({ client: clientOid, isActive: { $ne: false } })
    .select('fullName designation')
    .sort({ fullName: 1 })
    .lean();
  const people = [];
  const roles = new Set();
  for (const member of staff) {
    const role = resolvePortalRole(member, 'client');
    if (!canDelegateTo(actor.role, role)) continue;
    roles.add(role);
    people.push({
      id: String(member._id),
      name: member.fullName || '',
      role,
      label: roleLabel(role),
    });
  }
  return {
    ok: true,
    data: {
      people,
      roles: [...roles].map((role) => ({ role, label: roleLabel(role) })),
    },
  };
}

module.exports = {
  TASK_ACCESS_ROLES,
  TASK_PRIMARY_ROLES,
  TASK_WRITE_ROLES,
  TASK_OVERSIGHT_ROLES,
  ROLE_LABELS,
  roleAllowed,
  canAccessTasks,
  canModifyTask,
  canSeeTask,
  canDelegateTo,
  isAssignedToActor,
  isCreatedByActor,
  resolveAssignRole,
  parseProgress,
  serializeTask,
  createTask,
  updateTask,
  upsertTask,
  listTasks,
  getTaskById,
  listAssignableStaff,
  isUpdatePayload,
  WORKING_STATUSES,
};
