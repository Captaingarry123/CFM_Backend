/**
 * Phase 2 — Recruitment & Talent (shared across permitted portals)
 *
 * One Candidate collection per client. GET never copies or scopes by writer.
 * Pipeline Overview / Candidate Review / Onboarding → GET /api/recruitment
 * Open Positions → GET /api/recruitment?status=open
 * Add Candidate → POST /api/recruitment (stage=applied)
 *
 * Write: Senior Officer, Officer, HR Director
 * Read:  + Crew Manager (read-only; writes → 403)
 *
 * Pending screening (?status=pending):
 *   HR Director, Crew Manager, Crew Superintendent, Senior Officer
 *
 * Interview Schedule:
 *   HR Director, Crew Manager, Senior Officer, Officer
 *
 * Interview outcome: assigned interviewer only (actedBy). Admin cannot act on behalf.
 * Reject: rejection reason REQUIRED → HTTP 400
 * Accept: create CrewMember (operationalStatus=available), archive candidate
 */

const mongoose = require('mongoose');
const Candidate = require('../models/Candidate');
const Crew = require('../models/Crew');
const {
  CANDIDATE_STAGES,
  INTERVIEW_MODES,
  INTERVIEW_OUTCOMES,
} = require('../models/Candidate');
const { ROLES } = require('../config/roles');
const { createSharedCrew, serializeCrewProfile } = require('./sharedCrewDatabaseService');
const { emitSocketEvent } = require('./socketService');

function emitRecruitmentUpdated(clientId, record, action = 'updated') {
  if (!record) return;
  try {
    const serialized = record.stage != null && record.fullName != null
      ? record
      : serializeCandidate(record);
    emitSocketEvent('recruitment:updated', {
      action,
      clientId: String(clientId),
      id: String(serialized.id || serialized._id || ''),
      record: serialized,
    });
  } catch (err) {
    console.warn('[recruitment] socket emit failed', err.message);
  }
}

/** Create / update / stage write */
const RECRUITMENT_WRITE_ROLES = [
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.HR_DIRECTOR,
];

/** General recruitment data read (includes write roles) */
const RECRUITMENT_READ_ROLES = [
  ...RECRUITMENT_WRITE_ROLES,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.HOD,
];

/** Pending Screening visibility: Sr Crewing Officer + Crewing Officer */
const PENDING_SCREENING_VIEW_ROLES = [
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
];

/** Completed / History visibility: Crewing office + HR Director */
const COMPLETED_VIEW_ROLES = [
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
];

/** Interview Schedule visibility */
const INTERVIEW_SCHEDULE_VIEW_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
];

const COLLECTIONS = ['Candidate'];
const OPEN_STAGES = ['applied', 'screening', 'interview', 'offer'];
const ONBOARDING_STAGES = ['offer', 'accepted'];
const SHARED_ACROSS = [
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

function canAccessRecruitment(role) {
  return roleAllowed(role, RECRUITMENT_READ_ROLES);
}

function canWriteRecruitment(role) {
  return roleAllowed(role, RECRUITMENT_WRITE_ROLES);
}

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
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

function normalizeStage(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'pending' || s === 'pending_screening') return 'screening';
  if (CANDIDATE_STAGES.includes(s)) return s;
  return null;
}

function normalizeInterviewMode(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'inperson' || s === 'in_person' || s === 'face_to_face') return 'in_person';
  if (s === 'online' || s === 'video' || s === 'zoom') return 'online';
  if (s === 'phone' || s === 'call') return 'phone';
  if (INTERVIEW_MODES.includes(s)) return s;
  return null;
}

function normalizeOutcome(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase();
  if (s === 'pass' || s === 'passed' || s === 'success') return 'pass';
  if (s === 'fail' || s === 'failed') return 'fail';
  if (s === 'hold' || s === 'pending') return 'hold';
  if (s === 'accept' || s === 'accepted' || s === 'hire' || s === 'hired') return 'accepted';
  if (s === 'reject' || s === 'rejected') return 'rejected';
  if (INTERVIEW_OUTCOMES.includes(s)) return s;
  return null;
}

function parseDate(value) {
  if (value == null || value === '') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function displayNameFromBody(body = {}) {
  const firstName = String(body.firstName || '').trim();
  const lastName = String(body.lastName || '').trim();
  const fullName = String(body.fullName || `${firstName} ${lastName}`).trim();
  return { firstName, lastName, fullName };
}

function serializeCandidate(doc) {
  if (!doc) return null;
  const c = doc.toObject ? doc.toObject() : doc;
  const interview = c.interview || {};
  const id = String(c._id);
  const candidateId = c.candidateId || id;
  return {
    _id: id,
    id: candidateId,
    candidateId,
    firstName: c.firstName || '',
    lastName: c.lastName || '',
    fullName: c.fullName || '',
    email: c.email || '',
    phone: c.phone || '',
    phoneCountryCode: c.phoneCountryCode || '',
    rank: c.rank || '',
    nationality: c.nationality || '',
    dateOfBirth: c.dateOfBirth
      ? new Date(c.dateOfBirth).toISOString().slice(0, 10)
      : '',
    availabilityDate: c.availabilityDate
      ? new Date(c.availabilityDate).toISOString().slice(0, 10)
      : '',
    source: c.source || '',
    cvDocumentId: c.cvDocumentId || '',
    notes: c.notes || '',
    vessel: c.vessel ? String(c.vessel) : null,
    vesselId: c.vessel ? String(c.vessel) : null,
    vesselType: c.vesselType || '',
    passportNo: c.passportNo || '',
    seamanBookNo: c.seamanBookNo || '',
    status: c.status || c.stage || 'applied',
    verified: Boolean(c.verified),
    stage: c.stage || 'applied',
    archived: !!c.archived,
    archivedAt: c.archivedAt || null,
    crewMemberId: c.crewMemberId ? String(c.crewMemberId) : null,
    rejectionReason: c.rejectionReason || '',
    rejectedAt: c.rejectedAt || null,
    rejectedBy: c.rejectedBy || null,
    rejectedByName: c.rejectedByName || '',
    rejectedAtStage: c.rejectedAtStage || '',
    screeningNotes: c.screeningNotes || '',
    screenedBy: c.screenedBy || null,
    screenedAt: c.screenedAt || null,
    screening: c.screening
      ? {
          positionApplied: c.screening.positionApplied || '',
          cocValid: c.screening.cocValid || '',
          stcwCertificates: c.screening.stcwCertificates || '',
          medicalCertificate: c.screening.medicalCertificate || '',
          flagStateEndorsement: c.screening.flagStateEndorsement || '',
          passportValidity: c.screening.passportValidity || '',
          seaExperienceYears:
            c.screening.seaExperienceYears == null
              ? null
              : c.screening.seaExperienceYears,
          vesselTypeMatch: c.screening.vesselTypeMatch || '',
          rankExperience: c.screening.rankExperience || '',
          oilMajorEligibility: c.screening.oilMajorEligibility || '',
          englishProficiency: c.screening.englishProficiency || '',
          overallRating: c.screening.overallRating || '',
          screeningDecision: c.screening.screeningDecision || '',
          coRemarks: c.screening.coRemarks || '',
          savedAt: c.screening.savedAt || null,
          savedBy: c.screening.savedBy || null,
          savedByName: c.screening.savedByName || '',
        }
      : null,
    interview: {
      scheduledAt: interview.scheduledAt || null,
      interviewerId: interview.interviewerId
        ? String(interview.interviewerId)
        : null,
      interviewerName: interview.interviewerName || '',
      mode: interview.mode || null,
      outcome: interview.outcome || null,
      notes: interview.notes || '',
      actedBy: interview.actedBy ? String(interview.actedBy) : null,
      actedByName: interview.actedByName || '',
      outcomeAt: interview.outcomeAt || null,
    },
    createdBy: c.createdBy || null,
    updatedBy: c.updatedBy || null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

function pickCandidateFields(body = {}) {
  const out = {};
  const { firstName, lastName, fullName } = displayNameFromBody(body);
  if (body.firstName != null || body.lastName != null || body.fullName != null) {
    if (firstName) out.firstName = firstName;
    if (lastName) out.lastName = lastName;
    if (fullName) out.fullName = fullName;
  }

  const strings = [
    'email',
    'phone',
    'phoneCountryCode',
    'rank',
    'nationality',
    'source',
    'cvDocumentId',
    'notes',
    'vesselType',
    'passportNo',
    'seamanBookNo',
    'screeningNotes',
  ];
  for (const key of strings) {
    if (body[key] != null) out[key] = String(body[key]).trim();
  }
  if (out.email) out.email = out.email.toLowerCase();

  const vid = body.vessel || body.vesselId;
  if (vid && mongoose.Types.ObjectId.isValid(vid)) {
    out.vessel = new mongoose.Types.ObjectId(vid);
  }

  if (body.dateOfBirth != null) {
    const d = parseDate(body.dateOfBirth);
    if (d) out.dateOfBirth = d;
  }
  if (body.availabilityDate != null || body.availableFrom != null) {
    const d = parseDate(body.availabilityDate || body.availableFrom);
    if (d) out.availabilityDate = d;
  }

  return out;
}

async function findActiveCandidate(clientId, candidateId) {
  const clientOid = oid(clientId);
  if (!clientOid || !candidateId) throw httpError('Invalid client or candidate id', 400);
  const idOid = oid(candidateId);
  const filter = {
    client: clientOid,
    archived: false,
    $or: [
      ...(idOid ? [{ _id: idOid }] : []),
      { candidateId: String(candidateId) },
    ],
  };
  const candidate = await Candidate.findOne(filter);
  if (!candidate) throw httpError('Candidate not found', 404);
  return candidate;
}

/**
 * Create candidate — FLOW F31 specification
 *   stage=applied, status=applied, verified=false
 *   Required: firstName *, lastName *, rank *
 *   Duplicate submit: same payload -> return existing candidate without duplicate row
 *   Server-set tampering: client cannot tamper status, verified, createdBy
 */
async function createCandidate(clientId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const firstName = String(body.firstName || '').trim();
  const lastName = String(body.lastName || '').trim();
  const rank = String(body.rank || '').trim();

  // PART 1 & PART 4: Required fields
  if (!firstName) throw httpError('firstName is required', 400);
  if (!lastName) throw httpError('lastName is required', 400);
  if (!rank) throw httpError('rank is required', 400);

  const fields = pickCandidateFields(body);
  fields.firstName = firstName;
  fields.lastName = lastName;
  fields.fullName = String(body.fullName || `${firstName} ${lastName}`).trim();
  fields.rank = rank;

  // PART 4 NEGATIVE TEST: DUPLICATE SUBMIT
  // Submit the same payload twice without changing anything
  // PASS: same record ID, NO second row
  let existingCandidate = null;
  if (fields.email) {
    existingCandidate = await Candidate.findOne({
      client: clientOid,
      email: fields.email,
      archived: false,
    });
  }
  if (!existingCandidate) {
    existingCandidate = await Candidate.findOne({
      client: clientOid,
      firstName: new RegExp(`^${firstName}$`, 'i'),
      lastName: new RegExp(`^${lastName}$`, 'i'),
      rank: new RegExp(`^${rank}$`, 'i'),
      archived: false,
    });
  }

  if (existingCandidate) {
    const serialized = serializeCandidate(existingCandidate);
    return { candidate: serialized, duplicate: true };
  }

  // PART 4: SERVER-SET FIELD TAMPERING
  // Values ignored — server sets them, client cannot
  const candidateId = `CAN-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
  const staffOid = oid(actor.staffId);

  const doc = await Candidate.create({
    client: clientOid,
    candidateId,
    ...fields,
    stage: 'applied',
    status: 'applied',
    verified: false,
    archived: false,
    createdBy: staffOid || undefined,
    updatedBy: staffOid || undefined,
  });

  const serialized = serializeCandidate(doc);
  emitRecruitmentUpdated(clientId, serialized, 'created');
  return { candidate: serialized, duplicate: false };
}

/**
 * Update candidate profile fields (not stage transitions).
 */
async function updateCandidate(clientId, body = {}, actor = {}) {
  const candidateId = body.id || body.candidateId || body._id;
  if (!candidateId) throw httpError('Candidate id is required (body.id)', 400);

  const candidate = await findActiveCandidate(clientId, candidateId);
  const fields = pickCandidateFields(body);
  Object.assign(candidate, fields);

  if (body.stage != null && normalizeStage(body.stage) && normalizeStage(body.stage) !== candidate.stage) {
    throw httpError(
      'Use stage transition endpoints to change candidate stage',
      400
    );
  }

  const staffOid = oid(actor.staffId);
  if (staffOid) candidate.updatedBy = staffOid;
  await candidate.save();
  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return serialized;
}

/**
 * List recruitment candidates.
 * ?status=pending → pending screening (stage=screening, not archived)
 * Also accepts ?stage=
 */
async function listCandidates(clientId, query = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const filter = { client: clientOid };

  const statusRaw = String(query.status || '').trim().toLowerCase();
  if (statusRaw === 'pending' || statusRaw === 'pending_screening') {
    filter.stage = 'screening';
    filter.archived = false;
  } else if (statusRaw === 'archived') {
    filter.archived = true;
  } else if (statusRaw === 'rejected') {
    filter.stage = 'rejected';
  } else if (statusRaw === 'accepted') {
    filter.stage = 'accepted';
    filter.archived = true;
  } else if (statusRaw === 'interview' || statusRaw === 'scheduled') {
    filter.stage = 'interview';
    filter.archived = false;
  } else if (statusRaw === 'open') {
    filter.archived = false;
    filter.stage = { $in: OPEN_STAGES };
  } else {
    const stage = normalizeStage(query.stage || statusRaw);
    if (stage) filter.stage = stage;
    // Default: active (non-archived) pipeline unless explicitly requesting archived/accepted
    if (query.includeArchived !== 'true' && query.includeArchived !== '1') {
      if (!filter.archived && filter.stage !== 'accepted' && filter.stage !== 'rejected') {
        filter.archived = false;
      }
    }
  }

  if (query.search) {
    const q = String(query.search).trim();
    if (q) {
      filter.$or = [
        { fullName: new RegExp(q, 'i') },
        { email: new RegExp(q, 'i') },
        { rank: new RegExp(q, 'i') },
        { phone: new RegExp(q, 'i') },
      ];
    }
  }

  const [items, total] = await Promise.all([
    Candidate.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit),
    Candidate.countDocuments(filter),
  ]);

  const records = items.map(serializeCandidate);
  return {
    ok: true,
    candidates: records,
    page,
    limit,
    total,
    status: statusRaw || null,
    stage: filter.stage || null,
    data: {
      source: 'recruitment',
      collections: COLLECTIONS,
      records,
      candidates: records,
      page,
      limit,
      total,
      status: statusRaw || null,
      stage: filter.stage || null,
    },
  };
}

function isOpenCandidate(row) {
  return !row.archived && OPEN_STAGES.includes(row.stage);
}

function isOnboardingCandidate(row) {
  return ONBOARDING_STAGES.includes(row.stage);
}

function buildOpenPositions(openCandidates = []) {
  const byPosition = new Map();
  openCandidates.forEach((row) => {
    const position = row.screening?.positionApplied || row.rank || 'Unspecified';
    if (!byPosition.has(position)) {
      byPosition.set(position, {
        position,
        rank: row.rank || position,
        status: 'open',
        openings: 0,
        candidates: [],
      });
    }
    const bucket = byPosition.get(position);
    bucket.openings += 1;
    bucket.candidates.push(row);
  });
  return [...byPosition.values()];
}

/**
 * STEP 24 — shared Recruitment & Talent payload.
 * Pipeline Overview / Candidate Review / Onboarding → GET /api/recruitment
 * Open Positions → GET /api/recruitment?status=open
 */
async function listRecruitment(clientId, query = {}, actor = {}) {
  if (actor.userType && actor.userType !== 'admin') {
    if (actor.role && !canAccessRecruitment(actor.role)) {
      throw httpError('Not authorized to view Recruitment & Talent', 403);
    }
  }

  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  // Shared Candidate collection for the client — never filter by createdBy / portal / role.
  let all = (await Candidate.find({ client: clientOid }).sort({ updatedAt: -1 }).lean())
    .map(serializeCandidate);

  // PART 4 SCOPE TEST:
  // Vessel-bound role (Master / HOD) passes another vesselId in the query
  // PASS: response still contains OWN VESSEL ONLY
  const actorVesselId = actor.vesselId
    ? String(actor.vesselId)
    : (actor.userType === 'vessel' && actor.userId ? String(actor.userId) : null);

  if (actorVesselId) {
    all = all.filter((row) => {
      if (row.vessel && String(row.vessel) !== actorVesselId) return false;
      return true;
    });
  }

  const pipeline = all.filter((row) => !row.archived);
  const open = all.filter(isOpenCandidate);
  const onboarding = all.filter(isOnboardingCandidate);
  const interviews = all.filter((row) => row.stage === 'interview' && row.interview?.scheduledAt);
  const pending = all.filter((row) => (row.stage === 'screening' || row.stage === 'applied') && !row.archived);
  const completed = all.filter((row) => row.stage === 'accepted' || row.stage === 'rejected' || row.archived);
  const openPositions = buildOpenPositions(open);

  const statusRaw = String(query.status || '').trim().toLowerCase();
  const stage = normalizeStage(query.stage);
  let records = pipeline;
  if (statusRaw === 'open') records = open;
  else if (statusRaw === 'pending' || statusRaw === 'pending_screening') records = pending;
  else if (statusRaw === 'completed' || query.includeHistory === 'true' || query.includeHistory === '1') records = completed;
  else if (statusRaw === 'onboarding') records = onboarding;
  else if (stage) {
    records = all.filter((row) => {
      if (row.stage !== stage) return false;
      if (query.includeArchived === 'true' || query.includeArchived === '1') return true;
      if (stage === 'accepted' || stage === 'rejected') return true;
      return !row.archived;
    });
  }

  if (query.search) {
    const q = String(query.search).trim().toLowerCase();
    if (q) {
      records = records.filter((row) =>
        (row.fullName && row.fullName.toLowerCase().includes(q)) ||
        (row.email && row.email.toLowerCase().includes(q)) ||
        (row.rank && row.rank.toLowerCase().includes(q)) ||
        (row.candidateId && row.candidateId.toLowerCase().includes(q)) ||
        (row.id && String(row.id).toLowerCase().includes(q))
      );
    }
  }

  const ids = records.map((row) => row.id).filter(Boolean);

  return {
    ok: true,
    data: records, // Array matching PASS: 200 { ok: true, data: [...] }
    candidates: records,
    records,
    ids,
    pipeline,
    openPositions,
    open,
    onboarding,
    interviews,
    pending,
    completed,
    stats: {
      total: pipeline.length,
      open: open.length,
      pending: pending.length,
      interviews: interviews.length,
      onboarding: onboarding.length,
      accepted: all.filter((row) => row.stage === 'accepted').length,
      rejected: all.filter((row) => row.stage === 'rejected').length,
    },
    sharedAcross: SHARED_ACROSS,
    canWrite: canWriteRecruitment(actor.role) || actor.userType === 'admin',
  };
}

/**
 * Move candidate to a target stage (applied→screening→interview→offer).
 * Reject / accept use dedicated endpoints.
 */
async function moveCandidateStage(clientId, candidateId, targetStageRaw, body = {}, actor = {}) {
  const candidate = await findActiveCandidate(clientId, candidateId);
  const target = normalizeStage(targetStageRaw);
  if (!target) throw httpError('Invalid target stage', 400);

  if (['rejected', 'accepted'].includes(target)) {
    throw httpError(
      `Use /reject or /accept endpoints for stage "${target}"`,
      400
    );
  }

  const from = candidate.stage;
  const allowed = {
    applied: ['screening', 'pooled', 'interview'],
    screening: ['interview', 'pooled', 'offer'],
    interview: ['offer', 'pooled', 'screening'],
    offer: ['interview', 'pooled'],
    pooled: ['applied', 'screening', 'interview'],
  };

  if (!(allowed[from] || []).includes(target)) {
    throw httpError(`Cannot move from "${from}" to "${target}"`, 400);
  }

  candidate.stage = target;
  const staffOid = oid(actor.staffId);

  if (target === 'screening') {
    if (body.screeningNotes != null) {
      candidate.screeningNotes = String(body.screeningNotes).trim();
    }
  }

  if (target === 'interview') {
    // Pass → Interview only changes stage. Date / time / mode / interviewer
    // are set later on Schedule Interview (do not auto-assign the actor).
    const hasSchedule =
      body.scheduledAt
      || body.interviewAt
      || body.interviewDate
      || body.interviewerId
      || body.interviewer
      || body.mode
      || body.interviewMode;
    if (hasSchedule) applyInterviewSchedule(candidate, body, actor);
    if (staffOid) {
      candidate.screenedBy = staffOid;
      candidate.screenedAt = new Date();
    }
    if (body.screeningNotes != null) {
      candidate.screeningNotes = String(body.screeningNotes).trim();
    }
  }

  if (staffOid) candidate.updatedBy = staffOid;
  await candidate.save();
  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return serialized;
}

function applyInterviewSchedule(candidate, body = {}, actor = {}) {
  if (!candidate.interview) candidate.interview = {};

  const scheduledAt = parseDate(
    body.scheduledAt || body.interviewAt || body.interviewDate
  );
  if (scheduledAt) candidate.interview.scheduledAt = scheduledAt;

  const interviewerId = oid(body.interviewerId || body.interviewer);
  if (interviewerId) candidate.interview.interviewerId = interviewerId;

  if (body.interviewerName != null) {
    candidate.interview.interviewerName = String(body.interviewerName).trim();
  } else if (!candidate.interview.interviewerName && actor.staffName && interviewerId) {
    candidate.interview.interviewerName = String(actor.staffName);
  }

  const mode = normalizeInterviewMode(body.mode || body.interviewMode);
  if (mode) candidate.interview.mode = mode;

  if (body.notes != null || body.interviewNotes != null) {
    candidate.interview.notes = String(body.notes || body.interviewNotes || '').trim();
  }

  // Clear prior outcome when (re)scheduling
  if (body.clearOutcome || scheduledAt) {
    candidate.interview.outcome = null;
    candidate.interview.actedBy = undefined;
    candidate.interview.actedByName = '';
    candidate.interview.outcomeAt = undefined;
  }
}

/**
 * Schedule / update interview (stage must be interview or will move to interview).
 */
async function scheduleInterview(clientId, candidateId, body = {}, actor = {}) {
  const candidate = await findActiveCandidate(clientId, candidateId);

  if (!['screening', 'interview', 'offer'].includes(candidate.stage)) {
    throw httpError(
      `Cannot schedule interview from stage "${candidate.stage}"`,
      400
    );
  }

  if (candidate.stage === 'screening') {
    candidate.stage = 'interview';
    const staffOid = oid(actor.staffId);
    if (staffOid) {
      candidate.screenedBy = staffOid;
      candidate.screenedAt = new Date();
    }
  }

  applyInterviewSchedule(candidate, body, actor);

  if (!candidate.interview.interviewerId) {
    const fallback = oid(actor.staffId);
    if (fallback) {
      candidate.interview.interviewerId = fallback;
      if (!candidate.interview.interviewerName && actor.staffName) {
        candidate.interview.interviewerName = String(actor.staffName);
      }
    }
  }
  if (!candidate.interview.mode) candidate.interview.mode = 'online';

  if (!candidate.interview.scheduledAt) {
    throw httpError('Date and time are required to schedule an interview', 400);
  }
  if (!candidate.interview.interviewerId) {
    throw httpError('Interviewer is required to schedule an interview', 400);
  }

  const staffOid = oid(actor.staffId);
  if (staffOid) candidate.updatedBy = staffOid;
  await candidate.save();
  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return serialized;
}

/**
 * List Interview Schedule (stage=interview, not archived).
 */
async function listInterviewSchedule(clientId, query = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const filter = {
    client: clientOid,
    archived: false,
    stage: 'interview',
  };

  if (query.interviewerId) {
    const iid = oid(query.interviewerId);
    if (iid) filter['interview.interviewerId'] = iid;
  }

  const [items, total] = await Promise.all([
    Candidate.find(filter).sort({ 'interview.scheduledAt': 1, updatedAt: -1 }).skip(skip).limit(limit),
    Candidate.countDocuments(filter),
  ]);

  return {
    interviews: items.map(serializeCandidate),
    page,
    limit,
    total,
  };
}

/**
 * Record interview outcome — ONLY the assigned interviewer.
 * Admin / other staff cannot record on behalf. actedBy is captured.
 */
async function recordInterviewOutcome(clientId, candidateId, body = {}, actor = {}) {
  // Spec: Administrator cannot record outcome on someone else's behalf
  if (actor.userType === 'admin') {
    throw httpError(
      'Administrator cannot record interview outcome on behalf of the interviewer',
      403
    );
  }

  const staffOid = oid(actor.staffId);
  if (!staffOid) {
    throw httpError('Staff identity required to record interview outcome', 403);
  }

  const candidate = await findActiveCandidate(clientId, candidateId);
  if (candidate.stage !== 'interview' && candidate.stage !== 'offer') {
    throw httpError(
      `Candidate must be in interview stage (current: ${candidate.stage})`,
      400
    );
  }

  const assigned = candidate.interview?.interviewerId
    ? String(candidate.interview.interviewerId)
    : null;
  if (!assigned) {
    throw httpError('No interviewer assigned for this candidate', 400);
  }
  if (assigned !== String(staffOid)) {
    throw httpError(
      'Only the assigned interviewer can record the interview outcome',
      403
    );
  }

  const outcome = normalizeOutcome(body.outcome || body.result);
  if (!outcome) {
    throw httpError(
      'outcome is required (pass | fail | hold | accepted | rejected)',
      400
    );
  }

  if (!candidate.interview) candidate.interview = {};
  candidate.interview.outcome = outcome;
  candidate.interview.actedBy = staffOid;
  candidate.interview.actedByName = String(actor.staffName || '').trim();
  candidate.interview.outcomeAt = new Date();
  if (body.notes != null) {
    candidate.interview.notes = String(body.notes).trim();
  }
  candidate.updatedBy = staffOid;

  // Outcome may drive next stage when explicitly requested
  if (outcome === 'rejected' || body.reject === true) {
    const reason = String(body.rejectionReason || body.reason || '').trim();
    if (!reason) {
      throw httpError('Rejection reason is required', 400);
    }
    candidate.rejectionReason = reason;
    candidate.rejectedAt = new Date();
    candidate.rejectedBy = staffOid;
    candidate.rejectedByName = String(actor.staffName || '').trim();
    candidate.rejectedAtStage = candidate.stage;
    candidate.stage = 'rejected';
  } else if (outcome === 'accepted' || body.accept === true) {
    // Defer to acceptCandidate for CrewMember creation
    await candidate.save();
    return acceptCandidate(clientId, candidateId, body, actor);
  } else if (outcome === 'pass' && body.moveToOffer !== false) {
    if (body.moveToOffer === true) candidate.stage = 'offer';
  }

  await candidate.save();
  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return serialized;
}

/**
 * Reject candidate — rejection reason REQUIRED (HTTP 400 if missing).
 */
async function rejectCandidate(clientId, candidateId, body = {}, actor = {}) {
  const reason = String(body.rejectionReason || body.reason || '').trim();
  if (!reason) {
    throw httpError('Rejection reason is required', 400);
  }

  const candidate = await findActiveCandidate(clientId, candidateId);
  if (['accepted', 'rejected'].includes(candidate.stage)) {
    throw httpError(`Candidate is already ${candidate.stage}`, 400);
  }

  const staffOid = oid(actor.staffId);
  candidate.rejectedAtStage = candidate.stage;
  candidate.rejectionReason = reason;
  candidate.rejectedAt = new Date();
  candidate.rejectedBy = staffOid || undefined;
  candidate.rejectedByName = String(actor.staffName || '').trim();
  candidate.stage = 'rejected';
  if (staffOid) candidate.updatedBy = staffOid;

  await candidate.save();
  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return serialized;
}

/**
 * If this email is already a CrewMember, attach the crew to the client
 * shortlist and return the existing profile instead of creating a duplicate.
 */
async function reuseExistingCrewForAccept(clientId, email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;

  const crew = await Crew.findOne({ email: normalized });
  if (!crew) return null;

  const clientOid = oid(clientId);
  if (clientOid) {
    const linked = (crew.clientShortlists || []).some((id) => String(id) === String(clientOid));
    if (!linked) {
      crew.clientShortlists = [...(crew.clientShortlists || []), clientOid];
      crew.clientCreated = true;
      await crew.save();
    }
  }

  return serializeCrewProfile(crew);
}

/**
 * Accept candidate:
 *   stage=accepted → Create CrewMember (operationalStatus=available) → archive candidate
 * If a CrewMember with the same email already exists, link that record instead
 * of failing. Candidate must not remain active in both collections.
 */
async function acceptCandidate(clientId, candidateId, body = {}, actor = {}) {
  const candidate = await findActiveCandidate(clientId, candidateId);

  if (candidate.stage === 'rejected') {
    throw httpError('Cannot accept a rejected candidate', 400);
  }
  if (candidate.archived || candidate.stage === 'accepted') {
    throw httpError('Candidate already accepted / archived', 400);
  }

  if (!candidate.email) throw httpError('Candidate email is required to create CrewMember', 400);
  if (!candidate.fullName) throw httpError('Candidate name is required to create CrewMember', 400);

  // Ensure DOB / rank / nationality / phone for createSharedCrew
  const crewBody = {
    fullName: candidate.fullName,
    firstName: candidate.firstName,
    lastName: candidate.lastName,
    email: candidate.email,
    phone: candidate.phone || body.phone || '0000000000',
    phoneCountryCode: candidate.phoneCountryCode || body.phoneCountryCode || '',
    rank: candidate.rank || body.rank || 'Unspecified',
    nationality: candidate.nationality || body.nationality || 'Unknown',
    dateOfBirth: candidate.dateOfBirth
      || body.dateOfBirth
      || new Date('1990-01-01'),
    availabilityDate: candidate.availabilityDate || new Date(),
    vesselType: candidate.vesselType || body.vesselType,
    passportNo: candidate.passportNo || body.passportNo,
    seamanBookNo: candidate.seamanBookNo || body.seamanBookNo,
    operationalStatus: 'available',
    status: 'available',
  };

  let crewMember;
  try {
    crewMember = await createSharedCrew(clientId, crewBody, actor.staffId);
  } catch (err) {
    const isDupEmail = /already registered with this email/i.test(String(err.message || ''));
    if (isDupEmail) {
      crewMember = await reuseExistingCrewForAccept(clientId, candidate.email);
    }
    if (!crewMember) {
      throw httpError(err.message || 'Failed to create CrewMember', err.status || 400);
    }
  }

  const staffOid = oid(actor.staffId);
  candidate.stage = 'accepted';
  candidate.archived = true;
  candidate.archivedAt = new Date();
  candidate.crewMemberId = oid(crewMember.id || crewMember._id);
  if (staffOid) candidate.updatedBy = staffOid;
  await candidate.save();

  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return {
    candidate: serialized,
    crewMember,
  };
}

/**
 * Rejection Reports — summary + detailed list + simple analytics.
 */
async function getRejectionReports(clientId, query = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid, stage: 'rejected' };

  if (query.from || query.to) {
    filter.rejectedAt = {};
    if (query.from) {
      const from = parseDate(query.from);
      if (from) filter.rejectedAt.$gte = from;
    }
    if (query.to) {
      const to = parseDate(query.to);
      if (to) filter.rejectedAt.$lte = to;
    }
  }

  const rejected = await Candidate.find(filter).sort({ rejectedAt: -1 }).limit(500);
  const detailed = rejected.map(serializeCandidate);

  const byStage = {};
  const byReason = {};
  for (const c of detailed) {
    const st = c.rejectedAtStage || 'unknown';
    byStage[st] = (byStage[st] || 0) + 1;
    const reason = c.rejectionReason || 'unspecified';
    byReason[reason] = (byReason[reason] || 0) + 1;
  }

  return {
    summary: {
      totalRejected: detailed.length,
      byStage,
      byReason,
    },
    detailed,
    analytics: {
      totalRejected: detailed.length,
      topReasons: Object.entries(byReason)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([reason, count]) => ({ reason, count })),
      byStage,
    },
  };
}

/**
 * Accepted candidates (archived) — links to Crew Database / Available Crew.
 */
async function listAcceptedCandidates(clientId, query = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const filter = {
    client: clientOid,
    stage: 'accepted',
    archived: true,
  };

  const [items, total] = await Promise.all([
    Candidate.find(filter).sort({ archivedAt: -1 }).skip(skip).limit(limit),
    Candidate.countDocuments(filter),
  ]);

  return {
    accepted: items.map(serializeCandidate),
    page,
    limit,
    total,
  };
}

function normalizeScreeningDecision(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s || s === 'select') return null;
  if (s.includes('shortlist') || s.includes('interview')) return 'shortlist_interview';
  if (s.includes('reserve') || s.includes('pool')) return 'pooled';
  if (s.includes('more document') || s.includes('request more')) return 'more_documents';
  if (s.includes('reject')) return 'reject';
  return 'other';
}

function parseCandidateLabel(raw) {
  const text = String(raw || '')
    .replace(/\u2014/g, '—')
    .replace(/\u2013/g, '—')
    .trim();
  if (!text || /^select$/i.test(text)) return { fullName: '', rank: '' };
  const parts = text.split(/\s*[—\-–]\s*/);
  if (parts.length >= 2) {
    return {
      fullName: parts[0].trim(),
      rank: parts.slice(1).join(' - ').trim(),
    };
  }
  return { fullName: text, rank: '' };
}

/**
 * Save Screening Evaluation Form (Officer portal — Save Screening / Shortlist / Reject).
 * Process by Screening Decision:
 *   Shortlist for Interview → stage=interview
 *   Add to Reserve Pool → stage=pooled
 *   Request More Documents → stay screening
 *   Reject* → stage=rejected (CO Remarks required)
 *
 * action override: 'save' | 'shortlist' | 'reject'
 */
async function saveScreening(clientId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const action = String(body.action || 'save').trim().toLowerCase();
  const positionApplied = String(body.positionApplied || body.position || '').trim();
  const overallRating = String(body.overallRating || '').trim();
  let screeningDecision = String(body.screeningDecision || body.decision || '').trim();
  const coRemarks = String(body.coRemarks || body.remarks || body.screeningNotes || '').trim();

  if (action === 'shortlist') {
    screeningDecision = screeningDecision || 'Shortlist for Interview';
  }
  if (action === 'reject') {
    screeningDecision = screeningDecision || 'Reject — Unqualified';
  }

  if (!overallRating || /^select$/i.test(overallRating)) {
    throw httpError('Overall Rating is required', 400);
  }
  if (!screeningDecision || /^select$/i.test(screeningDecision)) {
    throw httpError('Screening Decision is required', 400);
  }
  if (!coRemarks) {
    throw httpError('CO Remarks are required', 400);
  }
  if (!positionApplied || /^select$/i.test(positionApplied)) {
    throw httpError('Position Applied is required', 400);
  }

  const decisionKey = normalizeScreeningDecision(screeningDecision);
  if ((decisionKey === 'reject' || action === 'reject') && !coRemarks) {
    throw httpError('Rejection reason is required (CO Remarks)', 400);
  }

  let candidateId = body.candidateId || body.id || body._id || null;
  let candidate = null;

  if (candidateId && oid(candidateId)) {
    candidate = await findActiveCandidate(clientId, candidateId);
  } else {
    const label = body.candidateLabel || body.candidate || body.candidateName || '';
    const parsed = parseCandidateLabel(label);
    if (!parsed.fullName) {
      throw httpError('Candidate is required', 400);
    }

    candidate = await Candidate.findOne({
      client: clientOid,
      archived: false,
      fullName: new RegExp(`^${parsed.fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      stage: { $nin: ['accepted', 'rejected'] },
    });

    if (!candidate) {
      const emailStub = `screening.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@placeholder.local`;
      candidate = await Candidate.create({
        client: clientOid,
        fullName: parsed.fullName,
        firstName: parsed.fullName.split(/\s+/)[0] || parsed.fullName,
        lastName: parsed.fullName.split(/\s+/).slice(1).join(' ') || '',
        email: String(body.email || emailStub).toLowerCase(),
        phone: String(body.phone || '').trim(),
        rank: parsed.rank || positionApplied || '',
        nationality: String(body.nationality || '').trim(),
        stage: 'screening',
        archived: false,
        createdBy: oid(actor.staffId) || undefined,
        updatedBy: oid(actor.staffId) || undefined,
      });
    }
  }

  if (!candidate.screening) candidate.screening = {};

  const yearsRaw = body.seaExperienceYears != null ? body.seaExperienceYears : body.seaExperience;
  const yearsNum = yearsRaw === '' || yearsRaw == null ? null : Number(yearsRaw);

  candidate.screening.positionApplied = positionApplied;
  candidate.screening.cocValid = String(body.cocValid || '').trim();
  candidate.screening.stcwCertificates = String(body.stcwCertificates || '').trim();
  candidate.screening.medicalCertificate = String(body.medicalCertificate || '').trim();
  candidate.screening.flagStateEndorsement = String(body.flagStateEndorsement || '').trim();
  candidate.screening.passportValidity = String(body.passportValidity || '').trim();
  candidate.screening.seaExperienceYears =
    yearsNum != null && !Number.isNaN(yearsNum) ? yearsNum : null;
  candidate.screening.vesselTypeMatch = String(body.vesselTypeMatch || '').trim();
  candidate.screening.rankExperience = String(body.rankExperience || '').trim();
  candidate.screening.oilMajorEligibility = String(body.oilMajorEligibility || '').trim();
  candidate.screening.englishProficiency = String(body.englishProficiency || '').trim();
  candidate.screening.overallRating = overallRating;
  candidate.screening.screeningDecision = screeningDecision;
  candidate.screening.coRemarks = coRemarks;
  candidate.screening.savedAt = new Date();
  candidate.screening.savedBy = oid(actor.staffId) || undefined;
  candidate.screening.savedByName = String(actor.staffName || '').trim();

  candidate.screeningNotes = coRemarks;
  const staffOid = oid(actor.staffId);
  if (staffOid) {
    candidate.screenedBy = staffOid;
    candidate.screenedAt = new Date();
    candidate.updatedBy = staffOid;
  }

  // Ensure candidate is at least in screening before decision routing
  if (['applied'].includes(candidate.stage)) {
    candidate.stage = 'screening';
  }

  let processResult = 'saved';

  if (action === 'reject' || decisionKey === 'reject') {
    candidate.rejectedAtStage = candidate.stage;
    candidate.rejectionReason = coRemarks;
    candidate.rejectedAt = new Date();
    candidate.rejectedBy = staffOid || undefined;
    candidate.rejectedByName = String(actor.staffName || '').trim();
    candidate.stage = 'rejected';
    processResult = 'rejected';
  } else if (action === 'shortlist' || decisionKey === 'shortlist_interview') {
    candidate.stage = 'interview';
    if (!candidate.interview) candidate.interview = {};
    if (!candidate.interview.mode) candidate.interview.mode = 'online';
    processResult = 'shortlisted_interview';
  } else if (decisionKey === 'pooled') {
    candidate.stage = 'pooled';
    processResult = 'pooled';
  } else {
    // Request More Documents / other — stay in screening with form saved
    candidate.stage = 'screening';
    processResult = 'saved_pending_documents';
  }

  await candidate.save();

  const serialized = serializeCandidate(candidate);
  emitRecruitmentUpdated(clientId, serialized, 'updated');
  return {
    candidate: serialized,
    processResult,
    message:
      processResult === 'rejected'
        ? 'Screening saved — candidate rejected'
        : processResult === 'shortlisted_interview'
          ? 'Screening saved — candidate shortlisted for interview'
          : processResult === 'pooled'
            ? 'Screening saved — candidate added to reserve pool'
            : 'Screening saved',
  };
}

module.exports = {
  RECRUITMENT_WRITE_ROLES,
  RECRUITMENT_READ_ROLES,
  PENDING_SCREENING_VIEW_ROLES,
  COMPLETED_VIEW_ROLES,
  INTERVIEW_SCHEDULE_VIEW_ROLES,
  CANDIDATE_STAGES,
  COLLECTIONS,
  OPEN_STAGES,
  SHARED_ACROSS,
  roleAllowed,
  canAccessRecruitment,
  canWriteRecruitment,
  serializeCandidate,
  createCandidate,
  updateCandidate,
  listCandidates,
  listRecruitment,
  moveCandidateStage,
  scheduleInterview,
  listInterviewSchedule,
  recordInterviewOutcome,
  rejectCandidate,
  acceptCandidate,
  getRejectionReports,
  listAcceptedCandidates,
  saveScreening,
};
