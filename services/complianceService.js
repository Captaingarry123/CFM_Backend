/**
 * STEP 11 — STCW / MLC / Flag / PSC Compliance (Phase 1)
 *
 * Spec: GET /api/compliance only (Readiness Check + Generate Document Pack).
 * Do NOT invent POST /api/compliance/document-pack.
 *
 * Data is aggregated from existing domain collections:
 *   Crew.certificateRecords  → Certificate
 *   CrewContract / CrewAssignment → Assignment
 *   RestHours (+ Timesheet submissions) → RestHours
 *
 * Same payload is returned to every permitted portal.
 */

const mongoose = require('mongoose');
const RestHours = require('../models/RestHours');
const Timesheet = require('../models/Timesheet');
const Vessel = require('../models/Vessel');
const AuditLog = require('../models/AuditLog');
const { ROLES } = require('../config/roles');
const { listClientCertificates } = require('./certificateService');
const { listAssignments } = require('./assignmentService');

const COMPLIANCE_EVENTS = {
  UPDATED: 'compliance:updated',
  WARNING: 'compliance:warning',
  NON_COMPLIANT: 'compliance:non_compliant',
  RESTORED: 'compliance:restored',
};

const CLIENT_OWNED_FIELDS = [
  'status',
  'compliant',
  'createdBy',
  'verified',
  'verifiedBy',
  'verifiedByName',
  'calculatedAt',
  'score',
  'version',
];

const PENDING_VIEW_ROLES = [
  ROLES.DPA,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
];

const COMPLETED_VIEW_ROLES = [
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.MASTER,
  ROLES.FLEET_DIRECTOR,
];

const VESSEL_BOUND_ROLES = [ROLES.MASTER, ROLES.HOD];

const versions = new Map();
const lastCompliant = new Map();

/** Spec: Senior Officer is the Compliance domain writer (no Phase 1 write route). */
const COMPLIANCE_WRITE_ROLES = [ROLES.SENIOR_CREWING_OFFICER];

/** Readers named in STEP 11 cross-portal flow */
const COMPLIANCE_READ_ROLES = [
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
  ROLES.HR_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.MD_DIRECTOR,
  ROLES.DPA,
  ROLES.MASTER,
  ROLES.HOD,
];

/** Explicit portals in the STEP 11 diagram */
const COMPLIANCE_PRIMARY_ROLES = [
  ROLES.CREWING_COORDINATOR,
  ROLES.DPA,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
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

function crewNameOf(crew) {
  if (!crew) return '';
  if (crew.fullName) return String(crew.fullName).trim();
  const parts = [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean);
  return parts.join(' ').trim();
}

function classifyCertFramework(cert) {
  const raw = `${cert.certificateType || ''} ${cert.certificateTypeLabel || ''}`.toLowerCase();
  if (/flag|endorsement|panama|liberia|marshall|bahamas/.test(raw)) return 'flag';
  if (/medical|mlc|fitness|ilo/.test(raw)) return 'mlc';
  if (/stcw|coc|gmdss|bst|psc|aff|ecdis|brm|erm|sso|tanker/.test(raw)) return 'stcw';
  return 'stcw';
}

function certSeverity(cert) {
  const status = String(cert.status || '').toLowerCase();
  if (status === 'expired' || (cert.daysLeft != null && cert.daysLeft < 0)) return 'critical';
  if (status === 'expiring' || (cert.daysLeft != null && cert.daysLeft <= 7)) return 'critical';
  if (cert.daysLeft != null && cert.daysLeft <= 90) return 'high';
  return 'ok';
}

function restStatusOf(row) {
  const s = String(row.status || '').toLowerCase();
  if (s === 'non_compliant' || s === 'non-compliant') return 'non_compliant';
  if (s === 'warning') return 'warning';
  if (s === 'compliant' || s === 'submitted') return 'compliant';
  if (row.hoursRest != null && Number(row.hoursRest) < 10) return 'non_compliant';
  if (row.hoursWorked != null && Number(row.hoursWorked) > 14) return 'warning';
  return s || 'unknown';
}

function frameworkBucket() {
  return { total: 0, valid: 0, expiring: 0, expired: 0, gaps: 0, percent: 100, status: 'ready' };
}

function scoreBucket(bucket) {
  const total = bucket.total || 0;
  if (!total) {
    bucket.percent = 100;
    bucket.status = 'ready';
    return bucket;
  }
  const ok = bucket.valid;
  bucket.percent = Math.round((ok / total) * 1000) / 10;
  if (bucket.expired > 0 || bucket.percent < 90) bucket.status = 'not_ready';
  else if (bucket.expiring > 0 || bucket.percent < 97) bucket.status = 'action_needed';
  else bucket.status = 'ready';
  return bucket;
}

function overallFromFrameworks(frameworks) {
  const keys = ['stcw', 'mlc', 'flag', 'psc'];
  const percents = keys.map((k) => frameworks[k].percent);
  const percent = Math.round((percents.reduce((a, b) => a + b, 0) / keys.length) * 10) / 10;
  const worst = keys
    .map((k) => frameworks[k].status)
    .includes('not_ready')
    ? 'not_ready'
    : keys.map((k) => frameworks[k].status).includes('action_needed')
      ? 'action_needed'
      : 'ready';
  return { percent, status: worst };
}

function serializeRestHours(doc, extras = {}) {
  if (!doc) return null;
  const r = doc.toObject ? doc.toObject() : doc;
  const crew = r.crew && typeof r.crew === 'object' ? r.crew : null;
  const vessel = r.vessel && typeof r.vessel === 'object' ? r.vessel : null;
  return {
    id: String(r._id || extras.id || ''),
    source: extras.source || r.source || 'resthours',
    crewId: crew?._id ? String(crew._id) : r.crew ? String(r.crew) : null,
    crewName: r.crewName || crewNameOf(crew) || extras.crewName || '',
    rank: r.rank || crew?.rank || extras.rank || '',
    vesselId: vessel?._id ? String(vessel._id) : (r.vessel ? String(r.vessel) : extras.vesselId || null),
    vesselName: r.vesselName || vessel?.name || extras.vesselName || '',
    periodStart: r.periodStart || extras.periodStart || null,
    periodEnd: r.periodEnd || extras.periodEnd || null,
    hoursWorked: r.hoursWorked ?? extras.hoursWorked ?? null,
    hoursRest: r.hoursRest ?? extras.hoursRest ?? null,
    status: restStatusOf({ ...r, ...extras }),
    notes: r.notes || extras.notes || '',
  };
}

async function listRestHours(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const [stored, vessels] = await Promise.all([
    RestHours.find({ client: clientOid })
      .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
      .populate('vessel', 'name')
      .sort({ updatedAt: -1 })
      .lean(),
    Vessel.find({ client: clientOid }).select('_id name').lean(),
  ]);

  const rows = stored.map((doc) => serializeRestHours(doc));

  const vesselIds = vessels.map((v) => v._id);
  const vesselNameById = new Map(vessels.map((v) => [String(v._id), v.name || '']));

  if (vesselIds.length) {
    const timesheets = await Timesheet.find({ vessel: { $in: vesselIds } })
      .populate('crew', 'fullName rank personalInfo.firstName personalInfo.lastName')
      .sort({ updatedAt: -1 })
      .limit(500)
      .lean();

    timesheets.forEach((ts) => {
      const crew = ts.crew && typeof ts.crew === 'object' ? ts.crew : null;
      rows.push(
        serializeRestHours(
          {
            _id: ts._id,
            source: 'timesheet',
            crew: crew || ts.crew,
            vessel: ts.vessel,
            crewName: crewNameOf(crew),
            rank: crew?.rank || '',
            vesselName: vesselNameById.get(String(ts.vessel)) || '',
            periodStart: ts.dateRange?.startDate || null,
            periodEnd: ts.dateRange?.endDate || null,
            status: 'submitted',
            notes: ts.file?.fileName ? `Timesheet: ${ts.file.fileName}` : 'Timesheet submitted',
          },
          { source: 'timesheet' }
        )
      );
    });
  }

  return rows.filter(Boolean);
}

function buildDocumentPack({ certificates, assignments, restHours, frameworks, gaps }) {
  const certOk = frameworks.stcw.expired === 0 && frameworks.flag.expired === 0;
  const medicalOk = frameworks.mlc.expired === 0;
  const restOk = restHours.filter((r) => r.status === 'non_compliant').length === 0;
  const assignmentOk = assignments.filter((a) => {
    const s = String(a.status || '').toLowerCase();
    return s === 'expired' || s === 'terminated';
  }).length === 0;

  const sections = [
    {
      key: 'crew_cert_matrix',
      label: 'Crew list with certificate matrix',
      status: certOk ? 'ready' : 'gap',
      count: certificates.length,
      notes: certOk ? 'STCW / COC records current' : 'Expired or missing certificates in tracker',
    },
    {
      key: 'officer_coc_flag',
      label: 'Officer COCs and flag endorsements',
      status: frameworks.flag.expired === 0 ? 'ready' : 'gap',
      count: certificates.filter((c) => classifyCertFramework(c) === 'flag').length,
      notes: frameworks.flag.expired === 0 ? 'Flag endorsements current' : 'Flag endorsement gaps',
    },
    {
      key: 'medical',
      label: 'Medical fitness certificates (MLC / STCW A-I/9)',
      status: medicalOk ? 'ready' : 'gap',
      count: certificates.filter((c) => classifyCertFramework(c) === 'mlc').length,
      notes: medicalOk ? 'Medical records current' : 'Medical certificates expired or missing',
    },
    {
      key: 'stcw_training',
      label: 'STCW training records',
      status: frameworks.stcw.status === 'ready' ? 'ready' : frameworks.stcw.status === 'action_needed' ? 'pending' : 'gap',
      count: certificates.filter((c) => classifyCertFramework(c) === 'stcw').length,
      notes: `${frameworks.stcw.valid} valid / ${frameworks.stcw.total} STCW records`,
    },
    {
      key: 'rest_hours',
      label: 'Rest hour records (MLC 2006)',
      status: restOk ? 'ready' : 'gap',
      count: restHours.length,
      notes: restHours.length ? (restOk ? 'Rest-hour records on file' : 'MLC rest-hour non-compliance') : 'No rest-hour records yet',
    },
    {
      key: 'contracts',
      label: 'Contracts of employment (MLC)',
      status: assignmentOk ? 'ready' : 'gap',
      count: assignments.length,
      notes: assignmentOk ? 'Assignments / SEA on file' : 'Expired or terminated assignments present',
    },
  ];

  const readyCount = sections.filter((s) => s.status === 'ready').length;
  return {
    title: 'STCW / MLC / Flag / PSC Document Pack',
    generatedFrom: 'GET /api/compliance',
    readyCount,
    totalSections: sections.length,
    openGaps: gaps.length,
    sections,
  };
}

function nextVersion(clientId) {
  const key = String(clientId);
  const version = (versions.get(key) || 0) + 1;
  versions.set(key, version);
  return version;
}

function currentVersion(clientId) {
  return versions.get(String(clientId)) || 0;
}

function isVesselBound(scope = {}) {
  return scope.userType === 'vessel' || VESSEL_BOUND_ROLES.includes(scope.role);
}

function resolveScope(query = {}, scope = {}) {
  const bound = isVesselBound(scope);
  const boundVessel = scope.vesselId ? String(scope.vesselId) : null;
  const requested = String(query.vesselId || query.vessel || '').trim();
  let vesselId = null;
  if (bound) {
    vesselId = boundVessel;
  } else if (requested && mongoose.Types.ObjectId.isValid(requested)) {
    vesselId = requested;
  }
  const crewIds = Array.isArray(scope.crewMemberIds)
    ? scope.crewMemberIds.map((id) => String(id)).filter(Boolean)
    : [];
  const requestedCrew = String(query.crewMemberId || query.crewId || '').trim();
  let crewMemberId = null;
  if (requestedCrew && mongoose.Types.ObjectId.isValid(requestedCrew)) {
    if (!crewIds.length || crewIds.includes(requestedCrew)) crewMemberId = requestedCrew;
  }
  return { vesselId, crewMemberId, crewIds, bound };
}

function inVessel(row, vesselId) {
  if (!vesselId) return true;
  const id = row.vesselId ? String(row.vesselId) : '';
  if (id && id === String(vesselId)) return true;
  return false;
}

function inCrew(row, scope) {
  const id = row.crewMemberId || row.crewId || row.crew || null;
  const crewId = id ? String(id) : '';
  if (scope.crewIds.length && crewId && !scope.crewIds.includes(crewId)) return false;
  if (scope.crewMemberId && crewId !== scope.crewMemberId) return false;
  return true;
}

function filterSources(certificates, assignments, restHours, scope) {
  const crewOnVessel = new Set();
  if (scope.vesselId) {
    assignments.forEach((row) => {
      if (row.vesselId && String(row.vesselId) === String(scope.vesselId) && row.crew) {
        crewOnVessel.add(String(row.crew));
      }
    });
  }
  return {
    certificates: certificates.filter((row) => {
      if (!inCrew(row, scope)) return false;
      if (!scope.vesselId) return true;
      if (row.vesselId && String(row.vesselId) === String(scope.vesselId)) return true;
      return !row.vesselId && row.crewMemberId && crewOnVessel.has(String(row.crewMemberId));
    }),
    assignments: assignments.filter((row) => inVessel(row, scope.vesselId) && inCrew({
      ...row,
      crewMemberId: row.crew,
    }, scope)),
    restHours: restHours.filter((row) => {
      if (scope.vesselId && row.vesselId && String(row.vesselId) !== String(scope.vesselId)) return false;
      if (!inCrew({ crewMemberId: row.crewId }, scope)) return false;
      return true;
    }),
  };
}

function itemOf(source, row, issue, kind) {
  return {
    source,
    id: row.id || row._id || null,
    crewMemberId: row.crewMemberId || row.crewId || row.crew || null,
    vesselId: row.vesselId || null,
    crew: row.crewMember || row.crewName || row.crew || '',
    rank: row.rank || '',
    vessel: row.vessel || row.vesselName || '',
    issue,
    kind,
  };
}

function groupKey(vesselId, crewMemberId, area) {
  return `${vesselId || 'fleet'}:${crewMemberId || 'vessel'}:${area}`;
}

function buildRecords({ certificates, assignments, restHours, calculatedAt, version }) {
  const groups = new Map();
  const ensure = (vesselId, crewMemberId, area) => {
    const key = groupKey(vesselId, crewMemberId, area);
    if (!groups.has(key)) {
      groups.set(key, {
        id: `computed:${key}`,
        vesselId: vesselId || null,
        crewMemberId: crewMemberId || null,
        complianceArea: area,
        status: 'completed',
        compliant: true,
        issues: [],
        warnings: [],
        expiringItems: [],
        missingItems: [],
        calculatedAt,
        version,
      });
    }
    return groups.get(key);
  };
  const touch = (record, list, item) => {
    list.push(item);
    record.compliant = false;
    record.status = 'pending';
  };

  certificates.forEach((cert) => {
    const area = classifyCertFramework(cert);
    const record = ensure(cert.vesselId, cert.crewMemberId, area);
    const sev = certSeverity(cert);
    const label = cert.certificateTypeLabel || cert.certificateType || 'Certificate';
    if (cert.status === 'Expired' || (cert.daysLeft != null && cert.daysLeft < 0)) {
      touch(record, record.issues, itemOf('certificate', cert, `${label} expired`, 'expired'));
    } else if (sev === 'critical' || sev === 'high' || cert.status === 'Expiring') {
      const item = itemOf('certificate', cert, `${label} expiring`, 'expiring');
      record.expiringItems.push(item);
      record.warnings.push(item);
      if (sev === 'critical') {
        record.compliant = false;
        record.status = 'pending';
      }
    }
    ensure(cert.vesselId, cert.crewMemberId, 'psc');
    ensure(cert.vesselId, cert.crewMemberId, 'ism');
  });

  const certsByCrew = new Map();
  certificates.forEach((cert) => {
    const id = cert.crewMemberId ? String(cert.crewMemberId) : '';
    if (!id) return;
    if (!certsByCrew.has(id)) certsByCrew.set(id, []);
    certsByCrew.get(id).push(cert);
  });

  assignments.forEach((row) => {
    const record = ensure(row.vesselId, row.crew, 'mlc');
    const status = String(row.status || '').toLowerCase();
    if (status === 'expired' || status === 'terminated') {
      touch(record, record.issues, itemOf('assignment', { ...row, crewMemberId: row.crew }, `Assignment ${status}`, 'assignment'));
    } else if (status === 'expiring') {
      const item = itemOf('assignment', { ...row, crewMemberId: row.crew }, 'Contract expiring', 'assignment');
      record.warnings.push(item);
      record.expiringItems.push(item);
    }
    const crewId = row.crew ? String(row.crew) : '';
    const held = certsByCrew.get(crewId) || [];
    const areas = new Set(held.map((cert) => classifyCertFramework(cert)));
    if (crewId && !areas.has('stcw')) {
      const missing = ensure(row.vesselId, crewId, 'stcw');
      touch(missing, missing.missingItems, itemOf('certificate', { ...row, crewMemberId: crewId }, 'Required STCW certificate missing', 'missing'));
      missing.issues.push(missing.missingItems[missing.missingItems.length - 1]);
    }
    if (crewId && !areas.has('flag') && /master|officer|engineer|chief/.test(String(row.rank || '').toLowerCase())) {
      const missing = ensure(row.vesselId, crewId, 'flag');
      touch(missing, missing.missingItems, itemOf('certificate', { ...row, crewMemberId: crewId }, 'Required flag endorsement missing', 'missing'));
      missing.issues.push(missing.missingItems[missing.missingItems.length - 1]);
    }
    if (crewId && !areas.has('mlc')) {
      const missing = ensure(row.vesselId, crewId, 'mlc');
      if (!missing.missingItems.some((item) => item.kind === 'missing')) {
        touch(missing, missing.missingItems, itemOf('certificate', { ...row, crewMemberId: crewId }, 'Required MLC medical certificate missing', 'missing'));
        missing.issues.push(missing.missingItems[missing.missingItems.length - 1]);
      }
    }
  });

  restHours.forEach((row) => {
    const record = ensure(row.vesselId, row.crewId, 'mlc');
    const restRecord = ensure(row.vesselId, row.crewId, 'rest_hours');
    if (row.status === 'non_compliant') {
      const item = itemOf('resthours', row, 'MLC rest-hour non-compliance', 'rest_hours');
      touch(record, record.issues, item);
      touch(restRecord, restRecord.issues, item);
    } else if (row.status === 'warning') {
      const item = itemOf('resthours', row, 'Rest hours approaching MLC limit', 'rest_hours');
      record.warnings.push(item);
      restRecord.warnings.push(item);
    }
  });

  const records = [...groups.values()];
  records.forEach((record) => {
    if (record.complianceArea === 'psc' || record.complianceArea === 'ism') {
      const related = records.filter((row) => (
        row !== record
        && String(row.vesselId || '') === String(record.vesselId || '')
        && String(row.crewMemberId || '') === String(record.crewMemberId || '')
        && row.complianceArea !== 'psc'
        && row.complianceArea !== 'ism'
      ));
      related.forEach((row) => {
        record.issues.push(...row.issues);
        record.warnings.push(...row.warnings);
        record.expiringItems.push(...row.expiringItems);
        record.missingItems.push(...row.missingItems);
      });
      record.compliant = record.issues.length === 0 && record.missingItems.length === 0;
      record.status = record.compliant ? 'completed' : 'pending';
    }
  });
  return records;
}

function summarize(records, certificates, assignments, restHours) {
  const vessels = new Set();
  const nonCompliantVessels = new Set();
  records.forEach((row) => {
    if (!row.vesselId) return;
    vessels.add(String(row.vesselId));
    if (!row.compliant) nonCompliantVessels.add(String(row.vesselId));
  });
  return {
    vessels: vessels.size,
    compliantVessels: Math.max(0, vessels.size - nonCompliantVessels.size),
    nonCompliantVessels: nonCompliantVessels.size,
    expiringCertificates: certificates.filter((row) => row.status === 'Expiring' || (row.daysLeft != null && row.daysLeft >= 0 && row.daysLeft <= 90)).length,
    expiredCertificates: certificates.filter((row) => row.status === 'Expired' || (row.daysLeft != null && row.daysLeft < 0)).length,
    missingCertificates: records.reduce((sum, row) => sum + row.missingItems.length, 0),
    restHourIssues: restHours.filter((row) => row.status === 'non_compliant').length,
    assignmentIssues: assignments.filter((row) => {
      const status = String(row.status || '').toLowerCase();
      return status === 'expired' || status === 'terminated' || status === 'expiring';
    }).length,
    openIssues: records.filter((row) => row.status === 'pending').length,
  };
}

async function historyFor(clientId, records) {
  const clientOid = oid(clientId);
  if (!clientOid) return [];
  const logs = await AuditLog.find({
    entityType: { $in: ['assignment', 'crew'] },
    action: { $in: ['create', 'update'] },
  })
    .sort({ timestamp: -1 })
    .limit(50)
    .lean();
  return logs.map((log) => ({
    id: String(log._id),
    source: log.entityType,
    sourceId: log.entityId ? String(log.entityId) : null,
    action: log.action,
    at: log.timestamp,
    trace: 'audit',
    status: 'completed',
  })).filter((row) => records.some((record) => (
    record.compliant && (
      !row.sourceId
      || record.issues.some((issue) => String(issue.id) === row.sourceId)
      || String(record.crewMemberId || '') === row.sourceId
    )
  )) || records.some((record) => record.compliant));
}

function stripClientOwnedFields(body = {}) {
  const clean = { ...(body || {}) };
  CLIENT_OWNED_FIELDS.forEach((key) => {
    delete clean[key];
  });
  return clean;
}

/**
 * GET /api/compliance — shared Readiness Check + Document Pack payload.
 * Computed from Certificate, Assignment, and RestHours. Nothing is persisted.
 */
async function getCompliance(clientId, query = {}, scope = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const resolved = resolveScope(query, scope);
  const [allCertificates, allAssignments, allRestHours] = await Promise.all([
    listClientCertificates(clientOid, {}),
    listAssignments(clientOid, { includeDeployments: true }),
    listRestHours(clientOid),
  ]);
  const scoped = filterSources(allCertificates, allAssignments, allRestHours, resolved);
  const certificates = scoped.certificates;
  const assignments = scoped.assignments;
  const restHours = scoped.restHours;

  const frameworks = {
    stcw: frameworkBucket(),
    mlc: frameworkBucket(),
    flag: frameworkBucket(),
    psc: frameworkBucket(),
  };

  const gaps = [];

  certificates.forEach((cert) => {
    const fw = classifyCertFramework(cert);
    const bucket = frameworks[fw] || frameworks.stcw;
    bucket.total += 1;
    const sev = certSeverity(cert);
    if (sev === 'critical' && (cert.status === 'Expired' || (cert.daysLeft != null && cert.daysLeft < 0))) {
      bucket.expired += 1;
      bucket.gaps += 1;
      gaps.push({
        source: 'certificate',
        framework: fw,
        crew: cert.crewMember,
        rank: cert.rank,
        vessel: cert.vessel || '',
        issue: `${cert.certificateTypeLabel || cert.certificateType || 'Certificate'} expired`,
        impact: 'critical',
        requiredBy: 'Immediately',
      });
    } else if (sev === 'critical' || sev === 'high') {
      bucket.expiring += 1;
      if (sev === 'critical') bucket.gaps += 1;
      gaps.push({
        source: 'certificate',
        framework: fw,
        crew: cert.crewMember,
        rank: cert.rank,
        vessel: cert.vessel || '',
        issue: `${cert.certificateTypeLabel || cert.certificateType || 'Certificate'} expiring${cert.daysLeft != null ? ` in ${cert.daysLeft}d` : ''}`,
        impact: sev === 'critical' ? 'critical' : 'high',
        requiredBy: cert.expiryDate || 'Before next voyage',
      });
    } else {
      bucket.valid += 1;
    }
  });

  assignments.forEach((a) => {
    frameworks.mlc.total += 1;
    const status = String(a.status || '').toLowerCase();
    if (status === 'expired' || status === 'terminated') {
      frameworks.mlc.expired += 1;
      frameworks.mlc.gaps += 1;
      gaps.push({
        source: 'assignment',
        framework: 'mlc',
        crew: a.crewMember || a.crewMemberFull,
        rank: a.rank,
        vessel: a.vessel || '',
        issue: `Assignment / SEA ${status}`,
        impact: 'high',
        requiredBy: a.endDate || 'Before next voyage',
      });
    } else if (status === 'expiring') {
      frameworks.mlc.expiring += 1;
      gaps.push({
        source: 'assignment',
        framework: 'mlc',
        crew: a.crewMember || a.crewMemberFull,
        rank: a.rank,
        vessel: a.vessel || '',
        issue: 'Contract expiring',
        impact: 'medium',
        requiredBy: a.endDate || 'Renewal window',
      });
    } else {
      frameworks.mlc.valid += 1;
    }
  });

  restHours.forEach((r) => {
    frameworks.mlc.total += 1;
    if (r.status === 'non_compliant') {
      frameworks.mlc.expired += 1;
      frameworks.mlc.gaps += 1;
      gaps.push({
        source: 'resthours',
        framework: 'mlc',
        crew: r.crewName,
        rank: r.rank,
        vessel: r.vesselName,
        issue: 'MLC rest-hour non-compliance',
        impact: 'critical',
        requiredBy: 'Immediately',
      });
    } else if (r.status === 'warning') {
      frameworks.mlc.expiring += 1;
      gaps.push({
        source: 'resthours',
        framework: 'mlc',
        crew: r.crewName,
        rank: r.rank,
        vessel: r.vesselName,
        issue: 'Rest hours approaching MLC limit',
        impact: 'high',
        requiredBy: 'This period',
      });
    } else {
      frameworks.mlc.valid += 1;
    }
  });

  scoreBucket(frameworks.stcw);
  scoreBucket(frameworks.mlc);
  scoreBucket(frameworks.flag);

  // PSC readiness is the combined STCW + MLC + Flag picture (same backend data)
  frameworks.psc.total = frameworks.stcw.total + frameworks.mlc.total + frameworks.flag.total;
  frameworks.psc.valid = frameworks.stcw.valid + frameworks.mlc.valid + frameworks.flag.valid;
  frameworks.psc.expiring = frameworks.stcw.expiring + frameworks.mlc.expiring + frameworks.flag.expiring;
  frameworks.psc.expired = frameworks.stcw.expired + frameworks.mlc.expired + frameworks.flag.expired;
  frameworks.psc.gaps = frameworks.stcw.gaps + frameworks.mlc.gaps + frameworks.flag.gaps;
  scoreBucket(frameworks.psc);

  const overall = overallFromFrameworks(frameworks);
  const documentPack = buildDocumentPack({
    certificates,
    assignments,
    restHours,
    frameworks,
    gaps,
  });

  const section = String(query.section || query.view || '').toLowerCase().replace(/[^a-z]+/g, '');
  const calculatedAt = new Date().toISOString();
  const version = currentVersion(clientOid);
  let records = buildRecords({ certificates, assignments, restHours, calculatedAt, version });
  const area = String(query.complianceArea || query.area || '').toLowerCase();
  if (area) records = records.filter((row) => row.complianceArea === area);
  const statusQuery = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true || statusQuery === 'completed';
  if (statusQuery === 'pending') {
    records = roleAllowed(scope.role, PENDING_VIEW_ROLES) || scope.userType === 'admin'
      ? records.filter((row) => row.status === 'pending')
      : [];
  } else if (statusQuery === 'completed') {
    records = roleAllowed(scope.role, COMPLETED_VIEW_ROLES) || scope.userType === 'admin'
      ? records.filter((row) => row.status === 'completed')
      : [];
  }
  const history = includeHistory && (roleAllowed(scope.role, COMPLETED_VIEW_ROLES) || scope.userType === 'admin')
    ? await historyFor(clientOid, records.length ? records : buildRecords({ certificates, assignments, restHours, calculatedAt, version }))
    : [];
  const summary = summarize(records, certificates, assignments, restHours);
  const payload = {
    readiness: {
      overallPercent: overall.percent,
      status: overall.status,
      frameworks,
      gaps,
    },
    records,
    history,
    summary,
    calculatedAt,
    version,
    compliant: records.every((row) => row.compliant),
    certificates,
    assignments: assignments.map((row) => {
      const copy = { ...row };
      delete copy.wageUSD;
      return copy;
    }),
    restHours,
    documentPack,
    sources: ['certificate', 'assignment', 'resthours'],
    scope: {
      vesselId: resolved.vesselId,
      crewMemberId: resolved.crewMemberId,
      vesselBound: resolved.bound,
    },
  };

  // Same GET for both UI tabs — optional section filter still returns shared data
  if (section === 'documentpack' || section === 'pack' || section === 'generatedocumentpack') {
    payload.view = 'document_pack';
  } else {
    payload.view = 'readiness';
  }

  return {
    ok: true,
    data: payload,
  };
}

async function publishComplianceChange(clientId, meta = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) return null;
  const version = nextVersion(clientOid);
  const calculatedAt = new Date().toISOString();
  let snapshot;
  try {
    snapshot = await getCompliance(clientOid, {
      vesselId: meta.vesselId || undefined,
    }, {});
  } catch (error) {
    snapshot = null;
  }
  const records = snapshot?.data?.records || [];
  const scoped = meta.vesselId
    ? records.filter((row) => !row.vesselId || String(row.vesselId) === String(meta.vesselId))
    : records;
  const compliant = scoped.length ? scoped.every((row) => row.compliant) : true;
  const warnings = scoped.some((row) => row.warnings.length > 0);
  const key = `${String(clientOid)}:${meta.vesselId || 'fleet'}`;
  const previous = lastCompliant.has(key) ? lastCompliant.get(key) : null;
  lastCompliant.set(key, compliant);
  let event = COMPLIANCE_EVENTS.UPDATED;
  if (previous === false && compliant) event = COMPLIANCE_EVENTS.RESTORED;
  else if (!compliant) event = COMPLIANCE_EVENTS.NON_COMPLIANT;
  else if (warnings) event = COMPLIANCE_EVENTS.WARNING;
  const payload = {
    clientId: String(clientOid),
    vesselId: meta.vesselId ? String(meta.vesselId) : null,
    crewMemberId: meta.crewMemberId ? String(meta.crewMemberId) : null,
    source: meta.source || 'compliance',
    compliant,
    issueCount: scoped.reduce((sum, row) => sum + row.issues.length, 0),
    warningCount: scoped.reduce((sum, row) => sum + row.warnings.length, 0),
    calculatedAt,
    version,
    event,
  };
  try {
    const { emitComplianceEvent } = require('./socketService');
    emitComplianceEvent(event, payload);
  } catch (error) {
    console.warn('[compliance] socket emit failed:', error.message);
  }
  return payload;
}

module.exports = {
  COMPLIANCE_WRITE_ROLES,
  COMPLIANCE_READ_ROLES,
  COMPLIANCE_PRIMARY_ROLES,
  COMPLIANCE_EVENTS,
  PENDING_VIEW_ROLES,
  COMPLETED_VIEW_ROLES,
  CLIENT_OWNED_FIELDS,
  roleAllowed,
  getCompliance,
  listRestHours,
  classifyCertFramework,
  stripClientOwnedFields,
  publishComplianceChange,
  isVesselBound,
};
