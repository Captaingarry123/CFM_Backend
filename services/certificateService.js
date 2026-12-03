/**
 * STEP 23 — Certificates & Expiry (Phase 1)
 *
 * Shared Certificate collection. Dashboard / Critical / Expiring /
 * Renewal Progress / crew and vessel certificates all mutate or read
 * the same records. Connected portals never get a copy.
 *
 *   GET  /api/certificates
 *   GET  /api/certificates?severity=critical
 *   GET  /api/certificates?expiringDays=90
 *   POST /api/certificates
 *
 * Write: Officer, Coordinator, Senior Officer
 * Read:  DPA, Master, Crew Manager, Fleet Director,
 *        HR Director, Senior Officer, Officer, Coordinator
 *
 * Response: { ok: true, data } | { ok: false, error }
 *
 * Validation:
 *   - exactly one of crewMemberId or vesselId
 *   - category ∈ stcw | medical | visa | flag | vessel_statutory | vessel_class | training | other
 *   - certificateName 2–120 characters
 */

const mongoose = require('mongoose');
const Certificate = require('../models/Certificate');
const { emitSocketEvent } = require('./socketService');
const { CERTIFICATE_CATEGORIES } = Certificate;
const Crew = require('../models/Crew');
const CrewAssignment = require('../models/CrewAssignment');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { uploadDocument, getObjectStream, getObjectStreamFromUrl } = require('./s3Service');
const {
  resolveCrewMemberId,
  resolveVesselId,
  ensureCrewCode,
  ensureVesselCode,
} = require('./referenceIdService');

const COLLECTIONS = ['Certificate'];

const CERTIFICATE_WRITE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_MANAGER,
];

const CERTIFICATE_READ_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.DPA,
  ROLES.MASTER,
  ROLES.CREWING_MANAGER,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_SUPERINTENDENT,
];

/** F04 — crewing office portals that see pending verification queue */
const CREWING_OFFICE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

const CERTIFICATE_TYPE_OPTIONS = [
  { key: 'coc', label: 'Certificate of Competency (CoC)', certKey: 'coc', category: 'stcw' },
  { key: 'stcwTraining', label: 'STCW Training Certificate', certKey: 'stcw', category: 'stcw' },
  { key: 'bst', label: 'Basic Safety Training (BST)', certKey: 'stcw', category: 'stcw' },
  { key: 'aff', label: 'Advanced Fire Fighting (AFF)', certKey: 'stcw', category: 'stcw' },
  { key: 'mfa', label: 'Medical First Aid (MFA)', certKey: 'stcw', category: 'stcw' },
  { key: 'pssr', label: 'Personal Safety & Social Responsibilities (PSSR)', certKey: 'stcw', category: 'stcw' },
  { key: 'psc', label: 'Proficiency in Survival Craft (PSC)', certKey: 'stcw', category: 'stcw' },
  { key: 'sso', label: 'Ship Security Officer (SSO)', certKey: 'stcw', category: 'stcw' },
  { key: 'flagStateEndorsement', label: 'Flag State Endorsement', certKey: null, category: 'flag' },
  { key: 'medicalFitness', label: 'Medical Fitness Certificate', certKey: 'medicalCertificate', category: 'medical' },
  { key: 'gmdss', label: 'GMDSS Certificate', certKey: 'gmdss', category: 'stcw' },
  { key: 'tankerEndorsement', label: 'Tanker Endorsement', certKey: null, category: 'flag' },
  { key: 'vesselClass', label: 'Vessel Class Certificate', certKey: null, category: 'vessel_class' },
  { key: 'safetyEquipment', label: 'Safety Equipment Certificate', certKey: null, category: 'vessel_statutory' },
  { key: 'iopp', label: 'IOPP Certificate', certKey: null, category: 'vessel_statutory' },
  { key: 'smc', label: 'SMC Certificate', certKey: null, category: 'vessel_statutory' },
];

const TYPE_TO_CATEGORY = CERTIFICATE_TYPE_OPTIONS.reduce((acc, row) => {
  acc[row.key] = row.category;
  return acc;
}, {});

/** Critical = expired or expiring within this many days. */
const CRITICAL_DAYS = 7;
const MS_PER_DAY = 1000 * 60 * 60 * 24;

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessCertificates(role) {
  return roleAllowed(role, CERTIFICATE_READ_ROLES);
}

function canWriteCertificates(role) {
  return roleAllowed(role, CERTIFICATE_WRITE_ROLES);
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
    if (canAccessCertificates(role)) return;
    throw httpError('Not authorized to view Certificates', 403);
  }
  throw httpError('Not authorized to view Certificates', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWriteCertificates(role)) return;
    throw httpError('Role not permitted for this action', 403);
  }
  throw httpError('Role not permitted for this action', 403);
}

function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function parseExpiryBefore(raw, today = startOfDay()) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase();
  if (s === 'today' || s === 'now') return today;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return startOfDay(d);
}

function certStatusFromExpiry(expiryDate, today = startOfDay(), explicit = '') {
  const key = String(explicit || '').trim();
  if (key === 'Renewal In Progress' || /^renew/i.test(key)) return 'Renewal In Progress';
  if (!expiryDate) return 'Unknown';
  const exp = new Date(expiryDate);
  if (Number.isNaN(exp.getTime())) return 'Unknown';
  if (exp < today) return 'Expired';
  const days = Math.round((exp - today) / MS_PER_DAY);
  if (days <= 90) return 'Expiring';
  return 'Valid';
}

function daysUntilExpiry(expiryDate, today = startOfDay()) {
  if (!expiryDate) return null;
  const exp = new Date(expiryDate);
  if (Number.isNaN(exp.getTime())) return null;
  return Math.round((exp - today) / MS_PER_DAY);
}

function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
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

function extractId(body = {}, params = {}) {
  return body.id || body._id || body.certificateId || params.id || params.certKey || null;
}

function parseCategory(body = {}) {
  const raw = pickText(body.category, body.certCategory);
  if (raw) {
    const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
    if (CERTIFICATE_CATEGORIES.includes(key)) return key;
    throw httpError(
      `Invalid certificate category. Must be one of: ${CERTIFICATE_CATEGORIES.join(', ')}`,
      400
    );
  }

  const typeKey = pickText(body.certificateType, body.type);
  if (typeKey && TYPE_TO_CATEGORY[typeKey]) return TYPE_TO_CATEGORY[typeKey];

  const blob = `${body.certificateType || ''} ${body.certificateTypeLabel || ''} ${body.certificateName || ''}`.toLowerCase();
  if (/medical|peme|fitness/.test(blob)) return 'medical';
  if (/visa/.test(blob)) return 'visa';
  if (/flag|endorse/.test(blob)) return 'flag';
  if (/class/.test(blob)) return 'vessel_class';
  if (/smc|iopp|safety equipment|statutory/.test(blob)) return 'vessel_statutory';
  if (/training/.test(blob)) return 'training';
  if (/stcw|coc|gmdss|bst|aff|mfa|pssr|psc|sso/.test(blob)) return 'stcw';
  return 'other';
}

function parseCertificateName(body = {}) {
  const name = pickText(
    body.certificateName,
    body.name,
    body.certificateTypeLabel,
    body.certificateType,
    body.stcwRegulation
  );
  if (name.length < 2 || name.length > 120) {
    throw httpError('Certificate name must be 2–120 characters', 400);
  }
  return name;
}

async function resolveOwnerIds(body = {}, clientId) {
  const crewRaw =
    body.crewMemberId
    ?? body.crewId
    ?? body.crew
    ?? body.crewMemberID
    ?? body.crewCode
    ?? null;
  const vesselRaw = body.vesselId ?? body.vesselCode ?? null;

  const crewMemberId = crewRaw ? await resolveCrewMemberId(crewRaw, clientId) : null;
  const vesselId = vesselRaw ? await resolveVesselId(vesselRaw, clientId) : null;

  if (crewRaw && !crewMemberId) {
    throw httpError('Invalid crew member ID — use live ID (e.g. CRW-2026-0001)', 400);
  }
  if (vesselRaw && !vesselId) {
    throw httpError('Invalid vessel ID — use live ID (e.g. VSL-2026-0001)', 400);
  }
  if (crewMemberId && vesselId) {
    throw httpError('Certificate must belong to either crewMemberId or vesselId, not both', 400);
  }
  if (!crewMemberId && !vesselId) {
    throw httpError('Either crewMemberId or vesselId is required', 400);
  }
  return { crewMemberId, vesselId };
}

function serializeCertificate(row, today = startOfDay()) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  const expiryDate = doc.expiryDate || null;
  const status = certStatusFromExpiry(expiryDate, today, doc.status);
  const daysLeft = daysUntilExpiry(expiryDate, today);
  const crewMemberId = doc.crewMemberId ? String(doc.crewMemberId) : null;
  const vesselId = doc.vesselId ? String(doc.vesselId) : null;
  return {
    id: String(doc._id),
    _id: String(doc._id),
    crewMemberId,
    crewId: crewMemberId,
    crewCode: doc.crewCode || null,
    vesselId,
    vesselCode: doc.vesselCode || null,
    crewMember: doc.crewMember || '',
    rank: doc.rank || '',
    vessel: doc.vesselName || '',
    vesselName: doc.vesselName || '',
    category: doc.category || 'other',
    certificateName: doc.certificateName || '',
    certificateType: doc.certificateType || '',
    certificateTypeLabel: doc.certificateTypeLabel || doc.certificateName || '',
    certificateNumber: doc.certificateNumber || '',
    issuingAuthority: doc.issuingAuthority || '',
    countryOfIssue: doc.countryOfIssue || '',
    issueDate: isoDate(doc.issueDate),
    expiryDate: isoDate(doc.expiryDate),
    stcwRegulation: doc.stcwRegulation || '',
    notes: doc.notes || '',
    sourceChannel: doc.sourceChannel || '',
    status,
    daysLeft,
    scanUrl: doc.scan?.url || null,
    scan: doc.scan || null,
    createdByName: doc.createdByName || '',
    createdByRole: doc.createdByRole || '',
    verified: Boolean(doc.verified),
    verificationStatus: doc.verificationStatus || (doc.verified ? 'approved' : 'draft'),
    approvalId: doc.approvalId ? String(doc.approvalId) : null,
    documentId: doc.documentId || '',
    submittedAt: doc.submittedAt || null,
    verifiedAt: doc.verifiedAt || null,
    verifiedByName: doc.verifiedByName || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

async function emitCertificateUpdate(certificateOrId, action = 'updated') {
  try {
    let row = certificateOrId;
    if (!row || (!row.certificateName && !row._id)) {
      row = await Certificate.findById(certificateOrId);
    }
    if (!row) return;
    emitSocketEvent('certificate:updated', {
      action,
      clientId: String(row.client),
      certificateId: String(row._id),
      certificate: serializeCertificate(row),
    });
    const { publishComplianceChange } = require('./complianceService');
    await publishComplianceChange(row.client, {
      source: 'certificate',
      vesselId: row.vesselId,
      crewMemberId: row.crewMemberId,
    });
  } catch (err) {
    console.warn('[socket] certificate emit failed:', err?.message || err);
  }
}

function parseVerificationQuery(query = {}) {
  const status = String(query.status || '').toLowerCase();
  const includeHistory =
    query.includeHistory === 'true'
    || query.includeHistory === true
    || status === 'completed';
  return { status, includeHistory, isPendingOnly: status === 'pending' };
}

function canViewPendingVerification(role) {
  return roleAllowed(role, [...CREWING_OFFICE_ROLES, ROLES.DPA]);
}

async function resolveVesselCrewIds(vesselId) {
  if (!vesselId) return [];
  const assignments = await CrewAssignment.find({ vessel: vesselId }).select('crew').lean();
  return assignments.map((a) => String(a.crew)).filter(Boolean);
}

function resolveActorVesselId(actor = {}, user = {}) {
  if (actor.role !== ROLES.MASTER || actor.userType !== 'vessel') return null;
  const vessel = user?.vessel;
  if (vessel && typeof vessel === 'object') return vessel._id || vessel.id || vessel;
  return user?.vesselId || user?.vessel || null;
}

function matchesVesselScope(row, vesselId, vesselCrewIds = []) {
  if (!vesselId) return true;
  if (row.vesselId && String(row.vesselId) === String(vesselId)) return true;
  if (row.crewMemberId && vesselCrewIds.includes(String(row.crewMemberId))) return true;
  return false;
}

function filterByVerificationVisibility(records, query = {}, actor = {}, scope = {}) {
  const { status, includeHistory, isPendingOnly } = parseVerificationQuery(query);
  let filtered = records;

  if (isPendingOnly) {
    if (!canViewPendingVerification(actor.role) && actor.userType !== 'admin') {
      return [];
    }
    filtered = records.filter((row) => row.verificationStatus === 'pending_approval');
  } else if (status === 'completed' || includeHistory) {
    filtered = records.filter((row) => row.verified === true);
    if (actor.role === ROLES.MASTER) {
      filtered = filtered.filter((row) => matchesVesselScope(
        row,
        scope.vesselId,
        scope.vesselCrewIds
      ));
    }
  }

  if (actor.role === ROLES.MASTER && scope.vesselId) {
    filtered = filtered.filter((row) => matchesVesselScope(
      row,
      scope.vesselId,
      scope.vesselCrewIds
    ));
  }

  const requestedVesselId = query.vesselId || query.vessel;
  if (requestedVesselId && actor.role === ROLES.MASTER && scope.vesselId) {
    filtered = filtered.filter((row) => matchesVesselScope(
      row,
      scope.vesselId,
      scope.vesselCrewIds
    ));
  }

  return filtered;
}

function isCritical(row) {
  return row.status === 'Expired' || (row.daysLeft != null && row.daysLeft <= CRITICAL_DAYS);
}

function isExpiringWithin(row, days) {
  if (row.daysLeft == null) return false;
  return row.daysLeft <= days;
}

function matchesExpiryBefore(row, beforeDate) {
  if (!beforeDate || !row.expiryDate) return false;
  return new Date(row.expiryDate) < beforeDate;
}

async function resolveClientCrewIds(clientId) {
  const [assignments, shortlistCrew] = await Promise.all([
    CrewAssignment.find({ client: clientId }).select('crew').lean(),
    Crew.find({ clientShortlists: clientId }).select('_id').lean(),
  ]);
  const ids = new Set();
  assignments.forEach((a) => {
    if (a.crew) ids.add(String(a.crew));
  });
  shortlistCrew.forEach((c) => ids.add(String(c._id)));
  return [...ids];
}

function mapLegacyRecord(crew, rec, index, today) {
  const expiryDate = rec.expiryDate ? new Date(rec.expiryDate) : null;
  const status = certStatusFromExpiry(expiryDate, today);
  const daysLeft = daysUntilExpiry(expiryDate, today);
  const crewName = crew.fullName
    || [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean).join(' ')
    || rec.crewMemberOrVessel
    || '—';
  const typeMeta = CERTIFICATE_TYPE_OPTIONS.find((o) => o.key === rec.certificateType);
  const category = typeMeta?.category
    || parseCategory({
      certificateType: rec.certificateType,
      certificateTypeLabel: rec.certificateTypeLabel,
      certificateName: rec.certificateTypeLabel,
    });
  const vesselName =
    rec.vessel
    || (rec.certificateFor === 'Vessel' ? rec.crewMemberOrVessel : '')
    || (crew.currentVessel && typeof crew.currentVessel === 'object' ? crew.currentVessel.name : '')
    || '';
  const name = rec.certificateTypeLabel || rec.certificateType || 'Certificate';
  return {
    id: rec._id ? String(rec._id) : `legacy-${crew._id}-${index}`,
    _id: rec._id ? String(rec._id) : `legacy-${crew._id}-${index}`,
    crewMemberId: String(crew._id),
    crewId: String(crew._id),
    vesselId: null,
    crewMember: crewName,
    rank: crew.rank || '—',
    vessel: vesselName || '—',
    vesselName: vesselName || '',
    category,
    certificateName: name,
    certificateType: rec.certificateType || '',
    certificateTypeLabel: rec.certificateTypeLabel || rec.certificateType || name,
    certificateNumber: rec.certificateNumber || '',
    issuingAuthority: rec.issuingAuthority || '',
    countryOfIssue: rec.countryOfIssue || '',
    issueDate: isoDate(rec.issueDate),
    expiryDate: isoDate(rec.expiryDate),
    stcwRegulation: rec.stcwRegulation || '',
    notes: '',
    sourceChannel: 'legacy',
    status,
    daysLeft,
    scanUrl: rec.scan?.url || null,
    scan: rec.scan || null,
    createdByName: '',
    createdByRole: '',
    createdAt: rec.createdAt || null,
    updatedAt: rec.createdAt || null,
    legacy: true,
  };
}

async function loadLegacyCertificates(clientId, today) {
  const crewIds = await resolveClientCrewIds(clientId);
  if (!crewIds.length) return [];
  const crews = await Crew.find({ _id: { $in: crewIds } })
    .select('fullName rank personalInfo.firstName personalInfo.lastName certificateRecords currentVessel')
    .populate('currentVessel', 'name')
    .lean();

  const rows = [];
  crews.forEach((crew) => {
    const records = Array.isArray(crew.certificateRecords) ? crew.certificateRecords : [];
    records.forEach((rec, index) => {
      rows.push(mapLegacyRecord(crew, rec, index, today));
    });
  });
  return rows;
}

function dedupeKey(row) {
  return [
    row.crewMemberId || '',
    row.vesselId || '',
    String(row.certificateNumber || '').toLowerCase(),
    String(row.certificateName || '').toLowerCase(),
  ].join('|');
}

async function queryCertificates(clientId, options = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const today = startOfDay();
  const { expiringDays, severity, expiryBefore } = options;
  const severityKey = String(severity || '').trim().toLowerCase();
  const hasExpiringFilter = expiringDays != null && expiringDays !== '';
  const expiringWindow = hasExpiringFilter
    ? Math.max(1, parseInt(expiringDays, 10) || 90)
    : null;
  const beforeDate = parseExpiryBefore(expiryBefore, today);

  const [docs, legacy] = await Promise.all([
    Certificate.find({ client: clientOid }).sort({ createdAt: -1 }).lean(),
    loadLegacyCertificates(clientOid, today).catch(() => []),
  ]);

  const primary = docs.map((row) => serializeCertificate(row, today));
  const seen = new Set(primary.map(dedupeKey));
  const merged = [...primary];
  legacy.forEach((row) => {
    const key = dedupeKey(row);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(row);
  });

  merged.sort((a, b) => {
    const da = a.expiryDate || '9999-99-99';
    const db = b.expiryDate || '9999-99-99';
    return da.localeCompare(db);
  });

  return merged.filter((row) => {
    if (severityKey === 'critical') return isCritical(row);
    if (beforeDate && !matchesExpiryBefore(row, beforeDate) && severityKey !== 'critical') {
      return false;
    }
    if (expiringWindow != null) return isExpiringWithin(row, expiringWindow);
    return true;
  });
}

async function listClientCertificates(clientId, options = {}) {
  return queryCertificates(clientId, options);
}

function buildStats(all) {
  return {
    total: all.length,
    valid: all.filter((r) => r.status === 'Valid').length,
    expired: all.filter((r) => r.status === 'Expired').length,
    expiring: all.filter((r) => r.status === 'Expiring').length,
    critical: all.filter(isCritical).length,
    expiring90: all.filter((r) => isExpiringWithin(r, 90)).length,
    expiring30: all.filter((r) => r.daysLeft != null && r.daysLeft >= 0 && r.daysLeft <= 30).length,
    crew: all.filter((r) => Boolean(r.crewMemberId)).length,
    vessel: all.filter((r) => Boolean(r.vesselId)).length,
  };
}

async function listCertificates(clientId, query = {}, actor = {}, user = {}) {
  assertRead(actor.role, actor.userType);
  const vesselId = resolveActorVesselId(actor, user);
  const vesselCrewIds = vesselId ? await resolveVesselCrewIds(vesselId) : [];
  const scope = { vesselId, vesselCrewIds };

  const rawAll = await queryCertificates(clientId, {});
  const rawFiltered = await queryCertificates(clientId, query);
  const all = filterByVerificationVisibility(rawAll, query, actor, scope);
  const certificates = filterByVerificationVisibility(rawFiltered, query, actor, scope);

  return {
    ok: true,
    data: {
      source: 'certificate',
      collections: COLLECTIONS,
      certificates,
      records: certificates,
      dashboard: all,
      critical: all.filter(isCritical),
      expiring: all.filter((r) => isExpiringWithin(r, 90)),
      renewal: all.filter((r) => isExpiringWithin(r, 90) || r.status === 'Renewal In Progress'),
      pending: all.filter((r) => r.verificationStatus === 'pending_approval'),
      completed: all.filter((r) => r.verified === true),
      crew: all.filter((r) => Boolean(r.crewMemberId)),
      vessel: all.filter((r) => Boolean(r.vesselId)),
      stats: buildStats(all),
      types: CERTIFICATE_TYPE_OPTIONS,
      categories: CERTIFICATE_CATEGORIES,
    },
  };
}

async function loadCrew(crewMemberId) {
  const crew = await Crew.findById(crewMemberId);
  if (!crew) throw httpError('Crew member not found', 404);
  return crew;
}

async function loadVessel(vesselId, clientOid) {
  const vessel = await Vessel.findById(vesselId);
  if (!vessel) throw httpError('Vessel not found', 404);
  if (String(vessel.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return vessel;
}

async function assertCrewOnClient(crew, clientOid) {
  const shortlisted = (crew.clientShortlists || []).some((id) => String(id) === String(clientOid));
  if (shortlisted) return;
  const assigned = await CrewAssignment.exists({ client: clientOid, crew: crew._id });
  if (!assigned) {
    throw httpError('You can only update crew in your client roster', 403);
  }
}

async function maybeUploadScan(file, body = {}) {
  if (!file) {
    if (!body.fileName && !body.scanUrl) return undefined;
    return {
      fileName: String(body.fileName || 'pending-scan').trim() || 'pending-scan',
      url: String(body.scanUrl || ''),
      fileType: String(body.fileType || 'application/octet-stream'),
      fileSize: Number(body.fileSize || 0),
    };
  }
  const uploadResult = await uploadDocument(
    file.buffer,
    file.originalname,
    file.mimetype,
    body.certificateType || body.category || 'certificate',
    'certificates'
  );
  return {
    fileName: uploadResult.fileName || file.originalname,
    url: uploadResult.fileUrl || null,
    s3Key: uploadResult.s3Key || '',
    fileType: uploadResult.fileType || file.mimetype,
    fileSize: uploadResult.fileSize || file.size,
  };
}

async function getCertificateScanDownload(clientOid, certificateId) {
  const row = await loadCertificate(clientOid, certificateId);
  const scan = row.scan || {};
  const fileName = String(scan.fileName || 'certificate-document').trim() || 'certificate-document';
  const contentType = String(scan.fileType || 'application/octet-stream');

  if (scan.s3Key) {
    const object = await getObjectStream(scan.s3Key);
    return {
      stream: object.stream,
      contentType: object.contentType || contentType,
      fileName,
    };
  }

  if (scan.url) {
    const object = await getObjectStreamFromUrl(scan.url);
    return {
      stream: object.stream,
      contentType: object.contentType || contentType,
      fileName,
    };
  }

  throw httpError('No document uploaded for this certificate', 404);
}

function applyDates(row, body = {}) {
  if (body.issueDate != null && body.issueDate !== '') {
    const issue = parseDate(body.issueDate);
    if (!issue) throw httpError('Issue Date must be a valid date', 400);
    row.issueDate = issue;
  }
  if (body.expiryDate != null && body.expiryDate !== '') {
    const expiry = parseDate(body.expiryDate);
    if (!expiry) throw httpError('Expiry Date must be a valid date', 400);
    row.expiryDate = expiry;
  }
  if (row.issueDate && row.expiryDate && new Date(row.expiryDate) <= new Date(row.issueDate)) {
    throw httpError('Expiry Date must be after Issue Date', 400);
  }
}

async function applyOwner(row, body, clientOid, { requireOwner }) {
  const hasCrewField =
    body.crewMemberId != null
    || body.crewId != null
    || body.crew != null
    || body.crewCode != null;
  const hasVesselField =
    (body.vesselId != null && body.vesselId !== '')
    || body.vesselCode != null;

  if (requireOwner || hasCrewField || hasVesselField) {
    const { crewMemberId, vesselId } = await resolveOwnerIds(body, clientOid);
    row.crewMemberId = crewMemberId;
    row.vesselId = vesselId;
  }

  if (row.crewMemberId && row.vesselId) {
    throw httpError('Certificate must belong to either crewMemberId or vesselId, not both', 400);
  }

  if (row.crewMemberId) {
    const crew = await loadCrew(row.crewMemberId);
    await assertCrewOnClient(crew, clientOid);
    row.crewCode = crew.crewCode || (await ensureCrewCode(crew, clientOid));
    row.crewMember = pickText(
      body.crewMember,
      body.crewMemberOrVessel,
      crew.fullName,
      row.crewMember
    );
    row.rank = pickText(body.rank, body.crewRank, crew.rank, row.rank);
    row.vesselName = pickText(body.vesselName, body.vessel, row.vesselName);
  } else if (row.vesselId) {
    const vessel = await loadVessel(row.vesselId, clientOid);
    row.vesselCode = vessel.vesselCode || (await ensureVesselCode(vessel, clientOid));
    row.vesselName = pickText(body.vesselName, body.vessel, vessel.name, row.vesselName);
    row.crewMember = pickText(body.crewMember, row.crewMember, vessel.name);
    row.rank = pickText(body.rank, row.rank);
  }

  if (!row.crewMemberId && !row.vesselId) {
    throw httpError('Either crewMemberId or vesselId is required', 400);
  }
}

async function applyFields(row, body = {}, clientOid, { requireOwner } = {}) {
  await applyOwner(row, body, clientOid, { requireOwner });

  const category = body.category != null || body.certCategory != null || requireOwner
    ? parseCategory(body)
    : (row.category || parseCategory(body));
  row.category = category;

  if (body.certificateName != null || body.name != null || requireOwner) {
    row.certificateName = parseCertificateName({ ...body, certificateName: body.certificateName || body.name || row.certificateName });
  } else if (!row.certificateName) {
    row.certificateName = parseCertificateName(body);
  }

  row.certificateType = pickText(body.certificateType, body.type, row.certificateType);
  row.certificateTypeLabel = pickText(
    body.certificateTypeLabel,
    row.certificateName,
    row.certificateTypeLabel
  );
  row.certificateNumber = pickText(
    body.certificateNumber,
    body.certNo,
    row.certificateNumber
  );
  row.issuingAuthority = pickText(
    body.issuingAuthority,
    body.issuedBy,
    row.issuingAuthority
  );
  row.countryOfIssue = pickText(body.countryOfIssue, row.countryOfIssue);
  row.stcwRegulation = pickText(body.stcwRegulation, row.stcwRegulation);
  row.notes = pickText(body.notes, row.notes);
  const channel = pickText(body.sourceChannel, body.channel, body.action, body.kind);
  if (channel) row.sourceChannel = channel;

  if (body.documentId != null && body.documentId !== '') {
    row.documentId = pickText(body.documentId, row.documentId);
  }

  applyDates(row, body);

  const explicitStatus = pickText(body.status);
  if (explicitStatus && !['draft', 'pending_approval', 'approved', 'rejected'].includes(explicitStatus)) {
    row.status = certStatusFromExpiry(row.expiryDate, startOfDay(), explicitStatus);
  } else if (!row.status || row.status === 'Unknown') {
    row.status = certStatusFromExpiry(row.expiryDate, startOfDay(), explicitStatus);
  }

  if (body.autoAlert != null) {
    row.autoAlert = String(body.autoAlert) !== 'false';
  }
}

async function syncCrewSubdoc(row) {
  if (!row.crewMemberId) return;
  const crew = await Crew.findById(row.crewMemberId);
  if (!crew) return;
  if (!Array.isArray(crew.certificateRecords)) crew.certificateRecords = [];

  const record = {
    certificateFor: 'Crew Member',
    crewMemberOrVessel: row.crewMember || '',
    certificateType: row.certificateType || row.category || '',
    certificateTypeLabel: row.certificateTypeLabel || row.certificateName,
    vessel: row.vesselName || '',
    certificateNumber: row.certificateNumber || '',
    issuingAuthority: row.issuingAuthority || '',
    countryOfIssue: row.countryOfIssue || '',
    issueDate: row.issueDate,
    expiryDate: row.expiryDate,
    stcwRegulation: row.stcwRegulation || 'N/A',
    autoAlert: row.autoAlert !== false,
    scan: row.scan || undefined,
  };

  const existingIndex = crew.certificateRecords.findIndex((rec) => (
    String(rec.certificateNumber || '') === String(row.certificateNumber || '')
    && String(rec.certificateTypeLabel || rec.certificateType || '') === String(row.certificateTypeLabel || row.certificateName || '')
  ));
  if (existingIndex >= 0) {
    Object.assign(crew.certificateRecords[existingIndex], record);
    crew.markModified('certificateRecords');
  } else {
    crew.certificateRecords.push(record);
  }

  const typeMeta = CERTIFICATE_TYPE_OPTIONS.find((o) => o.key === row.certificateType);
  if (typeMeta?.certKey && row.issueDate && row.expiryDate) {
    const currentCerts = crew.certifications?.toObject
      ? crew.certifications.toObject()
      : (crew.certifications || {});
    crew.certifications = {
      ...currentCerts,
      [typeMeta.certKey]: {
        issueDate: row.issueDate,
        expiryDate: row.expiryDate,
      },
    };
  }

  await crew.save();
}

async function loadCertificate(clientOid, certificateId) {
  if (certificateId == null || certificateId === '') {
    throw httpError('Certificate id is required', 400);
  }
  if (!mongoose.Types.ObjectId.isValid(String(certificateId))) {
    throw httpError('Invalid certificate id', 400);
  }
  const row = await Certificate.findById(certificateId);
  if (!row) throw httpError('Certificate not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

async function findExistingCertificate(clientOid, body = {}) {
  const { crewMemberId, vesselId } = await resolveOwnerIds(body, clientOid);
  const number = pickText(body.certificateNumber, body.certNo);
  const name = pickText(body.certificateName, body.name);
  if (!number && !name) return null;
  const filter = { client: clientOid };
  if (crewMemberId) filter.crewMemberId = crewMemberId;
  if (vesselId) filter.vesselId = vesselId;
  if (number) filter.certificateNumber = number;
  else filter.certificateName = name;
  return Certificate.findOne(filter).sort({ createdAt: -1 });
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
  delete clean.verifiedBy;
  delete clean.verifiedByName;
  delete clean.submittedAt;
  return clean;
}

async function createCertificate(clientId, body = {}, actor = {}, file) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  body = stripServerOwnedFields(body);
  const existing = await findExistingCertificate(clientOid, body);
  if (existing) {
    return updateCertificate(clientId, body, actor, { id: existing._id }, file);
  }

  const row = new Certificate({
    client: clientOid,
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
    verified: false,
    verificationStatus: 'draft',
  });

  await applyFields(row, body, clientOid, { requireOwner: true });
  const scan = await maybeUploadScan(file, body);
  if (scan) row.scan = scan;

  await row.save();
  await syncCrewSubdoc(row).catch(() => {});

  const serialized = serializeCertificate(row);
  await emitCertificateUpdate(row, 'created');
  return {
    ok: true,
    data: {
      certificate: serialized,
      message: /renew/i.test(row.sourceChannel || '')
        ? 'Certificate updated/created'
        : 'Certificate created',
    },
    certificate: serialized,
    message: /renew/i.test(row.sourceChannel || '')
      ? 'Certificate updated/created'
      : 'Certificate created',
  };
}

async function updateCertificate(clientId, body = {}, actor = {}, params = {}, file) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  body = stripServerOwnedFields(body);
  const certificateId = extractId(body, params);
  const row = await loadCertificate(clientOid, certificateId);
  await applyFields(row, body, clientOid, { requireOwner: false });
  const scan = await maybeUploadScan(file, body);
  if (scan) row.scan = scan;
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  if (!row.sourceChannel && /renew/i.test(pickText(body.action, body.kind, body.sourceChannel))) {
    row.sourceChannel = 'renewal';
  }
  if (/renew/i.test(row.sourceChannel || '') && row.status !== 'Expired') {
    row.status = 'Renewal In Progress';
  }
  await row.save();
  await syncCrewSubdoc(row).catch(() => {});

  const serialized = serializeCertificate(row);
  await emitCertificateUpdate(row, 'updated');
  return {
    ok: true,
    data: {
      certificate: serialized,
      message: 'Certificate updated/created',
    },
    certificate: serialized,
    message: 'Certificate updated/created',
  };
}

async function upsertCertificate(clientId, body = {}, actor = {}, params = {}, file) {
  const existingId = extractId(body, params);
  if (existingId && mongoose.Types.ObjectId.isValid(String(existingId))) {
    return updateCertificate(clientId, body, actor, params, file);
  }
  return createCertificate(clientId, body, actor, file);
}

/**
 * Legacy crew-profile helpers — still used by PUT /api/certificates/:crewId/:certKey
 * and older upload forms. They write through the shared Certificate collection.
 */
async function addCertificateToCrew(req, crewId, body, file) {
  const clientId = req.user?._id;
  const actor = {
    role: req.portalRole || req.user?.portalRole || null,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || '',
  };
  return createCertificate(clientId, { ...body, crewMemberId: crewId, crewId }, actor, file);
}

function resolveCrewCertificateRecord(crew, certKey) {
  const key = String(certKey ?? '').trim();
  if (!crew || !key) return { record: null, index: -1 };
  const records = Array.isArray(crew.certificateRecords) ? crew.certificateRecords : [];
  if (records.id && mongoose.Types.ObjectId.isValid(key)) {
    const byId = records.id(key);
    if (byId) {
      const index = records.findIndex((row) => String(row._id) === String(byId._id));
      return { record: byId, index };
    }
  }
  if (/^\d+$/.test(key)) {
    const index = Number(key);
    const record = records[index];
    if (record) return { record, index };
  }
  return { record: null, index: -1 };
}

function applyBodyToCrewCertificateRecord(record, body = {}) {
  const typeLabel = pickText(
    body.certificateTypeLabel,
    body.certificateName,
    body.certificateType,
    record.certificateTypeLabel,
    record.certificateType
  );
  if (typeLabel) {
    record.certificateTypeLabel = typeLabel;
    record.certificateType = typeLabel;
  }
  if (body.certificateNumber != null && body.certificateNumber !== '') {
    record.certificateNumber = String(body.certificateNumber).trim();
  }
  if (body.issuingAuthority != null && body.issuingAuthority !== '') {
    record.issuingAuthority = String(body.issuingAuthority).trim();
  }
  if (body.countryOfIssue != null) {
    record.countryOfIssue = String(body.countryOfIssue).trim();
  }
  if (body.stcwRegulation != null && body.stcwRegulation !== '') {
    record.stcwRegulation = String(body.stcwRegulation).trim();
  }
  if (body.issueDate != null && body.issueDate !== '') {
    const issue = parseDate(body.issueDate);
    if (issue) record.issueDate = issue;
  }
  if (body.expiryDate != null && body.expiryDate !== '') {
    const expiry = parseDate(body.expiryDate);
    if (expiry) record.expiryDate = expiry;
  }
  if (body.crewMemberOrVessel != null && body.crewMemberOrVessel !== '') {
    record.crewMemberOrVessel = String(body.crewMemberOrVessel).trim();
  }
}

async function findCertificateForCrewRecord(clientOid, crewId, body = {}, record = {}) {
  const explicitId = pickText(body.certificateId, body.collectionCertificateId, body.id, body._id);
  if (explicitId && mongoose.Types.ObjectId.isValid(String(explicitId))) {
    const row = await Certificate.findOne({ _id: explicitId, client: clientOid });
    if (row) return row;
  }
  const originalNumber = pickText(body.originalCertificateNumber, body.previousCertificateNumber);
  const number = originalNumber || pickText(record.certificateNumber);
  if (!number) return null;
  return Certificate.findOne({
    client: clientOid,
    crewMemberId: crewId,
    certificateNumber: number,
  }).sort({ updatedAt: -1 });
}

async function updateCrewCertificateRecordOnCrew(req, crewId, certKey, body, file) {
  const clientId = req.user?._id;
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const crew = await Crew.findById(crewId);
  if (!crew) throw httpError('Crew not found', 404);
  await assertCrewOnClient(crew, clientOid);

  const { record, index } = resolveCrewCertificateRecord(crew, certKey);
  if (!record) throw httpError('Certificate record not found', 404);

  const actor = {
    role: req.portalRole || req.user?.portalRole || null,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || '',
  };

  applyBodyToCrewCertificateRecord(record, body);
  const scan = await maybeUploadScan(file, body);
  if (scan) record.scan = scan;
  crew.markModified('certificateRecords');
  await crew.save();

  const linked = await findCertificateForCrewRecord(clientOid, crewId, body, record);
  if (linked) {
    await updateCertificate(
      clientId,
      { ...body, crewMemberId: crewId, crewId },
      actor,
      { id: linked._id },
      file
    );
  }

  return {
    ok: true,
    data: {
      recordId: String(record._id),
      index,
      message: 'Certificate updated',
    },
    message: 'Certificate updated',
  };
}

async function deleteCertificateOnCrew(req, crewId, certKey) {
  const clientId = req.user?._id;
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const crew = await Crew.findById(crewId);
  if (!crew) throw httpError('Crew not found', 404);
  await assertCrewOnClient(crew, clientOid);

  const { record, index } = resolveCrewCertificateRecord(crew, certKey);
  if (!record) throw httpError('Certificate record not found', 404);

  const number = String(record.certificateNumber || '').trim();
  if (record._id && crew.certificateRecords?.id) {
    crew.certificateRecords.pull(record._id);
  } else if (index >= 0) {
    crew.certificateRecords.splice(index, 1);
  }
  crew.markModified('certificateRecords');
  await crew.save();

  const filter = { client: clientOid, crewMemberId: crew._id };
  if (number) filter.certificateNumber = number;
  const linked = await Certificate.findOne(filter).sort({ updatedAt: -1 });
  if (linked) {
    await linked.deleteOne();
    await emitCertificateUpdate(linked, 'deleted');
  }

  return {
    ok: true,
    data: { message: 'Certificate deleted' },
    message: 'Certificate deleted',
  };
}

async function updateCertificateOnCrew(req, crewId, certKey, body, file) {
  const clientId = req.user?._id;
  const actor = {
    role: req.portalRole || req.user?.portalRole || null,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || '',
  };
  const key = String(certKey ?? '').trim();
  if (mongoose.Types.ObjectId.isValid(key)) {
    const existing = await Certificate.findById(key);
    if (existing) {
      return updateCertificate(
        clientId,
        { ...body, crewMemberId: crewId, crewId },
        actor,
        { id: key },
        file
      );
    }
  }
  const crew = await Crew.findById(crewId).select('certificateRecords');
  if (crew) {
    const { record } = resolveCrewCertificateRecord(crew, certKey);
    if (record) {
      return updateCrewCertificateRecordOnCrew(req, crewId, certKey, body, file);
    }
  }
  return createCertificate(clientId, { ...body, crewMemberId: crewId, crewId }, actor, file);
}

async function createDocumentVerificationApproval(certificate, actor = {}) {
  const {
    buildChainSteps,
    nextApprovalReferenceCode,
  } = require('./approvalService');
  const Approval = require('../models/Approval');
  const { notifyApprovalSubmitted } = require('./crewChangeNotificationService');

  const steps = buildChainSteps('document_verification');
  const referenceCode = await nextApprovalReferenceCode(certificate.client);
  const approval = await Approval.create({
    client: certificate.client,
    referenceCode,
    type: 'document_verification',
    relatedType: 'document_verification',
    relatedModel: 'Certificate',
    relatedId: certificate._id,
    vessel: certificate.vesselId || undefined,
    title: `Certificate verification: ${certificate.certificateName}`,
    description: [
      certificate.crewMember || certificate.vesselName,
      certificate.certificateNumber,
    ].filter(Boolean).join(' — '),
    requestedBy: actor.staffId || null,
    requestedByName: actor.staffName || '',
    status: 'pending',
    currentStep: 1,
    steps,
    submittedAt: new Date(),
  });

  const firstStep = steps[0];
  await notifyApprovalSubmitted(approval, certificate.client, firstStep.roleKey);
  emitSocketEvent('approval:updated', {
    action: 'submitted',
    clientId: String(certificate.client),
    approvalId: String(approval._id),
    type: approval.type,
    relatedId: String(certificate._id),
  });
  return approval;
}

async function submitCertificateForApproval(clientId, certificateId, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const row = await loadCertificate(clientOid, certificateId);
  if (row.verified) {
    throw httpError('Certificate is already verified', 400);
  }
  if (row.verificationStatus === 'pending_approval' && row.approvalId) {
    return {
      ok: true,
      data: {
        certificate: serializeCertificate(row),
        status: 'pending_approval',
        approvalId: String(row.approvalId),
      },
      alreadySubmitted: true,
    };
  }

  const approval = await createDocumentVerificationApproval(row, actor);
  row.approvalId = approval._id;
  row.verificationStatus = 'pending_approval';
  row.submittedAt = new Date();
  await row.save();

  const serialized = serializeCertificate(row);
  await emitCertificateUpdate(row, 'submitted');
  return {
    ok: true,
    data: {
      certificate: serialized,
      status: 'pending_approval',
      approvalId: String(approval._id),
    },
  };
}

async function applyCertificateVerificationApproved(approval, actor = {}) {
  if (!approval?.relatedId) return null;
  const row = await Certificate.findById(approval.relatedId);
  if (!row) return null;
  row.verified = true;
  row.verificationStatus = 'approved';
  row.verifiedAt = new Date();
  row.verifiedBy = oid(actor.staffId) || oid(actor.userId);
  row.verifiedByName = actor.staffName || '';
  await row.save();
  await emitCertificateUpdate(row, 'verified');
  return serializeCertificate(row);
}

async function applyCertificateVerificationRejected(approval, comments = '') {
  if (!approval?.relatedId) return null;
  const row = await Certificate.findById(approval.relatedId);
  if (!row) return null;
  row.verified = false;
  row.verificationStatus = 'rejected';
  if (comments) row.notes = pickText(comments, row.notes);
  await row.save();
  await emitCertificateUpdate(row, 'rejected');
  return serializeCertificate(row);
}

module.exports = {
  COLLECTIONS,
  CERTIFICATE_WRITE_ROLES,
  CERTIFICATE_READ_ROLES,
  CERTIFICATE_CATEGORIES,
  CERTIFICATE_TYPE_OPTIONS,
  CRITICAL_DAYS,
  roleAllowed,
  canAccessCertificates,
  canWriteCertificates,
  certStatusFromExpiry,
  listClientCertificates,
  listCertificates,
  createCertificate,
  updateCertificate,
  upsertCertificate,
  submitCertificateForApproval,
  getCertificateScanDownload,
  applyCertificateVerificationApproved,
  applyCertificateVerificationRejected,
  addCertificateToCrew,
  updateCertificateOnCrew,
  deleteCertificateOnCrew,
};
