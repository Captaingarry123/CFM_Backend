/**
 * STEP 9 — Onboarding & Joining Formalities (Phase 1)
 *
 * Write: Crewing Coordinator, Officer, HR Director
 * Read:  + Crew Superintendent, Master
 *
 * Collections: Onboarding, Checklist, CrewChange, Document (refs)
 * Base endpoint: GET/POST/PUT /api/onboarding
 * No separate approval chain.
 */

const mongoose = require('mongoose');
const Onboarding = require('../models/Onboarding');
const {
  ONBOARDING_STATUSES,
  ONBOARDING_DIRECTIONS,
  PENDING_ONBOARDING_STATUSES,
} = require('../models/Onboarding');
const Checklist = require('../models/Checklist');
const Crew = require('../models/Crew');
const CrewChange = require('../models/CrewChange');
const Document = require('../models/Document');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');

/** Coordinator / Officer / HR Director */
const ONBOARDING_WRITE_ROLES = [
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.HR_DIRECTOR,
];

/** Writers + Crew Superintendent + Master */
const ONBOARDING_READ_ROLES = [
  ...ONBOARDING_WRITE_ROLES,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.MASTER,
];

const DEFAULT_DOCUMENTS = [
  { key: 'coc', label: 'COC copy', required: true },
  { key: 'medical', label: 'Medical certificate', required: true },
  { key: 'flag_endorsements', label: 'Flag endorsements', required: true },
  { key: 'passport', label: 'Passport copy', required: true },
  { key: 'stcw', label: 'STCW certificates', required: true },
  { key: 'visa', label: 'Visa', required: false },
  { key: 'allotment_form', label: 'Allotment form', required: true },
  { key: 'employment_contract', label: 'Employment contract', required: true },
  { key: 'pre_joining_medical', label: 'Pre-joining Medical', required: true },
  { key: 'drug_alcohol', label: 'Drug & alcohol test results', required: true },
];

const DEFAULT_CHECKLIST = [
  { key: 'document_verification', label: 'Document verification', required: true, requiresDocument: true, documentKey: 'passport' },
  { key: 'kit_preparation', label: 'Kit preparation', required: true },
  { key: 'sign_on_procedures', label: 'Sign-on procedures', required: true },
  { key: 'pi_club_notification', label: 'P&I club notification', required: true },
  { key: 'joining_pack_complete', label: 'Joining pack complete', required: true },
];

const LEAVING_CHECKLIST = [
  { key: 'sign_off_procedures', label: 'Sign-off procedures', required: true },
  { key: 'document_return', label: 'Document return', required: true, requiresDocument: true, documentKey: 'passport' },
  { key: 'eos_settlement', label: 'EOS settlement', required: true },
  { key: 'repatriation', label: 'Repatriation coordination', required: true },
];

const PROTECTED_BODY_KEYS = [
  'onboardingId',
  'status',
  'createdBy',
  'createdByName',
  'verified',
  'verifiedBy',
  'verifiedByName',
  'completedBy',
  'completedAt',
  'arrivalConfirmed',
  'arrivalConfirmedBy',
  'arrivalConfirmedByName',
  'arrivalConfirmedAt',
  'departureConfirmed',
  'departureConfirmedBy',
  'departureConfirmedAt',
  'officerVerified',
  'officerVerifiedBy',
  'officerVerifiedAt',
  'createdAt',
  'updatedAt',
];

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

function crewDisplayName(crew) {
  if (!crew) return '';
  if (crew.fullName) return String(crew.fullName).trim();
  const parts = [crew.firstName, crew.lastName].filter(Boolean);
  return parts.join(' ').trim() || '';
}

function buildDefaultDocuments() {
  return DEFAULT_DOCUMENTS.map((d) => ({
    key: d.key,
    label: d.label,
    required: d.required !== false,
    status: 'missing',
    documentId: null,
    fileName: '',
    fileUrl: '',
    notes: '',
  }));
}

function checklistTemplate(direction) {
  return direction === 'LEAVING' ? LEAVING_CHECKLIST : DEFAULT_CHECKLIST;
}

function buildDefaultChecklistItems(direction = 'JOINING') {
  return checklistTemplate(direction).map((c) => ({
    key: c.key,
    label: c.label,
    required: c.required !== false,
    completed: false,
    notes: '',
    documentId: null,
    documentKey: c.documentKey || '',
    requiresDocument: !!c.requiresDocument,
    documentVerified: false,
    verificationState: 'pending',
  }));
}

function normalizeDirection(value) {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'JOIN' || raw === 'JOINING') return 'JOINING';
  if (raw === 'LEAVE' || raw === 'LEAVING' || raw === 'OFFBOARDING') return 'LEAVING';
  return raw;
}

function summarizeChecklist(items = []) {
  const list = Array.isArray(items) ? items : [];
  const completedCount = list.filter((i) => i.completed).length;
  const totalCount = list.length;
  const allRequiredComplete = list
    .filter((i) => i.required !== false)
    .every((i) => i.completed);
  return { completedCount, totalCount, allRequiredComplete };
}

function serializeCrewChange(cc) {
  if (!cc) return null;
  const c = cc.toObject ? cc.toObject() : cc;
  return {
    _id: c._id,
    id: String(c._id),
    referenceCode: c.referenceCode || '',
    changeType: c.changeType || '',
    port: c.port || '',
    targetDate: c.targetDate || null,
    status: c.status || '',
    vessel: c.vessel || null,
    onSigners: Array.isArray(c.onSigners) ? c.onSigners : [],
    offSigners: Array.isArray(c.offSigners) ? c.offSigners : [],
    notes: c.notes || '',
  };
}

function serializeChecklist(doc) {
  if (!doc) return null;
  const c = doc.toObject ? doc.toObject() : doc;
  const items = Array.isArray(c.items) ? c.items : [];
  const summary = summarizeChecklist(items);
  return {
    _id: c._id,
    id: String(c._id),
    onboarding: c.onboarding,
    items: items.map((i) => ({
      _id: i._id,
      key: i.key,
      label: i.label,
      required: i.required !== false,
      completed: !!i.completed,
      completedAt: i.completedAt || null,
      completedBy: i.completedBy || null,
      completedByName: i.completedByName || '',
      notes: i.notes || '',
      documentId: i.documentId || null,
      documentKey: i.documentKey || '',
      requiresDocument: !!i.requiresDocument,
      documentVerified: !!i.documentVerified,
      verificationState: i.verificationState || 'pending',
      verifiedBy: i.verifiedBy || null,
      verifiedByName: i.verifiedByName || '',
      verifiedAt: i.verifiedAt || null,
    })),
    ...summary,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

function serializeDocumentMeta(d) {
  if (!d) return null;
  return {
    _id: d._id,
    id: String(d._id),
    key: d.key,
    label: d.label,
    required: d.required !== false,
    status: d.status || 'missing',
    documentId: d.documentId || null,
    fileName: d.fileName || '',
    fileUrl: d.fileUrl || '',
    verifiedAt: d.verifiedAt || null,
    verifiedBy: d.verifiedBy || null,
    verifiedByName: d.verifiedByName || '',
    notes: d.notes || '',
  };
}

function serializeOnboarding(doc, extras = {}) {
  if (!doc) return null;
  const o = doc.toObject ? doc.toObject() : doc;
  return {
    _id: o._id,
    id: String(o._id),
    onboardingId: String(o._id),
    client: o.client,
    crew: o.crew,
    crewMemberId: o.crew ? String(o.crew) : '',
    crewName: o.crewName || '',
    crewRank: o.crewRank || '',
    vessel: o.vessel || null,
    vesselName: o.vesselName || '',
    crewChange: o.crewChange || null,
    crewChangeId: o.crewChange ? String(o.crewChange) : '',
    direction: o.direction || 'JOINING',
    joinDate: o.joinDate || null,
    port: o.port || '',
    status: o.status || 'not_started',
    officerVerified: !!o.officerVerified,
    officerVerifiedBy: o.officerVerifiedBy || null,
    officerVerifiedByName: o.officerVerifiedByName || '',
    officerVerifiedAt: o.officerVerifiedAt || null,
    arrivalConfirmed: !!o.arrivalConfirmed,
    arrivalConfirmedBy: o.arrivalConfirmedBy || null,
    arrivalConfirmedByName: o.arrivalConfirmedByName || '',
    arrivalConfirmedAt: o.arrivalConfirmedAt || null,
    departureConfirmed: !!o.departureConfirmed,
    departureConfirmedBy: o.departureConfirmedBy || null,
    departureConfirmedByName: o.departureConfirmedByName || '',
    departureConfirmedAt: o.departureConfirmedAt || null,
    crewChangeBlocked: o.status !== 'completed' && o.status !== 'cancelled',
    notes: o.notes || '',
    documents: Array.isArray(o.documents)
      ? o.documents.map(serializeDocumentMeta)
      : [],
    checklist: extras.checklist !== undefined
      ? extras.checklist
      : (o.checklist || null),
    crewChangeDetail: extras.crewChangeDetail !== undefined
      ? extras.crewChangeDetail
      : undefined,
    crewDetail: extras.crewDetail !== undefined ? extras.crewDetail : undefined,
    completedAt: o.completedAt || null,
    createdBy: o.createdBy || null,
    createdByName: o.createdByName || '',
    updatedBy: o.updatedBy || null,
    updatedByName: o.updatedByName || '',
    actedBy: o.actedBy || null,
    actedByName: o.actedByName || '',
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

async function resolveCrewChangeForCrew(clientId, crewId, vesselId) {
  const crewOid = oid(crewId);
  const filter = {
    client: oid(clientId),
    status: { $in: ['draft', 'pending_approval', 'approved'] },
    $or: [
      { 'onSigners.crew': crewOid },
      ...(vesselId ? [{ vessel: oid(vesselId) }] : []),
    ],
  };
  return CrewChange.findOne(filter).sort({ updatedAt: -1 }).lean();
}

/**
 * GET list — Joining Formalities base view
 */
function masterVesselId(actor = {}) {
  if (actor.userType !== 'vessel' && actor.role !== ROLES.MASTER) return null;
  return oid(actor.vesselId) || null;
}

function applyVesselScope(filter, query, actor = {}) {
  const bound = masterVesselId(actor);
  if (bound) {
    filter.vessel = bound;
    return;
  }
  if (query.vesselId && oid(query.vesselId)) {
    filter.vessel = oid(query.vesselId);
  }
}

async function listOnboarding(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const filter = { client: clientOid };
  if (query.status) {
    const s = String(query.status).trim().toLowerCase();
    if (s === 'pending') filter.status = { $in: PENDING_ONBOARDING_STATUSES };
    else if (s === 'completed') filter.status = 'completed';
    else if (ONBOARDING_STATUSES.includes(s)) filter.status = s;
  }
  const crewFilter = query.crewMemberId || query.crewId;
  if (crewFilter && oid(crewFilter)) filter.crew = oid(crewFilter);
  if (query.crewChangeId && oid(query.crewChangeId)) filter.crewChange = oid(query.crewChangeId);
  if (query.onboardingId && oid(query.onboardingId)) filter._id = oid(query.onboardingId);
  if (query.direction) {
    const direction = normalizeDirection(query.direction);
    if (!ONBOARDING_DIRECTIONS.includes(direction)) {
      throw httpError('direction must be JOINING or LEAVING', 400);
    }
    filter.direction = direction;
  }
  if (query.q) {
    const q = String(query.q).trim();
    if (oid(q)) {
      filter.$or = [{ _id: oid(q) }, { crew: oid(q) }, { crewChange: oid(q) }];
    } else if (q) {
      filter.crewName = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
  }
  applyVesselScope(filter, query, actor);

  const [rows, total] = await Promise.all([
    Onboarding.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit),
    Onboarding.countDocuments(filter),
  ]);

  const checklistIds = rows.map((r) => r.checklist).filter(Boolean);
  const checklists = checklistIds.length
    ? await Checklist.find({ _id: { $in: checklistIds } })
    : [];
  const checklistById = new Map(checklists.map((c) => [String(c._id), c]));

  const data = rows.map((row) => {
    const cl = row.checklist ? checklistById.get(String(row.checklist)) : null;
    return serializeOnboarding(row, {
      checklist: cl ? serializeChecklist(cl) : null,
    });
  });

  return {
    ok: true,
    data,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/**
 * GET one — selected crew member joining information
 */
async function getOnboardingById(clientId, onboardingId, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(onboardingId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid onboarding id', 400);

  const scoped = { _id: id, client: clientOid };
  const boundVessel = masterVesselId(actor);
  if (boundVessel) scoped.vessel = boundVessel;
  const row = await Onboarding.findOne(scoped);
  if (!row) throw httpError('Onboarding record not found', 404);

  const [checklist, crew, crewChange] = await Promise.all([
    row.checklist
      ? Checklist.findById(row.checklist)
      : Checklist.findOne({ onboarding: row._id }),
    Crew.findById(row.crew).select(
      'fullName firstName lastName rank nationality email phone operationalStatus assignmentStatus currentVessel documents status'
    ),
    row.crewChange
      ? CrewChange.findById(row.crewChange)
      : resolveCrewChangeForCrew(clientOid, row.crew, row.vessel),
  ]);

  let crewDetail = null;
  if (crew) {
    const c = crew.toObject ? crew.toObject() : crew;
    crewDetail = {
      _id: c._id,
      id: String(c._id),
      fullName: crewDisplayName(c),
      rank: c.rank || '',
      nationality: c.nationality || '',
      email: c.email || '',
      phone: c.phone || '',
      operationalStatus: c.operationalStatus || '',
      assignmentStatus: c.assignmentStatus || '',
      currentVessel: c.currentVessel || null,
      documentKeys: c.documents ? Object.keys(c.documents).filter((k) => c.documents[k]) : [],
    };
  }

  return {
    ok: true,
    data: serializeOnboarding(row, {
      checklist: checklist ? serializeChecklist(checklist) : null,
      crewChangeDetail: serializeCrewChange(crewChange),
      crewDetail,
    }),
  };
}

/**
 * Create onboarding for a crew member (no duplicate active record)
 */
function stripProtected(body = {}) {
  const next = { ...body };
  PROTECTED_BODY_KEYS.forEach((key) => {
    delete next[key];
  });
  return next;
}

function signerCrewRef(signer) {
  const crew = signer?.crew;
  if (!crew) return '';
  if (typeof crew === 'object') return String(crew._id || crew.id || '');
  return String(crew);
}

function personKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function signerNameMatchesCrew(signer, crew) {
  const raw = personKey(signer?.name || signer?.crewName);
  const full = personKey(crewDisplayName(crew));
  if (!raw || !full || raw.length < 4 || full.length < 4) return false;
  return raw === full || raw.includes(full) || full.includes(raw);
}

function signersForDirection(crewChange, direction) {
  const primary = direction === 'LEAVING' ? crewChange.offSigners : crewChange.onSigners;
  const other = direction === 'LEAVING' ? crewChange.onSigners : crewChange.offSigners;
  if (Array.isArray(primary) && primary.length) {
    return { signers: primary, field: direction === 'LEAVING' ? 'offSigners' : 'onSigners' };
  }
  return {
    signers: Array.isArray(other) ? other : [],
    field: direction === 'LEAVING' ? 'onSigners' : 'offSigners',
  };
}

async function crewBelongsToChange(crewChange, crew, direction) {
  const crewId = String(crew?._id || '');
  const { signers, field } = signersForDirection(crewChange, direction);
  for (const signer of signers) {
    const id = signerCrewRef(signer);
    if (id && id === crewId) return true;
  }
  const named = signers.find((signer) => !signerCrewRef(signer) && signerNameMatchesCrew(signer, crew));
  if (!named) return false;
  named.crew = crew._id;
  crewChange.markModified(field);
  await crewChange.save();
  return true;
}

async function createOnboarding(clientId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const input = stripProtected(body);

  const crewId = oid(input.crewMemberId || input.crewId || input.crew);
  if (!crewId) throw httpError('crewMemberId is required', 400);

  const crewChangeId = oid(input.crewChangeId || input.crewChange);
  if (!crewChangeId) throw httpError('crewChangeId is required', 400);

  const direction = normalizeDirection(input.direction);
  if (!direction) throw httpError('direction is required', 400);
  if (!ONBOARDING_DIRECTIONS.includes(direction)) {
    throw httpError('direction must be JOINING or LEAVING', 400);
  }

  const checklistInput = input.checklist || input.checklistItems;
  if (!Array.isArray(checklistInput)) throw httpError('checklist is required', 400);

  const crew = await Crew.findById(crewId);
  const inClient = crew && (
    String(crew.client || '') === String(clientOid)
    || (crew.clientShortlists || []).some((id) => String(id) === String(clientOid))
  );
  if (!inClient) throw httpError('Crew member not found', 400);

  const crewChange = await CrewChange.findOne({ _id: crewChangeId, client: clientOid });
  if (!crewChange) throw httpError('Crew change not found', 400);
  if (['completed', 'cancelled', 'rejected'].includes(crewChange.status)) {
    throw httpError('Crew change is not open for onboarding', 400);
  }
  const belongs = await crewBelongsToChange(crewChange, crew, direction);
  if (!belongs) {
    const { signers } = signersForDirection(crewChange, direction);
    const listed = signers.map((s) => s.name).filter(Boolean).join(', ') || 'none listed';
    const side = direction === 'LEAVING' ? 'sign-off' : 'sign-on';
    throw httpError(
      `This crew member is not a ${side} on the selected crew change (${listed}). Choose the crew member listed on that crew change.`,
      400
    );
  }

  const existing = await Onboarding.findOne({
    client: clientOid,
    crew: crewId,
    crewChange: crewChangeId,
    direction,
    status: { $in: PENDING_ONBOARDING_STATUSES },
  });
  if (existing) {
    const err = httpError('An active onboarding record already exists for this crew change', 409);
    err.existingId = String(existing._id);
    throw err;
  }

  const vesselId = crewChange.vessel;
  let vesselName = '';
  if (vesselId) {
    const v = await Vessel.findById(vesselId).select('name');
    vesselName = v?.name || '';
  }

  let port = String(input.port || crewChange.port || '').trim();
  let joinDate = input.joinDate ? new Date(input.joinDate) : undefined;
  if (joinDate && Number.isNaN(joinDate.getTime())) joinDate = undefined;
  if (!joinDate && crewChange.targetDate) joinDate = new Date(crewChange.targetDate);

  const docsInput = Array.isArray(input.documents) && input.documents.length
    ? input.documents
    : buildDefaultDocuments();

  const onboarding = await Onboarding.create({
    client: clientOid,
    crew: crewId,
    crewName: String(input.crewName || crewDisplayName(crew)).trim(),
    crewRank: String(input.crewRank || input.rank || crew.rank || '').trim(),
    vessel: vesselId,
    vesselName,
    crewChange: crewChangeId,
    direction,
    joinDate: joinDate || undefined,
    port,
    status: 'not_started',
    notes: String(input.notes || '').trim(),
    documents: docsInput.map((d) => ({
      key: String(d.key || '').trim(),
      label: String(d.label || d.key || '').trim(),
      required: d.required !== false,
      status: 'missing',
      documentId: null,
      fileName: '',
      fileUrl: '',
      notes: String(d.notes || '').trim(),
    })).filter((d) => d.key),
    createdBy: oid(actor.staffId),
    createdByName: String(actor.staffName || '').trim(),
    updatedBy: oid(actor.staffId),
    updatedByName: String(actor.staffName || '').trim(),
    actedBy: oid(actor.staffId),
    actedByName: String(actor.staffName || '').trim(),
  });

  const supplied = checklistInput
    .map((c) => ({
      key: String(c.key || c.item || '').trim(),
      label: String(c.label || c.name || c.key || '').trim(),
      required: c.required !== false,
      completed: false,
      notes: '',
      documentId: null,
      documentKey: String(c.documentKey || '').trim(),
      requiresDocument: !!(c.requiresDocument || c.documentKey),
      documentVerified: false,
      verificationState: 'pending',
    }))
    .filter((c) => c.key);
  const checklistItems = supplied.length
    ? supplied
    : buildDefaultChecklistItems(direction);

  const summary = summarizeChecklist(checklistItems);
  const checklist = await Checklist.create({
    client: clientOid,
    onboarding: onboarding._id,
    items: checklistItems,
    ...summary,
  });

  onboarding.checklist = checklist._id;
  await onboarding.save();
  publishOnboarding('onboarding:created', onboarding);

  return {
    ok: true,
    message: 'Onboarding / joining formalities created',
    data: serializeOnboarding(onboarding, {
      checklist: serializeChecklist(checklist),
    }),
  };
}

function applyDocumentUpdates(existingDocs, updates) {
  if (!Array.isArray(updates)) return existingDocs;
  const byKey = new Map(existingDocs.map((d) => [d.key, d]));

  for (const u of updates) {
    const key = String(u.key || u._id || '').trim();
    if (!key) continue;
    let doc = byKey.get(key);
    if (!doc && mongoose.Types.ObjectId.isValid(key)) {
      doc = existingDocs.find((d) => String(d._id) === key);
    }
    if (!doc) {
      if (u.label || u.key) {
        const created = {
          key: String(u.key || key).trim(),
          label: String(u.label || u.key || key).trim(),
          required: u.required !== false,
          status: 'missing',
          documentId: null,
          fileName: '',
          fileUrl: '',
          notes: '',
        };
        existingDocs.push(created);
        byKey.set(created.key, created);
        doc = created;
      } else {
        continue;
      }
    }

    if (u.label != null) doc.label = String(u.label).trim();
    if (u.required != null) doc.required = !!u.required;
    if (u.notes != null) doc.notes = String(u.notes).trim();
    if (u.fileName != null) doc.fileName = String(u.fileName).trim();
    if (u.fileUrl != null) doc.fileUrl = String(u.fileUrl).trim();
    if (u.documentId != null) doc.documentId = oid(u.documentId);

    if (u.status != null && String(u.status).trim().toLowerCase() === 'missing') {
      doc.status = 'missing';
      doc.documentId = null;
      doc.verifiedAt = undefined;
      doc.verifiedBy = undefined;
      doc.verifiedByName = '';
    }
  }

  return existingDocs;
}

function applyChecklistUpdates(items, updates, actor = {}) {
  if (!Array.isArray(updates)) return items;
  const byKey = new Map(items.map((i) => [i.key, i]));

  for (const u of updates) {
    const key = String(u.key || u._id || '').trim();
    if (!key) continue;
    let item = byKey.get(key);
    if (!item && mongoose.Types.ObjectId.isValid(key)) {
      item = items.find((i) => String(i._id) === key);
    }
    if (!item) continue;

    if (u.notes != null) item.notes = String(u.notes).trim();
    if (u.documentId != null) item.documentId = oid(u.documentId);
    if (u.documentVerified != null) item.documentVerified = !!u.documentVerified;

    const markComplete = u.completed === true || u.complete === true;
    const markIncomplete = u.completed === false;
    const documentBlocked = markComplete && item.requiresDocument && !item.documentVerified;

    if (markComplete && !item.completed && !documentBlocked) {
      item.completed = true;
      item.completedAt = new Date();
      item.completedBy = oid(actor.staffId);
      item.completedByName = String(actor.staffName || '').trim();
    } else if (markIncomplete || documentBlocked) {
      item.completed = false;
      item.completedAt = undefined;
      item.completedBy = undefined;
      item.completedByName = '';
    }
  }

  return items;
}

function documentMatchesKey(doc, key) {
  const needle = String(key || '').toLowerCase();
  if (!needle) return true;
  const hay = `${doc.category || ''} ${doc.title || ''} ${doc.documentCode || ''}`.toLowerCase();
  return hay.includes(needle.replace(/_/g, ' ')) || hay.includes(needle);
}

function documentIsValid(doc, crewId) {
  if (!doc) return false;
  if (doc.entityId && String(doc.entityId) !== String(crewId)) return false;
  const approved = doc.verified === true || ['approved', 'completed'].includes(doc.status);
  return approved;
}

async function findValidDocument(clientOid, crewId, key, documentId) {
  if (documentId) {
    const direct = await Document.findOne({ _id: documentId, client: clientOid });
    if (direct && documentIsValid(direct, crewId) && documentMatchesKey(direct, key)) return direct;
  }
  if (!key) return null;
  const rows = await Document.find({
    client: clientOid,
    entityId: String(crewId),
    $or: [{ verified: true }, { status: { $in: ['approved', 'completed'] } }],
  }).limit(40);
  return rows.find((row) => documentMatchesKey(row, key)) || null;
}

async function reconcileDocuments(row, actor = {}) {
  const docs = row.documents || [];
  for (const slot of docs) {
    const match = await findValidDocument(row.client, row.crew, slot.key, slot.documentId);
    if (!match) {
      if (slot.status === 'verified') slot.status = 'missing';
      slot.verifiedAt = undefined;
      slot.verifiedBy = undefined;
      slot.verifiedByName = '';
      continue;
    }
    slot.documentId = match._id;
    slot.fileName = match.fileName || match.title || '';
    slot.fileUrl = match.fileUrl || '';
    slot.status = 'verified';
    slot.verifiedAt = match.verifiedAt || new Date();
    slot.verifiedBy = match.verifiedBy || oid(actor.staffId);
    slot.verifiedByName = match.verifiedByName || String(actor.staffName || '').trim();
  }
}

async function syncChecklistDocuments(checklist, row) {
  const byKey = new Map((row.documents || []).map((d) => [d.key, d]));
  for (const item of checklist.items || []) {
    if (!item.requiresDocument) continue;
    const key = item.documentKey || item.key;
    const slot = byKey.get(key);
    const valid = slot && slot.status === 'verified' && slot.documentId;
    item.documentVerified = !!valid;
    item.documentId = valid ? slot.documentId : null;
    if (!valid && item.completed) {
      item.completed = false;
      item.completedAt = undefined;
      item.completedBy = undefined;
      item.completedByName = '';
    }
  }
}

function masterConfirmedFor(row) {
  return row.direction === 'LEAVING' ? !!row.departureConfirmed : !!row.arrivalConfirmed;
}

function applyDerivedStatus(row, checklist) {
  if (row.status === 'cancelled') return;
  const summary = summarizeChecklist(checklist?.items || []);
  const requiredDocs = (row.documents || []).filter((d) => d.required !== false);
  const docsOk = requiredDocs.every((d) => d.status === 'verified' && d.documentId);
  const checklistOk = summary.allRequiredComplete;
  const officerOk = !!row.officerVerified;
  const masterOk = masterConfirmedFor(row);
  if (checklistOk && docsOk && officerOk && masterOk) {
    row.status = 'completed';
    row.completedAt = row.completedAt || new Date();
    return;
  }
  if (row.status === 'completed') {
    row.completedAt = undefined;
  }
  if (checklistOk && docsOk) {
    row.status = 'pending_verification';
    return;
  }
  const started = (checklist?.items || []).some((i) => i.completed)
    || (row.documents || []).some((d) => d.status === 'verified');
  row.status = started || row.status === 'in_progress' || row.status === 'pending_verification'
    ? 'in_progress'
    : (row.status === 'pending' ? 'pending' : 'not_started');
}

function publishOnboarding(event, row) {
  try {
    const { emitOnboardingEvent } = require('./socketService');
    emitOnboardingEvent(event, {
      clientId: String(row.client),
      vesselId: row.vessel ? String(row.vessel) : '',
      onboardingId: String(row._id),
      crewMemberId: row.crew ? String(row.crew) : '',
      crewChangeId: row.crewChange ? String(row.crewChange) : '',
      direction: row.direction || 'JOINING',
      status: row.status,
      arrivalConfirmed: !!row.arrivalConfirmed,
      departureConfirmed: !!row.departureConfirmed,
      officerVerified: !!row.officerVerified,
    });
  } catch (err) {
    console.warn('[onboarding] socket emit failed:', err.message);
  }
}

/**
 * Update / save joining formalities (checklist + documents)
 * Does NOT create a duplicate record — updates the same backend record.
 */
async function updateOnboarding(clientId, onboardingId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(onboardingId || body.id || body.onboardingId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Onboarding id is required', 400);

  const updateScope = { _id: id, client: clientOid };
  const bound = masterVesselId(actor);
  if (bound) updateScope.vessel = bound;
  const row = await Onboarding.findOne(updateScope);
  if (!row) throw httpError('Onboarding record not found', 404);
  if (row.status === 'completed' || row.status === 'cancelled') {
    throw httpError('Completed onboarding records are read-only', 400);
  }
  body = stripProtected(body);

  if (body.port != null) row.port = String(body.port).trim();
  if (body.notes != null) row.notes = String(body.notes).trim();
  if (body.crewName != null) row.crewName = String(body.crewName).trim();
  if (body.crewRank != null || body.rank != null) {
    row.crewRank = String(body.crewRank || body.rank || '').trim();
  }
  if (body.joinDate != null && body.joinDate !== '') {
    const d = new Date(body.joinDate);
    if (!Number.isNaN(d.getTime())) row.joinDate = d;
  }

  if (Array.isArray(body.documents)) {
    row.documents = applyDocumentUpdates(row.documents || [], body.documents);
  }
  await reconcileDocuments(row, actor);

  let checklist = row.checklist
    ? await Checklist.findById(row.checklist)
    : await Checklist.findOne({ onboarding: row._id });

  if (!checklist) {
    const items = buildDefaultChecklistItems();
    const summary = summarizeChecklist(items);
    checklist = await Checklist.create({
      client: clientOid,
      onboarding: row._id,
      items,
      ...summary,
    });
    row.checklist = checklist._id;
  }

  await syncChecklistDocuments(checklist, row);
  const checklistUpdates = body.checklistItems || body.checklist?.items || (Array.isArray(body.checklist) ? body.checklist : null);
  if (Array.isArray(checklistUpdates)) {
    checklist.items = applyChecklistUpdates(checklist.items || [], checklistUpdates, actor);
  }
  Object.assign(checklist, summarizeChecklist(checklist.items));
  await checklist.save();
  applyDerivedStatus(row, checklist);

  row.updatedBy = oid(actor.staffId);
  row.updatedByName = String(actor.staffName || '').trim();
  row.actedBy = oid(actor.staffId);
  row.actedByName = String(actor.staffName || '').trim();
  await row.save();
  publishOnboarding('onboarding:updated', row);

  const freshChecklist = await Checklist.findById(checklist._id);
  return {
    ok: true,
    message: 'Onboarding / joining formalities saved',
    data: serializeOnboarding(row, {
      checklist: serializeChecklist(freshChecklist),
    }),
  };
}

const OFFICER_VERIFY_ROLES = [ROLES.CREWING_OFFICER, ROLES.SENIOR_CREWING_OFFICER];

async function verifyOnboarding(clientId, onboardingId, actor = {}) {
  if (!roleAllowed(actor.role, OFFICER_VERIFY_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only a Crewing Officer can verify onboarding', 403);
  }
  const result = await getOnboardingById(clientId, onboardingId, actor);
  const row = await Onboarding.findById(result.data.id);
  if (!row || row.status === 'cancelled') throw httpError('Onboarding record not found', 404);
  const checklist = row.checklist ? await Checklist.findById(row.checklist) : null;
  if (!checklist) throw httpError('Checklist is missing', 400);
  await reconcileDocuments(row, actor);
  await syncChecklistDocuments(checklist, row);
  const summary = summarizeChecklist(checklist.items);
  if (!summary.allRequiredComplete) {
    throw httpError('Required checklist items are still incomplete', 400);
  }
  const requiredDocs = (row.documents || []).filter((d) => d.required !== false);
  if (!requiredDocs.every((d) => d.status === 'verified')) {
    throw httpError('Required documents are not valid', 400);
  }
  row.officerVerified = true;
  row.officerVerifiedBy = oid(actor.staffId);
  row.officerVerifiedByName = String(actor.staffName || '').trim();
  row.officerVerifiedAt = new Date();
  for (const item of checklist.items) {
    if (item.required === false || !item.completed) continue;
    item.verificationState = 'verified';
    item.verifiedBy = oid(actor.staffId);
    item.verifiedByName = String(actor.staffName || '').trim();
    item.verifiedAt = new Date();
  }
  await checklist.save();
  applyDerivedStatus(row, checklist);
  row.updatedBy = oid(actor.staffId);
  row.updatedByName = String(actor.staffName || '').trim();
  row.actedBy = oid(actor.staffId);
  row.actedByName = String(actor.staffName || '').trim();
  await row.save();
  publishOnboarding('onboarding:verified', row);
  return {
    ok: true,
    data: serializeOnboarding(row, { checklist: serializeChecklist(checklist) }),
  };
}

async function confirmMasterMovement(clientId, onboardingId, actor = {}) {
  if (actor.userType !== 'vessel') {
    throw httpError('Only the vessel Master can confirm arrival or departure', 403);
  }
  const vesselId = oid(actor.vesselId);
  if (!vesselId) throw httpError('Master vessel scope is required', 403);
  const row = await Onboarding.findOne({ _id: oid(onboardingId), client: oid(clientId), vessel: vesselId });
  if (!row) throw httpError('Onboarding record not found', 404);
  const checklist = row.checklist ? await Checklist.findById(row.checklist) : null;
  const now = new Date();
  if (row.direction === 'LEAVING') {
    row.departureConfirmed = true;
    row.departureConfirmedBy = oid(actor.userId);
    row.departureConfirmedByName = String(actor.staffName || 'Master').trim();
    row.departureConfirmedAt = now;
  } else {
    row.arrivalConfirmed = true;
    row.arrivalConfirmedBy = oid(actor.userId);
    row.arrivalConfirmedByName = String(actor.staffName || 'Master').trim();
    row.arrivalConfirmedAt = now;
  }
  applyDerivedStatus(row, checklist);
  await row.save();
  publishOnboarding(
    row.direction === 'LEAVING' ? 'onboarding:departure:confirmed' : 'onboarding:arrival:confirmed',
    row
  );
  if (row.status === 'completed') publishOnboarding('onboarding:completed', row);
  return {
    ok: true,
    data: serializeOnboarding(row, { checklist: checklist ? serializeChecklist(checklist) : null }),
  };
}

async function assertCrewChangeOnboardingReady(crewChange) {
  if (!crewChange) return;
  const open = await Onboarding.find({
    client: crewChange.client,
    crewChange: crewChange._id,
    status: { $nin: ['completed', 'cancelled'] },
  }).select('_id status direction crewName');
  if (!open.length) return;
  const err = httpError(
    'Crew change remains incomplete until mandatory onboarding is completed',
    409
  );
  err.code = 'ONBOARDING_BLOCKED';
  throw err;
}

/**
 * Mark a single checklist item complete (convenience)
 */
async function completeChecklistItem(clientId, onboardingId, itemKey, actor = {}, notes = '') {
  return updateOnboarding(
    clientId,
    onboardingId,
    {
      checklistItems: [
        {
          key: itemKey,
          completed: true,
          notes: notes || undefined,
        },
      ],
    },
    actor
  );
}

module.exports = {
  ONBOARDING_WRITE_ROLES,
  ONBOARDING_READ_ROLES,
  DEFAULT_DOCUMENTS,
  DEFAULT_CHECKLIST,
  roleAllowed,
  listOnboarding,
  getOnboardingById,
  createOnboarding,
  updateOnboarding,
  completeChecklistItem,
  verifyOnboarding,
  confirmMasterMovement,
  assertCrewChangeOnboardingReady,
  OFFICER_VERIFY_ROLES,
  ONBOARDING_DIRECTIONS,
  PENDING_ONBOARDING_STATUSES,
};
