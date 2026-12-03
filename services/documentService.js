/**
 * F10 — Documents & S3 Storage (Phase 1)
 *
 * Collection: Document (source: 'registry')
 * Record id: documentId (DOC-YYYY-NNNN)
 *
 * Create: Crewing Coordinator
 * Approval: document_verification → Crewing Coordinator
 * Pending queue: Crewing Officer
 * Completed: crewing office, and the owner of the linked vessel
 */

const mongoose = require('mongoose');
const Document = require('../models/Document');
const { ROLES } = require('../config/roles');
const { isCrewingOffice } = require('../utils/crewChangeRoles');

const DOCUMENT_READ_ROLES = [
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

const DOCUMENT_WRITE_ROLES = [ROLES.CREWING_COORDINATOR];

const CREWING_OFFICE_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canReadDocuments(role) {
  return roleAllowed(role, DOCUMENT_READ_ROLES);
}

function canWriteDocuments(role, userType) {
  if (userType === 'admin') return false;
  return roleAllowed(role, DOCUMENT_WRITE_ROLES);
}

function assertRead(actor = {}) {
  if (actor.userType === 'admin') return;
  if (canReadDocuments(actor.role) || actor.designationAllowsRead) return;
  throw httpError('Not authorized to view Documents', 403);
}

function assertWrite(actor = {}) {
  if (canWriteDocuments(actor.role, actor.userType) || actor.isCoordinator) return;
  throw httpError('Role not permitted for this action', 403);
}

function stripClientOwnedFields(body = {}) {
  const clean = { ...(body || {}) };
  delete clean.status;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.verified;
  delete clean.verifiedAt;
  delete clean.verifiedBy;
  delete clean.verifiedByName;
  delete clean.approval;
  delete clean.approvalId;
  delete clean.documentId;
  delete clean.documentCode;
  delete clean.id;
  delete clean._id;
  delete clean.source;
  delete clean.client;
  delete clean.uploadedBy;
  delete clean.uploadedByName;
  return clean;
}

function requiredText(value) {
  const text = String(value ?? '').trim();
  return text;
}

function isVesselEntity(entityType) {
  return String(entityType || '').trim().toLowerCase() === 'vessel';
}

function serializeDocument(doc, { includeHistory = false } = {}) {
  if (!doc) return null;
  const d = doc.toObject ? doc.toObject() : doc;
  const documentId = d.documentCode || String(d._id);
  const vesselId = d.vessel ? String(d.vessel._id || d.vessel) : null;
  const approvalId = d.approval ? String(d.approval._id || d.approval) : null;
  const row = {
    _id: d._id,
    id: documentId,
    documentId,
    fileName: d.fileName || '',
    mimeType: d.mimeType || d.fileType || '',
    category: d.category || '',
    entityType: d.entityType || '',
    entityId: d.entityId ? String(d.entityId) : '',
    sizeBytes: Number(d.sizeBytes ?? d.fileSize ?? 0),
    verified: Boolean(d.verified),
    status: d.status || 'draft',
    createdBy: d.createdBy || null,
    createdByName: d.createdByName || '',
    vesselId,
    approvalId,
    client: d.client || null,
    phase: 1,
    source: 'registry',
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
  if (includeHistory) {
    row.history = [{
      status: row.status,
      verified: row.verified,
      at: d.updatedAt || d.createdAt || null,
    }];
  }
  return row;
}

async function nextDocumentCode(clientId) {
  const year = new Date().getFullYear();
  const prefix = `DOC-${year}-`;
  const latest = await Document.findOne({
    client: clientId,
    documentCode: new RegExp(`^${prefix}`),
  })
    .sort({ documentCode: -1 })
    .select('documentCode')
    .lean();
  let seq = 1;
  if (latest?.documentCode) {
    const part = String(latest.documentCode).split('-').pop();
    const n = parseInt(part, 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function vesselBelongsToActor(actor, vesselId) {
  if (!vesselId) return false;
  const key = String(vesselId);
  return (actor.boundVesselIds || []).some((id) => String(id) === key);
}

function seesPendingQueue(actor = {}) {
  return actor.role === ROLES.CREWING_OFFICER;
}

function seesCompleted(actor = {}, doc) {
  if (actor.userType === 'admin') return true;
  if (roleAllowed(actor.role, CREWING_OFFICE_ROLES) || actor.isCrewingOffice || isCrewingOffice(actor.user || {})) {
    return true;
  }
  if (actor.staffId && doc.createdBy && String(doc.createdBy) === String(actor.staffId)) {
    return true;
  }
  const vesselId = doc.vessel ? String(doc.vessel._id || doc.vessel) : '';
  if (actor.isVesselBound && vesselBelongsToActor(actor, vesselId)) return true;
  if (actor.isVesselBound && isVesselEntity(doc.entityType) && vesselBelongsToActor(actor, doc.entityId)) {
    return true;
  }
  return false;
}

function applyVesselScope(filter, query, actor) {
  if (actor.isVesselBound) {
    const ids = (actor.boundVesselIds || []).map((id) => oid(id)).filter(Boolean);
    filter.vessel = { $in: ids };
    return;
  }
  const requested = String(query.vesselId || query.vessel || '').trim();
  if (requested && mongoose.Types.ObjectId.isValid(requested)) {
    filter.vessel = oid(requested);
  }
}

async function loadRegistryDocument(clientId, idOrCode) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const key = String(idOrCode || '').trim();
  if (!key) throw httpError('Invalid document id', 400);

  const base = { client: clientOid, source: 'registry' };
  if (mongoose.Types.ObjectId.isValid(key) && String(oid(key)) === key) {
    const byId = await Document.findOne({ ...base, _id: key });
    if (byId) return byId;
  }
  return Document.findOne({ ...base, documentCode: key });
}

async function listDocuments(clientId, query = {}, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const statusRaw = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;

  if (statusRaw === 'pending' && !seesPendingQueue(actor)) {
    return { ok: true, data: [] };
  }
  if ((statusRaw === 'completed' || statusRaw === 'approved') && !includeHistory && statusRaw === 'completed') {
    return { ok: true, data: [] };
  }

  const filter = { client: clientOid, source: 'registry' };
  if (statusRaw === 'pending') {
    filter.status = 'pending_approval';
  } else if (statusRaw === 'completed') {
    filter.status = { $in: ['approved', 'completed'] };
    filter.verified = true;
  } else if (statusRaw === 'pending_approval' || statusRaw === 'approved' || statusRaw === 'draft' || statusRaw === 'rejected') {
    filter.status = statusRaw;
  }

  applyVesselScope(filter, query, actor);

  const search = String(query.search || query.q || query.documentId || '').trim();
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(safe, 'i');
    filter.$or = [
      { fileName: regex },
      { documentCode: regex },
      { category: regex },
      { entityType: regex },
      { mimeType: regex },
      { createdByName: regex },
    ];
  }

  let rows = await Document.find(filter).sort({ createdAt: -1 }).limit(500);

  if (statusRaw === 'completed') {
    rows = rows.filter((row) => seesCompleted(actor, row));
  }

  return {
    ok: true,
    data: rows.map((row) => serializeDocument(row, { includeHistory })),
  };
}

async function getDocument(clientId, documentId, actor = {}) {
  assertRead(actor);
  const row = await loadRegistryDocument(clientId, documentId);
  if (!row) {
    const clientOid = oid(clientId);
    const key = String(documentId || '').trim();
    if (clientOid && mongoose.Types.ObjectId.isValid(key)) {
      const reportDoc = await Document.findOne({
        _id: key,
        client: clientOid,
        source: 'report',
      }).select('_id').lean();
      if (reportDoc) throw httpError('Not authorized to access this document', 403);
    }
    throw httpError('Document not found', 404);
  }
  if (actor.isVesselBound && !vesselBelongsToActor(actor, row.vessel)) {
    throw httpError('Document not found', 404);
  }
  return { ok: true, data: serializeDocument(row) };
}

async function createDocument(clientId, body = {}, actor = {}) {
  assertWrite(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const clean = stripClientOwnedFields(body);
  const fileName = requiredText(clean.fileName);
  const mimeType = requiredText(clean.mimeType);
  const category = requiredText(clean.category);
  const entityType = requiredText(clean.entityType);
  const entityId = requiredText(clean.entityId);

  if (!fileName) throw httpError('fileName is required', 400);
  if (!mimeType) throw httpError('mimeType is required', 400);
  if (!category) throw httpError('category is required', 400);
  if (!entityType) throw httpError('entityType is required', 400);
  if (!entityId) throw httpError('entityId is required', 400);

  let sizeBytes = 0;
  if (clean.sizeBytes !== undefined && clean.sizeBytes !== null && clean.sizeBytes !== '') {
    sizeBytes = Number(clean.sizeBytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
      throw httpError('sizeBytes must be a number', 400);
    }
  }

  let vesselId = oid(clean.vesselId || clean.vessel);
  if (!vesselId && isVesselEntity(entityType)) vesselId = oid(entityId);

  const createdBy = oid(actor.staffId);
  const fingerprint = {
    client: clientOid,
    source: 'registry',
    fileName,
    mimeType,
    category,
    entityType,
    entityId,
    createdBy,
    status: { $in: ['draft', 'pending_approval'] },
  };

  if (createdBy) {
    const recent = await Document.findOne(fingerprint).sort({ createdAt: -1 });
    if (recent && Date.now() - new Date(recent.createdAt).getTime() < DUPLICATE_WINDOW_MS) {
      return { ok: true, data: serializeDocument(recent), duplicate: true };
    }
  }

  const documentCode = await nextDocumentCode(clientOid);
  const doc = await Document.create({
    title: fileName.slice(0, 200),
    description: requiredText(clean.description).slice(0, 2000),
    category: category.slice(0, 80),
    tags: [],
    fileName,
    fileUrl: `registry://${documentCode}`,
    fileType: mimeType,
    mimeType,
    fileSize: sizeBytes,
    originalFileSize: sizeBytes,
    sizeBytes,
    compression: 'none',
    s3Key: '',
    source: 'registry',
    documentCode,
    entityType,
    entityId,
    client: clientOid,
    vessel: vesselId || undefined,
    createdBy: createdBy || undefined,
    createdByName: actor.staffName || '',
    uploadedByName: actor.staffName || '',
    status: 'draft',
    verified: false,
  });

  return { ok: true, data: serializeDocument(doc) };
}

async function submitDocument(clientId, documentId, actor = {}) {
  assertWrite(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const row = await loadRegistryDocument(clientId, documentId);
  if (!row) throw httpError('Document not found', 404);

  if (row.status === 'pending_approval' && row.approval) {
    const data = serializeDocument(row);
    data.approval = { _id: row.approval, id: String(row.approval) };
    return { ok: true, data, alreadySubmitted: true };
  }
  if (row.verified || row.status === 'approved') {
    throw httpError('Document is already verified', 400);
  }
  if (row.status !== 'draft') {
    throw httpError(`Cannot submit. Current status is "${row.status}"`, 400);
  }

  const {
    buildChainSteps,
    nextApprovalReferenceCode,
  } = require('./approvalService');
  const Approval = require('../models/Approval');
  const { notifyApprovalSubmitted } = require('./crewChangeNotificationService');

  const steps = buildChainSteps('document_verification');
  if (!steps.length) throw httpError('No approval chain configured for this type', 400);

  const referenceCode = await nextApprovalReferenceCode(clientOid);
  const approval = await Approval.create({
    client: clientOid,
    referenceCode,
    type: 'document_verification',
    relatedType: 'document_verification',
    relatedModel: 'Document',
    relatedId: row._id,
    vessel: row.vessel || undefined,
    title: `Document verification: ${row.fileName}`,
    description: [row.category, row.entityType, row.documentCode].filter(Boolean).join(' — '),
    requestedBy: actor.staffId || row.createdBy || null,
    requestedByName: actor.staffName || row.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
    submittedAt: new Date(),
  });

  const firstStep = steps[0];
  try {
    await notifyApprovalSubmitted(approval, clientOid, firstStep.roleKey);
  } catch (err) {
    console.warn('[documents] approval notify failed:', err?.message || err);
  }

  row.approval = approval._id;
  row.status = 'pending_approval';
  row.submittedAt = new Date();
  await row.save();

  const data = serializeDocument(row);
  data.status = 'pending_approval';
  data.approvalId = String(approval._id);
  data.approval = { _id: approval._id, id: String(approval._id) };
  return { ok: true, data };
}

async function applyDocumentVerificationApproved(approval, actor = {}) {
  if (!approval?.relatedId) return null;
  const row = await Document.findById(approval.relatedId);
  if (!row || row.source !== 'registry') return null;
  row.verified = true;
  row.status = 'approved';
  row.verifiedAt = new Date();
  row.verifiedBy = oid(actor.staffId) || oid(actor.userId);
  row.verifiedByName = actor.staffName || '';
  await row.save();
  return serializeDocument(row);
}

async function applyDocumentVerificationRejected(approval, comments = '') {
  if (!approval?.relatedId) return null;
  const row = await Document.findById(approval.relatedId);
  if (!row || row.source !== 'registry') return null;
  row.verified = false;
  row.status = 'rejected';
  if (comments) row.description = String(comments).slice(0, 2000);
  await row.save();
  return serializeDocument(row);
}

module.exports = {
  DOCUMENT_READ_ROLES,
  DOCUMENT_WRITE_ROLES,
  canReadDocuments,
  canWriteDocuments,
  stripClientOwnedFields,
  serializeDocument,
  listDocuments,
  getDocument,
  createDocument,
  submitDocument,
  applyDocumentVerificationApproved,
  applyDocumentVerificationRejected,
};
