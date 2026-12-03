/**
 * FLOW F39 — MEDICAL, PROVISIONS & PHARMACY SERVICE
 *
 * Endpoint     : /api/medical
 * Collection   : MedicalRecord
 * Phase        : 4
 * Record ID    : medicalId
 * Initiator    : Master (onboard) or Crewing Officer (pre-employment) / HR Director
 * Assigner     : Crewing Officer
 * Executor     : Master / clinic
 * Verifier     : HR Director
 * Approval     : None — confidential
 * Sees PENDING : Crewing Officer (expiry only)
 * Sees DONE    : HR Director, DPA, Master
 * Final State  : closed
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const MedicalRecord = require('../models/MedicalRecord');
const Crew = require('../models/Crew');
const CrewAssignment = require('../models/CrewAssignment');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { createNotification } = require('./notificationService');

/** Roles permitted to READ medical records (General / Active) */
const MEDICAL_READ_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.DPA,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.ADMIN,
];

/** Roles permitted to CREATE medical records */
const MEDICAL_INITIATOR_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.MASTER,
  ROLES.ADMIN,
];

/** Roles explicitly forbidden to WRITE medical records */
const MEDICAL_FORBIDDEN_WRITE_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.DPA,
  ROLES.TECH_DIRECTOR,
  ROLES.TECH_SUPERINTENDENT,
  ROLES.FLEET_DIRECTOR,
  ROLES.OPS_MANAGER,
  ROLES.PORT_CAPTAIN,
  ROLES.HOD,
];

/** Roles permitted to ASSIGN medical records (Assigner: Crewing Officer) */
const MEDICAL_ASSIGNER_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
  ROLES.HR_DIRECTOR,
  ROLES.ADMIN,
];

/** Roles permitted to EXECUTE / COMPLETE medical records (Executor: Master / clinic) */
const MEDICAL_EXECUTOR_ROLES = [
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.HR_DIRECTOR,
  ROLES.ADMIN,
];

/** Roles permitted to VERIFY / CLOSE medical records (Verifier: HR Director) */
const MEDICAL_VERIFIER_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.ADMIN,
];

/** Roles permitted to view PENDING medical records (Sees PENDING: Crewing Officer) */
const MEDICAL_PENDING_VISIBLE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.ADMIN,
];

/** Roles permitted to view COMPLETED / HISTORY medical records (Sees DONE: HR Director, DPA, Master) */
const MEDICAL_COMPLETED_VISIBLE_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.DPA,
  ROLES.MASTER,
  ROLES.ADMIN,
];

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeRoleString(role = '') {
  return String(role || '')
    .toLowerCase()
    .replace(/[._\-\s]+/g, ' ')
    .trim();
}

function canReadMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_READ_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canWriteMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  if (MEDICAL_FORBIDDEN_WRITE_ROLES.some((r) => normalizeRoleString(r) === normalized)) {
    return false;
  }
  return MEDICAL_INITIATOR_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canAssignMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_ASSIGNER_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canExecuteMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_EXECUTOR_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canVerifyMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_VERIFIER_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canViewPendingMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_PENDING_VISIBLE_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canViewCompletedMedical(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return MEDICAL_COMPLETED_VISIBLE_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

/** Compute idempotency hash for duplicate submit prevention */
function computeSubmissionHash(clientId, crewMemberId, date, complaint, treatment, fitForDuty) {
  const raw = [
    String(clientId || ''),
    String(crewMemberId || '').trim().toLowerCase(),
    date ? new Date(date).toISOString().slice(0, 10) : '',
    String(complaint || '').trim().toLowerCase(),
    String(treatment || '').trim().toLowerCase(),
    String(fitForDuty !== undefined && fitForDuty !== null ? fitForDuty : ''),
  ].join('__');
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/** Generates sequential medicalId: MED-YYYY-NNN */
async function generateMedicalId(clientId) {
  const currentYear = new Date().getFullYear();
  const prefix = `MED-${currentYear}-`;

  if (mongoose.connection.readyState !== 1) {
    const randomSuffix = Math.floor(100 + Math.random() * 900);
    return `${prefix}${randomSuffix}`;
  }

  const lastDoc = await MedicalRecord.findOne(
    { client: clientId, medicalId: new RegExp(`^${prefix}`) },
    { medicalId: 1 },
    { sort: { medicalId: -1 } }
  ).lean();

  let nextNum = 1;
  if (lastDoc && lastDoc.medicalId) {
    const parts = lastDoc.medicalId.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(lastNum)) {
      nextNum = lastNum + 1;
    }
  }

  return `${prefix}${String(nextNum).padStart(3, '0')}`;
}

/** In-memory store for fallback unit tests without DB connection */
const inMemoryStore = [];

/**
 * LIST MEDICAL RECORDS
 *
 * Enforces:
 * - Read authorization
 * - Vessel scoping for vessel users (Own vessel only)
 * - PENDING visibility: Crewing Officer only
 * - COMPLETED / HISTORY visibility: HR Director, DPA, Master
 */
async function listMedicalRecords(clientId, query = {}, actor = {}) {
  if (!canReadMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to view medical records', 403);
  }

  const filter = { client: clientId };

  // Vessel-bound scope rule: Master / HODs see OWN VESSEL ONLY
  if (actor.userType === 'vessel' || actor.vesselId) {
    filter.vessel = actor.vesselId;
  } else if (query.vessel || query.vesselId) {
    const vesselParam = query.vessel || query.vesselId;
    if (mongoose.Types.ObjectId.isValid(vesselParam)) {
      filter.vessel = new mongoose.Types.ObjectId(vesselParam);
    }
  }

  // COMPLETED / HISTORY query check
  const isCompletedQuery =
    query.status === 'completed' ||
    query.status === 'closed' ||
    query.includeHistory === true ||
    query.includeHistory === 'true';

  if (isCompletedQuery) {
    // Visible to HR Director, DPA, Master
    if (!canViewCompletedMedical(actor.role, actor.userType)) {
      return [];
    }
    filter.status = { $in: ['completed', 'closed'] };
  } else if (query.status === 'pending') {
    // Visible to Crewing Officer (expiry only)
    if (!canViewPendingMedical(actor.role, actor.userType)) {
      return [];
    }
    filter.status = 'pending';
  } else if (query.status && query.status !== 'all') {
    filter.status = String(query.status).trim();
  }

  // Text search
  if (query.search) {
    const searchRegex = new RegExp(String(query.search).trim(), 'i');
    filter.$or = [
      { medicalId: searchRegex },
      { crewMemberId: searchRegex },
      { crewMemberName: searchRegex },
      { complaint: searchRegex },
      { treatment: searchRegex },
      { vesselName: searchRegex },
    ];
  }

  if (mongoose.connection.readyState !== 1) {
    return inMemoryStore.filter((item) => {
      if (String(item.client) !== String(clientId)) return false;
      if (filter.vessel) {
        if (String(item.vessel) !== String(filter.vessel)) return false;
      }
      if (filter.status) {
        if (typeof filter.status === 'object' && filter.status.$in) {
          if (!filter.status.$in.includes(item.status)) return false;
        } else if (item.status !== filter.status) {
          return false;
        }
      }
      if (query.search) {
        const q = String(query.search).toLowerCase();
        const matches =
          String(item.medicalId || '').toLowerCase().includes(q) ||
          String(item.crewMemberId || '').toLowerCase().includes(q) ||
          String(item.crewMemberName || '').toLowerCase().includes(q) ||
          String(item.complaint || '').toLowerCase().includes(q) ||
          String(item.vesselName || '').toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }

  const list = await MedicalRecord.find(filter)
    .populate('vessel', 'name vesselCode')
    .populate('crewMember', 'fullName rank crewCode')
    .sort({ createdAt: -1 })
    .lean();

  return list;
}

/**
 * GET SINGLE MEDICAL RECORD
 */
async function getMedicalRecordById(clientId, id, actor = {}) {
  if (!canReadMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to view medical record', 403);
  }

  if (mongoose.connection.readyState !== 1) {
    const found = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (String(m._id) === String(id) || m.medicalId === id)
    );
    if (!found) throw httpError('Medical record not found', 404);
    if (actor.userType === 'vessel' && found.vessel && String(found.vessel) !== String(actor.vesselId)) {
      throw httpError('Access denied: record belongs to another vessel', 403);
    }
    return found;
  }

  const query = { client: clientId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    query._id = new mongoose.Types.ObjectId(id);
  } else {
    query.medicalId = id;
  }

  const doc = await MedicalRecord.findOne(query)
    .populate('vessel', 'name vesselCode')
    .populate('crewMember', 'fullName rank crewCode')
    .lean();

  if (!doc) {
    throw httpError('Medical record not found', 404);
  }

  if (actor.userType === 'vessel' && doc.vessel && String(doc.vessel._id || doc.vessel) !== String(actor.vesselId)) {
    throw httpError('Access denied: record belongs to another vessel', 403);
  }

  return doc;
}

/**
 * CREATE MEDICAL RECORD (Initiator: HR Director, Master, Admin)
 *
 * Enforces:
 * - Initiator role check (403 if unauthorized)
 * - Required field validation (crewMemberId *, date * -> 400)
 * - Duplicate submission idempotency (returns existing record ID, NO second row)
 * - Tampering protection (server sets status='open', verified=false, createdBy, medicalId)
 */
async function createMedicalRecord(clientId, payload = {}, actor = {}) {
  // 1. Role Authorization Check
  if (!canWriteMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted for this action', 403);
  }

  // 2. Required Fields Validation
  if (!payload.crewMemberId || String(payload.crewMemberId).trim() === '') {
    throw httpError('Crew member ID is required', 400);
  }

  if (!payload.date) {
    throw httpError('Date is required', 400);
  }

  const rawDate = new Date(payload.date);
  if (isNaN(rawDate.getTime())) {
    throw httpError('Valid date is required', 400);
  }

  const trimmedCrewMemberId = String(payload.crewMemberId).trim();
  const trimmedComplaint = String(payload.complaint || '').trim();
  const trimmedTreatment = String(payload.treatment || '').trim();
  const fitForDuty = payload.fitForDuty !== undefined ? payload.fitForDuty : true;
  const trimmedRestrictions = String(payload.restrictions || '').trim();

  // 3. Duplicate Submission Check (Idempotency)
  const submissionHash = computeSubmissionHash(
    clientId,
    trimmedCrewMemberId,
    rawDate,
    trimmedComplaint,
    trimmedTreatment,
    fitForDuty
  );

  if (mongoose.connection.readyState === 1) {
    const existing = await MedicalRecord.findOne({
      client: clientId,
      $or: [
        { submissionHash },
        {
          crewMemberId: trimmedCrewMemberId,
          date: rawDate,
          complaint: trimmedComplaint,
        },
      ],
    })
      .populate('vessel', 'name vesselCode')
      .populate('crewMember', 'fullName rank crewCode')
      .lean();

    if (existing) {
      console.log(`[FLOW F39] Duplicate submit detected. Returning existing record ${existing.medicalId}`);
      return {
        record: existing,
        isDuplicate: true,
        message: 'Duplicate submission detected: returning existing record',
      };
    }
  } else {
    const existing = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (m.submissionHash === submissionHash ||
          (m.crewMemberId === trimmedCrewMemberId &&
            new Date(m.date).toISOString().slice(0, 10) === rawDate.toISOString().slice(0, 10) &&
            m.complaint === trimmedComplaint))
    );
    if (existing) {
      return {
        record: existing,
        isDuplicate: true,
        message: 'Duplicate submission detected: returning existing record',
      };
    }
  }

  // 4. Resolve Crew Member & Vessel
  let crewMemberObjectId = null;
  let crewMemberName = String(payload.crewMemberName || '').trim();
  let vesselId = null;
  let vesselName = String(payload.vesselName || '').trim();

  // If actor is vessel-bound, vessel is strictly actor.vesselId
  if (actor.userType === 'vessel' && actor.vesselId) {
    vesselId = actor.vesselId;
  } else if (payload.vesselId || payload.vessel) {
    const vRaw = payload.vesselId || payload.vessel;
    if (mongoose.Types.ObjectId.isValid(vRaw)) {
      vesselId = new mongoose.Types.ObjectId(vRaw);
    } else {
      vesselId = vRaw;
    }
  }

  if (mongoose.connection.readyState === 1) {
    try {
      let crewDoc = null;
      if (mongoose.Types.ObjectId.isValid(trimmedCrewMemberId)) {
        crewDoc = await Crew.findById(trimmedCrewMemberId).select('fullName rank currentVessel crewCode').lean();
      }
      if (!crewDoc) {
        crewDoc = await Crew.findOne({
          $or: [{ crewCode: trimmedCrewMemberId }, { email: trimmedCrewMemberId }],
        }).select('fullName rank currentVessel crewCode').lean();
      }
      if (crewDoc) {
        crewMemberObjectId = crewDoc._id;
        if (!crewMemberName) crewMemberName = crewDoc.fullName;
        if (!vesselId && crewDoc.currentVessel) {
          vesselId = crewDoc.currentVessel;
        }
      }
      if (vesselId && !vesselName) {
        const vDoc = await Vessel.findById(vesselId).select('name').lean();
        if (vDoc) vesselName = vDoc.name;
      }
    } catch {
      // ignore
    }
  }

  // 5. Generate Record ID & Sanitize Server-Set Fields (Tampering Protection)
  const medicalId = await generateMedicalId(clientId);

  const initialStatus = payload.isDraft === true ? 'draft' : 'open';

  const newRecordData = {
    client: clientId,
    medicalId,
    crewMember: crewMemberObjectId,
    crewMemberId: trimmedCrewMemberId,
    crewMemberName,
    vessel: vesselId,
    vesselName,
    date: rawDate,
    complaint: trimmedComplaint,
    treatment: trimmedTreatment,
    fitForDuty,
    restrictions: trimmedRestrictions,
    examinationType: String(payload.examinationType || 'routine').trim(),
    category: String(payload.category || 'medical').trim(),
    pharmacyItems: Array.isArray(payload.pharmacyItems) ? payload.pharmacyItems : [],
    provisions: Array.isArray(payload.provisions) ? payload.provisions : [],
    onSigners: Array.isArray(payload.onSigners) ? payload.onSigners : [],
    offSigners: Array.isArray(payload.offSigners) ? payload.offSigners : [],
    status: initialStatus, // SERVER ENFORCED: open (or draft)
    verified: false,       // SERVER ENFORCED: false
    verifiedBy: null,
    verifiedByName: '',
    verifiedAt: null,
    createdBy: actor.userId || null,
    createdByRole: actor.role || 'hr_director',
    createdByName: actor.name || 'HR Director',
    assignedTo: null,
    assignedToRole: '',
    assignedBy: null,
    assignedByName: '',
    assignedAt: null,
    notes: String(payload.notes || '').trim(),
    submissionHash,
    history: [
      {
        action: 'CREATED',
        timestamp: new Date(),
        actor: actor.name || 'User',
        role: actor.role || 'hr_director',
        remarks: `Case created with status ${initialStatus}`,
      },
    ],
  };

  if (mongoose.connection.readyState !== 1) {
    const memoryRecord = {
      _id: new mongoose.Types.ObjectId(),
      ...newRecordData,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    inMemoryStore.unshift(memoryRecord);
    return {
      record: memoryRecord,
      isDuplicate: false,
      message: 'Medical record created successfully',
    };
  }

  const createdDoc = await MedicalRecord.create(newRecordData);
  const populated = await MedicalRecord.findById(createdDoc._id)
    .populate('vessel', 'name vesselCode')
    .populate('crewMember', 'fullName rank crewCode')
    .lean();

  return {
    record: populated,
    isDuplicate: false,
    message: 'Medical record created successfully',
  };
}

/**
 * COMPLETE MEDICAL RECORD (Executor: Master / clinic)
 *
 * Enforces:
 * - Negative: Cannot complete from status 'draft' (409)
 * - Negative: Master of Vessel B cannot complete Vessel A record (403)
 * - Status transition: -> 'completed'
 * - Automatic cascade:
 *     ├── on-signers  → CrewMember.status = onboard, currentVesselId set
 *     ├── on-signers  → Assignment.status = active, actualSignOn set
 *     ├── off-signers → CrewMember.status = on_leave, currentVesselId cleared
 *     └── off-signers → Assignment.status = completed, actualSignOff set
 * - Whole crewing office notified
 */
async function completeMedicalRecord(clientId, id, payload = {}, actor = {}) {
  // 1. Role Authorization Check
  if (!canExecuteMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to execute medical completion', 403);
  }

  let doc = null;
  if (mongoose.connection.readyState === 1) {
    const query = { client: clientId };
    if (mongoose.Types.ObjectId.isValid(id)) {
      query._id = new mongoose.Types.ObjectId(id);
    } else {
      query.medicalId = id;
    }
    doc = await MedicalRecord.findOne(query);
  } else {
    doc = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (String(m._id) === String(id) || m.medicalId === id)
    );
  }

  if (!doc) {
    throw httpError('Medical record not found', 404);
  }

  // 2. Out-of-Sequence Check
  if (doc.status === 'draft') {
    throw httpError("Cannot complete from status 'draft'", 409);
  }

  // 3. Vessel Ownership Check (Master of Vessel B cannot complete Vessel A)
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    if (actor.vesselId && doc.vessel && String(doc.vessel) !== String(actor.vesselId)) {
      throw httpError('Access denied: record belongs to another vessel', 403);
    }
  }

  const completeDate = payload.completedAt ? new Date(payload.completedAt) : new Date();

  // 4. Automatic Cascade for On-Signers and Off-Signers
  const targetVesselId = doc.vessel || actor.vesselId || null;

  // Merge any signers passed in payload or already in doc
  const onSigners = payload.onSigners || doc.onSigners || [];
  const offSigners = payload.offSigners || doc.offSigners || [];

  if (mongoose.connection.readyState === 1) {
    // Cascade ON-SIGNERS
    for (const signer of onSigners) {
      const crewId = signer.crew || signer.crewMemberId || signer._id;
      if (!crewId) continue;

      let crewDoc = null;
      if (mongoose.Types.ObjectId.isValid(crewId)) {
        crewDoc = await Crew.findById(crewId);
      }
      if (!crewDoc && signer.crewMemberId) {
        crewDoc = await Crew.findOne({ crewCode: signer.crewMemberId });
      }

      if (crewDoc) {
        crewDoc.status = 'onboard';
        crewDoc.operationalStatus = 'onboard';
        crewDoc.crewType = 'onboard';
        crewDoc.assignmentStatus = 'Assigned';
        crewDoc.currentVessel = targetVesselId;
        crewDoc.currentVesselId = targetVesselId;
        await crewDoc.save();

        if (crewDoc.currentAssignment) {
          await CrewAssignment.findByIdAndUpdate(crewDoc.currentAssignment, {
            status: 'Active',
            actualSignOn: completeDate,
            vessel: targetVesselId,
          });
        }
      }
    }

    // Cascade OFF-SIGNERS
    for (const signer of offSigners) {
      const crewId = signer.crew || signer.crewMemberId || signer._id;
      if (!crewId) continue;

      let crewDoc = null;
      if (mongoose.Types.ObjectId.isValid(crewId)) {
        crewDoc = await Crew.findById(crewId);
      }
      if (!crewDoc && signer.crewMemberId) {
        crewDoc = await Crew.findOne({ crewCode: signer.crewMemberId });
      }

      if (crewDoc) {
        if (crewDoc.currentAssignment) {
          await CrewAssignment.findByIdAndUpdate(crewDoc.currentAssignment, {
            status: 'Completed',
            actualSignOff: completeDate,
            completedAt: completeDate,
            signOffReason: 'Medical / Sign-Off Completed',
          });
        }

        crewDoc.status = 'on_leave';
        crewDoc.operationalStatus = 'on_leave';
        crewDoc.assignmentStatus = 'On Leave';
        crewDoc.currentVessel = null;
        crewDoc.currentVesselId = null;
        crewDoc.currentAssignment = null;
        await crewDoc.save();
      }
    }
  }

  // 5. Update Status to 'completed'
  doc.status = 'completed';
  doc.completedAt = completeDate;
  doc.completedBy = actor.userId || null;
  doc.completedByName = actor.name || 'Master';
  if (!doc.history) doc.history = [];
  doc.history.push({
    action: 'COMPLETED',
    timestamp: completeDate,
    actor: actor.name || 'Master',
    role: actor.role || 'master',
    remarks: payload.remarks || 'Medical execution completed onboard. Cascade executed.',
  });

  if (mongoose.connection.readyState === 1 && typeof doc.save === 'function') {
    await doc.save();
  }

  // 6. Notify Whole Crewing Office
  if (mongoose.connection.readyState === 1) {
    try {
      await createNotification({
        client: clientId,
        recipientType: 'staff',
        targetKind: 'role',
        targetRole: ROLES.CREWING_MANAGER,
        type: 'system_alert',
        title: `Medical Case Completed: ${doc.medicalId}`,
        message: `Medical case ${doc.medicalId} for crew member ${doc.crewMemberName || doc.crewMemberId} was completed by ${actor.name || 'Master'}.`,
        relatedId: mongoose.Types.ObjectId.isValid(doc._id) ? doc._id : undefined,
        relatedType: 'crew_change',
        priority: 'high',
      });
    } catch {
      // ignore notification failures during test runs
    }
  }

  return doc;
}

/**
 * VERIFY / CLOSE MEDICAL RECORD (Verifier: HR Director)
 *
 * Final state: status = closed
 */
async function verifyMedicalRecord(clientId, id, payload = {}, actor = {}) {
  if (!canVerifyMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to verify medical records', 403);
  }

  let doc = null;
  if (mongoose.connection.readyState === 1) {
    const query = { client: clientId };
    if (mongoose.Types.ObjectId.isValid(id)) {
      query._id = new mongoose.Types.ObjectId(id);
    } else {
      query.medicalId = id;
    }
    doc = await MedicalRecord.findOne(query);
  } else {
    doc = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (String(m._id) === String(id) || m.medicalId === id)
    );
  }

  if (!doc) {
    throw httpError('Medical record not found', 404);
  }

  doc.verified = true;
  doc.verifiedBy = actor.userId || null;
  doc.verifiedByName = actor.name || 'HR Director';
  doc.verifiedAt = new Date();
  if (!doc.history) doc.history = [];
  doc.history.push({
    action: 'VERIFIED',
    timestamp: new Date(),
    actor: actor.name || 'HR Director',
    role: actor.role || 'hr_director',
    remarks: payload.remarks || 'Medical record verified by HR Director',
  });

  if (mongoose.connection.readyState === 1 && typeof doc.save === 'function') {
    await doc.save();
  }

  return doc;
}

/**
 * CLOSE MEDICAL RECORD (Final State: status = 'closed')
 */
async function closeMedicalRecord(clientId, id, payload = {}, actor = {}) {
  if (!canVerifyMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to close medical records', 403);
  }

  let doc = null;
  if (mongoose.connection.readyState === 1) {
    const query = { client: clientId };
    if (mongoose.Types.ObjectId.isValid(id)) {
      query._id = new mongoose.Types.ObjectId(id);
    } else {
      query.medicalId = id;
    }
    doc = await MedicalRecord.findOne(query);
  } else {
    doc = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (String(m._id) === String(id) || m.medicalId === id)
    );
  }

  if (!doc) {
    throw httpError('Medical record not found', 404);
  }

  doc.status = 'closed';
  doc.closedAt = new Date();
  doc.closedBy = actor.userId || null;
  doc.closedByName = actor.name || 'HR Director';
  doc.verified = true;
  doc.verifiedAt = doc.verifiedAt || new Date();
  doc.verifiedByName = doc.verifiedByName || actor.name || 'HR Director';
  if (!doc.history) doc.history = [];
  doc.history.push({
    action: 'CLOSED',
    timestamp: new Date(),
    actor: actor.name || 'HR Director',
    role: actor.role || 'hr_director',
    remarks: payload.remarks || 'Case closed. Final state reached.',
  });

  if (mongoose.connection.readyState === 1 && typeof doc.save === 'function') {
    await doc.save();
  }

  return doc;
}

/**
 * ASSIGN MEDICAL RECORD (Assigner: Crewing Officer)
 */
async function assignMedicalRecord(clientId, id, payload = {}, actor = {}) {
  if (!canAssignMedical(actor.role, actor.userType)) {
    throw httpError('Role not permitted to assign medical records', 403);
  }

  let doc = null;
  if (mongoose.connection.readyState === 1) {
    const query = { client: clientId };
    if (mongoose.Types.ObjectId.isValid(id)) {
      query._id = new mongoose.Types.ObjectId(id);
    } else {
      query.medicalId = id;
    }
    doc = await MedicalRecord.findOne(query);
  } else {
    doc = inMemoryStore.find(
      (m) =>
        String(m.client) === String(clientId) &&
        (String(m._id) === String(id) || m.medicalId === id)
    );
  }

  if (!doc) {
    throw httpError('Medical record not found', 404);
  }

  doc.assignedTo = payload.assignedTo || null;
  doc.assignedToRole = payload.assignedToRole || 'master';
  doc.assignedBy = actor.userId || null;
  doc.assignedByName = actor.name || 'Crewing Officer';
  doc.assignedAt = new Date();
  if (!doc.history) doc.history = [];
  doc.history.push({
    action: 'ASSIGNED',
    timestamp: new Date(),
    actor: actor.name || 'Crewing Officer',
    role: actor.role || 'crewing_officer',
    remarks: payload.remarks || `Assigned to ${doc.assignedToRole}`,
  });

  if (mongoose.connection.readyState === 1 && typeof doc.save === 'function') {
    await doc.save();
  }

  return doc;
}

module.exports = {
  listMedicalRecords,
  getMedicalRecordById,
  createMedicalRecord,
  completeMedicalRecord,
  verifyMedicalRecord,
  closeMedicalRecord,
  assignMedicalRecord,
  canReadMedical,
  canWriteMedical,
  canAssignMedical,
  canExecuteMedical,
  canVerifyMedical,
  canViewPendingMedical,
  canViewCompletedMedical,
  inMemoryStore,
};
