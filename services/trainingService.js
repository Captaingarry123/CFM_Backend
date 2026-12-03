/**
 * STEP 22 — Training & Competency (Phase 1)
 *
 * Shared Training collection. Register Training / Enrollment / Records /
 * Schedule New Training all mutate the same records. Connected portals
 * never get a copy.
 *
 *   GET  /api/training
 *   GET  /api/training?status=pending
 *   GET  /api/training?includeHistory=true
 *   POST /api/training
 *
 * Write: Officer, Master, HOD
 * Read:  DPA, HR Director, Crew Manager, Crew Superintendent,
 *        Senior Officer, Officer, Coordinator, Master, HOD
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const Training = require('../models/Training');
const { ROLES } = require('../config/roles');
const { emitSocketEvent } = require('./socketService');

function emitTrainingUpdated(action, clientOid, row) {
  if (!row) return;
  emitSocketEvent('training:updated', {
    action,
    clientId: String(clientOid),
    id: String(row._id),
    record: serializeTraining(row),
  });
}

const TRAINING_WRITE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.HOD,
];

const TRAINING_READ_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.HOD,
  ROLES.DPA,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const COLLECTIONS = ['Training'];

const HISTORY_STATUSES = ['completed', 'cancelled', 'failed'];
const PENDING_STATUSES = ['pending'];
const SCHEDULED_STATUSES = ['scheduled', 'enrolled'];

const DEFAULT_FRAMEWORK = [
  { competencyArea: 'BST', required: true, regulation: 'STCW A-VI/1' },
  { competencyArea: 'AFF', required: true, regulation: 'STCW A-VI/3' },
  { competencyArea: 'MFA', required: true, regulation: 'STCW A-VI/4-1' },
  { competencyArea: 'PST / PSCRB', required: true, regulation: 'STCW A-VI/2' },
  { competencyArea: 'SSO', required: false, regulation: 'STCW A-VI/5' },
  { competencyArea: 'ECDIS', required: true, regulation: 'STCW A-II/1' },
  { competencyArea: 'BRM / BTM', required: false, regulation: 'STCW A-II/2' },
  { competencyArea: 'Tanker Familiarization', required: false, regulation: 'STCW A-V/1' },
];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessTraining(role) {
  return roleAllowed(role, TRAINING_READ_ROLES);
}

function canWriteTraining(role) {
  return roleAllowed(role, TRAINING_WRITE_ROLES);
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
    if (canAccessTraining(role)) return;
    throw httpError('Not authorized to view Training & Competency', 403);
  }
  throw httpError('Not authorized to view Training & Competency', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWriteTraining(role)) return;
    throw httpError('Not authorized to write Training & Competency', 403);
  }
  throw httpError('Not authorized to write Training & Competency', 403);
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

function parseStatus(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'pending' || key === 'pending_approval' || key === 'awaiting') return 'pending';
  if (key === 'scheduled' || key === 'confirmed') return 'scheduled';
  if (key === 'enrolled' || key === 'in_progress' || key === 'active') return 'enrolled';
  if (key === 'completed' || key === 'pass' || key === 'passed' || key === 'done') return 'completed';
  if (key === 'overdue' || key === 'due') return 'overdue';
  if (key === 'cancelled' || key === 'canceled' || key === 'rejected') return 'cancelled';
  if (key === 'failed' || key === 'fail') return 'failed';
  return null;
}

const TRAINING_KINDS_SET = new Set([
  'record',
  'schedule',
  'enrollment',
  'familiarization',
  'assessment',
  'evaluation',
]);

function parseKind(body = {}) {
  const raw = String(
    body.kind || body.action || body.type || body.recordType || body.section || ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (/familiar/.test(raw)) return 'familiarization';
  if (/assess/.test(raw) || /competency/.test(raw)) return 'assessment';
  if (/evaluat|oil_major|sire/.test(raw)) return 'evaluation';
  if (/enroll/.test(raw)) return 'enrollment';
  if (/schedul/.test(raw)) return 'schedule';
  if (/record|register|certificat/.test(raw)) return 'record';
  if (TRAINING_KINDS_SET.has(raw)) return raw;
  return 'record';
}

function parseDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function parseCost(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const match = String(raw).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  return Number(match[0]);
}

function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function extractId(body = {}, params = {}) {
  return body.id || body._id || body.trainingId || params.id || null;
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

async function nextTrainingCode(clientOid, prefix = 'TRN') {
  const year = new Date().getFullYear();
  const count = await Training.countDocuments({
    client: clientOid,
    trainingCode: new RegExp(`^${prefix}-${year}-`),
  });
  return `${prefix}-${year}-${String(count + 1).padStart(4, '0')}`;
}

async function nextScheduleId(clientOid) {
  const year = new Date().getFullYear();
  const count = await Training.countDocuments({
    client: clientOid,
    scheduleId: new RegExp(`^SCH-${year}-`),
  });
  return `SCH-${year}-${String(count + 1).padStart(4, '0')}`;
}

function serializeTraining(row) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  return {
    id: String(doc._id),
    _id: String(doc._id),
    trainingCode: doc.trainingCode || '',
    scheduleId: doc.scheduleId || '',
    kind: doc.kind || 'record',
    crewMember: doc.crewMember || '',
    crewRank: doc.crewRank || '',
    crew: doc.crew ? String(doc.crew) : null,
    vessel: doc.vessel ? String(doc.vessel) : null,
    vesselName: doc.vesselName || '',
    course: doc.course || '',
    trainingCategory: doc.trainingCategory || '',
    provider: doc.provider || doc.institute || '',
    institute: doc.institute || doc.provider || '',
    location: doc.location || '',
    startDate: isoDate(doc.startDate),
    completionDate: isoDate(doc.completionDate),
    expiryDate: isoDate(doc.expiryDate),
    duration: doc.duration || '',
    cost: doc.cost,
    crewCount: doc.crewCount || 1,
    certificateNumber: doc.certificateNumber || '',
    result: doc.result || doc.grade || '',
    grade: doc.grade || doc.result || '',
    assessmentType: doc.assessmentType || '',
    competencyArea: doc.competencyArea || '',
    familiarizationType: doc.familiarizationType || '',
    oilMajor: doc.oilMajor || '',
    assessedBy: doc.assessedBy || '',
    joinDate: isoDate(doc.joinDate),
    approvalRequired: doc.approvalRequired || '',
    notes: doc.notes || '',
    sourceChannel: doc.sourceChannel || '',
    status: doc.status || 'pending',
    createdByName: doc.createdByName || '',
    createdByRole: doc.createdByRole || '',
    updatedByName: doc.updatedByName || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function applyFields(row, body = {}, kind) {
  const crewMember = pickText(body.crewMember, body.crewName, body.seafarer, body.name);
  if (crewMember) row.crewMember = crewMember;
  if (!row.crewMember) {
    throw httpError('Crew Member is required', 400);
  }

  row.crewRank = pickText(body.crewRank, body.rank, row.crewRank);
  row.crew = oid(body.crew || body.crewId) || row.crew || null;
  row.vessel = oid(body.vessel || body.vesselId) || row.vessel || null;
  row.vesselName = pickText(body.vesselName, body.vessel, row.vesselName);
  row.course = pickText(
    body.course,
    body.courseName,
    body.training,
    body.trainingName,
    row.course
  );
  row.trainingCategory = pickText(body.trainingCategory, body.category, row.trainingCategory);
  row.provider = pickText(body.provider, body.institute, body.trainingInstitute, row.provider);
  row.institute = pickText(body.institute, body.trainingInstitute, body.provider, row.institute);
  row.location = pickText(body.location, body.preferredInstitute, row.location);
  row.startDate = parseDate(
    body.startDate || body.preferredDate || body.date || body.trainingDate
  ) || row.startDate || null;
  row.completionDate = parseDate(body.completionDate || body.completedDate) || row.completionDate || null;
  row.expiryDate = parseDate(body.expiryDate || body.expires) || row.expiryDate || null;
  row.duration = pickText(body.duration, row.duration);
  if (body.cost != null || body.budgetEstimate != null || body.estimatedCost != null) {
    row.cost = parseCost(body.cost || body.budgetEstimate || body.estimatedCost);
  }
  if (body.crewCount != null) {
    const n = parseInt(body.crewCount, 10);
    if (Number.isFinite(n) && n > 0) row.crewCount = n;
  }
  row.certificateNumber = pickText(
    body.certificateNumber,
    body.certificateNo,
    body.certNo,
    row.certificateNumber
  );
  row.result = pickText(body.result, body.grade, row.result);
  row.grade = pickText(body.grade, body.result, row.grade);
  row.assessmentType = pickText(body.assessmentType, row.assessmentType);
  row.competencyArea = pickText(body.competencyArea, body.competency, row.competencyArea);
  row.familiarizationType = pickText(
    body.familiarizationType,
    body.famType,
    row.familiarizationType
  );
  row.oilMajor = pickText(body.oilMajor, row.oilMajor);
  row.assessedBy = pickText(body.assessedBy, body.assessor, row.assessedBy);
  row.joinDate = parseDate(body.joinDate) || row.joinDate || null;
  row.approvalRequired = pickText(body.approvalRequired, row.approvalRequired);
  row.notes = pickText(body.notes, body.justification, row.notes);

  row.kind = kind || row.kind || 'record';

  const explicitStatus = parseStatus(body.status);
  if (explicitStatus) {
    row.status = explicitStatus;
  }

  const channel = pickText(body.sourceChannel, body.channel);
  if (channel) row.sourceChannel = channel;
}

function isHistory(row) {
  return HISTORY_STATUSES.includes(row.status);
}

function isPending(row) {
  return PENDING_STATUSES.includes(row.status);
}

function isScheduled(row) {
  return SCHEDULED_STATUSES.includes(row.status) || row.kind === 'schedule';
}

function isRecord(row) {
  return row.kind === 'record';
}

function isEnrollment(row) {
  return row.kind === 'enrollment';
}

function isFamiliarization(row) {
  return row.kind === 'familiarization';
}

function isAssessment(row) {
  return row.kind === 'assessment';
}

function isEvaluation(row) {
  return row.kind === 'evaluation';
}

function courseKey(row) {
  return normalizeKey(row.course || row.competencyArea || 'other') || 'other';
}

function buildMatrix(all) {
  const byCrew = new Map();
  all.forEach((row) => {
    const key = `${row.crewMember}|${row.crewRank}`;
    if (!byCrew.has(key)) {
      byCrew.set(key, {
        crewMember: row.crewMember,
        crewRank: row.crewRank || '',
        vesselName: row.vesselName || '',
        courses: {},
        records: [],
      });
    }
    const entry = byCrew.get(key);
    entry.records.push(row);
    if (row.vesselName) entry.vesselName = row.vesselName;
    const course = row.course || row.competencyArea;
    if (course) {
      const existing = entry.courses[course];
      if (!existing || String(row.updatedAt || '') > String(existing.updatedAt || '')) {
        entry.courses[course] = {
          status: row.status,
          expiryDate: row.expiryDate,
          result: row.result,
          trainingId: row.id,
        };
      }
    }
  });
  return [...byCrew.values()];
}

function buildCompliance(all) {
  const byCourse = new Map();
  all.forEach((row) => {
    const key = courseKey(row);
    if (!byCourse.has(key)) {
      byCourse.set(key, {
        training: row.course || row.competencyArea || 'Other',
        required: 0,
        completed: 0,
        expiring: 0,
        overdue: 0,
        pending: 0,
        scheduled: 0,
      });
    }
    const bucket = byCourse.get(key);
    bucket.required += 1;
    if (row.status === 'completed') bucket.completed += 1;
    else if (row.status === 'overdue') bucket.overdue += 1;
    else if (row.status === 'pending') bucket.pending += 1;
    else if (row.status === 'scheduled' || row.status === 'enrolled') bucket.scheduled += 1;
    if (row.expiryDate) {
      const days = Math.round((new Date(row.expiryDate) - new Date()) / 86400000);
      if (days >= 0 && days <= 90) bucket.expiring += 1;
    }
  });
  return [...byCourse.values()].map((row) => ({
    ...row,
    compliance: row.required
      ? `${Math.round((row.completed / row.required) * 100)}%`
      : '—',
  }));
}

function buildFramework(all) {
  return DEFAULT_FRAMEWORK.map((item) => {
    const matches = all.filter((row) => {
      const blob = `${row.course || ''} ${row.competencyArea || ''}`.toLowerCase();
      const key = item.competencyArea.toLowerCase().split(/[/\s]+/)[0];
      return blob.includes(key);
    });
    const qualified = matches.filter((row) => row.status === 'completed').length;
    return {
      ...item,
      total: matches.length,
      qualified,
      gap: Math.max(0, matches.length - qualified),
    };
  });
}

async function listTraining(clientId, query = {}, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const includeHistory = truthy(query.includeHistory);
  const statusFilter = parseStatus(query.status);

  const all = (await Training.find({ client: clientOid }).sort({ createdAt: -1 }).lean())
    .map(serializeTraining);

  let records = all;
  if (statusFilter === 'pending') records = all.filter(isPending);
  else if (statusFilter === 'scheduled') records = all.filter(isScheduled);
  else if (statusFilter === 'completed' || includeHistory) {
    records = includeHistory && !statusFilter ? all : all.filter(isHistory);
  } else {
    records = all.filter((row) => row.status !== 'cancelled');
  }

  const pending = all.filter(isPending);
  const scheduled = all.filter(isScheduled);
  const history = all.filter(isHistory);
  const recordsKind = all.filter(isRecord);
  const enrollments = all.filter(isEnrollment);
  const familiarization = all.filter(isFamiliarization);
  const assessments = all.filter(isAssessment);
  const evaluations = all.filter(isEvaluation);

  return {
    ok: true,
    data: {
      source: 'training',
      collections: COLLECTIONS,
      records,
      overview: {
        stats: {
          total: all.filter((row) => row.status !== 'cancelled').length,
          pending: pending.length,
          scheduled: scheduled.length,
          completed: all.filter((row) => row.status === 'completed').length,
          overdue: all.filter((row) => row.status === 'overdue').length,
          enrolled: all.filter((row) => row.status === 'enrolled').length,
        },
        records: all.filter((row) => row.status !== 'cancelled'),
      },
      pending,
      scheduled,
      matrix: buildMatrix(all),
      enrollment: enrollments,
      recordsList: recordsKind,
      compliance: buildCompliance(all),
      familiarization: {
        overview: familiarization,
        vessel: familiarization.filter((row) => /vessel|ism/i.test(row.familiarizationType || 'vessel')),
        offshore: familiarization.filter((row) => /offshore|dp/i.test(row.familiarizationType || '')),
        assessments,
        evaluations,
        history: includeHistory
          ? [...familiarization, ...assessments, ...evaluations].filter(isHistory)
          : history.filter((row) => (
            row.kind === 'familiarization' || row.kind === 'assessment' || row.kind === 'evaluation'
          )),
      },
      competency: {
        framework: buildFramework(all),
        assessments,
      },
      history,
      schedules: scheduled,
    },
  };
}

async function loadTraining(clientOid, trainingId) {
  if (trainingId == null || trainingId === '') {
    throw httpError('Training id is required', 400);
  }
  if (!mongoose.Types.ObjectId.isValid(String(trainingId))) {
    throw httpError('Invalid training id', 400);
  }
  const row = await Training.findById(trainingId);
  if (!row) throw httpError('Training record not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

function defaultStatusForKind(kind, body = {}) {
  const explicit = parseStatus(body.status);
  if (explicit) return explicit;
  if (kind === 'schedule') return 'scheduled';
  if (kind === 'enrollment') return 'pending';
  if (kind === 'familiarization') return 'pending';
  if (kind === 'assessment' || kind === 'evaluation') return 'pending';
  if (body.completionDate || body.certificateNumber) return 'completed';
  return 'completed';
}

function prefixForKind(kind) {
  if (kind === 'schedule') return 'SCH';
  if (kind === 'enrollment') return 'ENR';
  if (kind === 'familiarization') return 'FAM';
  if (kind === 'assessment') return 'ASM';
  if (kind === 'evaluation') return 'EVL';
  return 'TRN';
}

async function createTraining(clientId, body = {}, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const kind = parseKind(body);
  const row = new Training({
    client: clientOid,
    kind,
    status: defaultStatusForKind(kind, body),
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
  });

  applyFields(row, body, kind);

  const prefix = prefixForKind(kind);
  row.trainingCode = pickText(body.trainingCode) || await nextTrainingCode(clientOid, prefix);
  if (kind === 'schedule') {
    row.scheduleId = pickText(body.scheduleId) || await nextScheduleId(clientOid);
  }

  await row.save();
  const serialized = serializeTraining(row);
  emitTrainingUpdated('created', clientOid, row);
  return {
    ok: true,
    data: {
      training: serialized,
      message: kind === 'schedule' ? 'Training schedule saved' : 'Training record created',
    },
  };
}

async function updateTraining(clientId, body = {}, actor = {}, params = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const trainingId = extractId(body, params);
  const row = await loadTraining(clientOid, trainingId);
  const kind = parseKind({ ...body, kind: body.kind || row.kind });

  applyFields(row, body, kind || row.kind);
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  await row.save();
  emitTrainingUpdated('updated', clientOid, row);

  return {
    ok: true,
    data: {
      training: serializeTraining(row),
      message: 'Training record updated',
    },
  };
}

async function upsertTraining(clientId, body = {}, actor = {}, params = {}) {
  const existingId = extractId(body, params);
  if (existingId) {
    return updateTraining(clientId, body, actor, params);
  }
  return createTraining(clientId, body, actor);
}

module.exports = {
  TRAINING_WRITE_ROLES,
  TRAINING_READ_ROLES,
  COLLECTIONS,
  roleAllowed,
  canAccessTraining,
  canWriteTraining,
  listTraining,
  createTraining,
  updateTraining,
  upsertTraining,
};
