/**
 * FLOW F38 — INSURANCE & P&I SERVICE
 *
 * Endpoint   : /api/insurance
 * Collection : InsurancePolicy
 * Phase      : 4
 * Record ID  : policyId
 * Initiator  : HR Director / Crewing Manager
 * Assigner   : HR Director
 * Executor   : HR Director
 * Verifier   : Crewing Manager
 * Approval   : None
 * Sees PENDING: HR Director
 * Sees DONE  : HR Director, Crewing Manager, MD
 * Final State: expired
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const InsurancePolicy = require('../models/InsurancePolicy');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');

/** Roles permitted to read insurance policies */
const INSURANCE_READ_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.DPA,
  ROLES.ADMIN,
];

/** Roles permitted to CREATE / WRITE insurance policies (Initiator: HR Director, Crewing Manager) */
const INSURANCE_INITIATOR_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.ADMIN,
];

/** Roles explicitly forbidden to write insurance policies */
const INSURANCE_FORBIDDEN_WRITE_ROLES = [
  ROLES.DPA,
  ROLES.FLEET_DIRECTOR,
  ROLES.TECH_DIRECTOR,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
  ROLES.CHIEF_OFFICER,
  ROLES.CHIEF_ENGINEER,
  ROLES.HOD,
];

/** Roles permitted to VERIFY insurance policies (Verifier: Crewing Manager) */
const INSURANCE_VERIFIER_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.ADMIN,
];

/** Roles permitted to view PENDING insurance policies (Sees PENDING: HR Director) */
const INSURANCE_PENDING_VISIBLE_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.ADMIN,
];

/** Roles permitted to view COMPLETED / HISTORY insurance policies (Sees DONE: HR Director, Crewing Manager, MD) */
const INSURANCE_COMPLETED_VISIBLE_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.MD_DIRECTOR,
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

function canReadInsurance(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return INSURANCE_READ_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canWriteInsurance(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return INSURANCE_INITIATOR_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canVerifyInsurance(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return INSURANCE_VERIFIER_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canViewPendingInsurance(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return INSURANCE_PENDING_VISIBLE_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

function canViewCompletedInsurance(role, userType = 'client') {
  if (userType === 'admin') return true;
  if (!role) return false;
  const normalized = normalizeRoleString(role);
  return INSURANCE_COMPLETED_VISIBLE_ROLES.some((r) => normalizeRoleString(r) === normalized);
}

/**
 * Compute idempotency hash for duplicate submit prevention
 */
function computeSubmissionHash(clientId, policyNo, provider, coverType, validFrom, validTo, premiumUSD) {
  const raw = [
    String(clientId || ''),
    String(policyNo || '').trim().toLowerCase(),
    String(provider || '').trim().toLowerCase(),
    String(coverType || '').trim().toLowerCase(),
    validFrom ? new Date(validFrom).toISOString().slice(0, 10) : '',
    validTo ? new Date(validTo).toISOString().slice(0, 10) : '',
    String(premiumUSD !== undefined && premiumUSD !== null ? premiumUSD : ''),
  ].join('__');
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/**
 * Generates the next sequential policyId in format POL-YYYY-NNN if not provided
 */
async function generatePolicyId(clientId) {
  const currentYear = new Date().getFullYear();
  const prefix = `POL-${currentYear}-`;

  if (mongoose.connection.readyState !== 1) {
    const randomSuffix = Math.floor(100 + Math.random() * 900);
    return `${prefix}${randomSuffix}`;
  }

  const lastDoc = await InsurancePolicy.findOne(
    { client: clientId, policyId: new RegExp(`^${prefix}`) },
    { policyId: 1 },
    { sort: { policyId: -1 } }
  ).lean();

  let nextNum = 1;
  if (lastDoc && lastDoc.policyId) {
    const parts = lastDoc.policyId.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(lastNum)) {
      nextNum = lastNum + 1;
    }
  }

  return `${prefix}${String(nextNum).padStart(3, '0')}`;
}

/**
 * In-memory store for fallback unit tests without DB connection
 */
const inMemoryStore = [];

/**
 * LIST INSURANCE POLICIES
 *
 * Enforces:
 * - Read authorization
 * - Vessel scoping for vessel users (Own vessel only)
 * - PENDING visibility: HR Director only
 * - COMPLETED / HISTORY visibility: HR Director, Crewing Manager, MD
 */
async function listInsurancePolicies(clientId, query = {}, actor = {}) {
  if (!canReadInsurance(actor.role, actor.userType)) {
    throw httpError('Role not permitted to view insurance policies', 403);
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

  // CoverType filter
  if (query.coverType) {
    filter.coverType = new RegExp(String(query.coverType).trim(), 'i');
  }

  // COMPLETED / HISTORY query check
  const isCompletedQuery =
    query.status === 'completed' ||
    query.status === 'expired' ||
    query.includeHistory === true ||
    query.includeHistory === 'true';

  if (isCompletedQuery) {
    // Only HR Director, Crewing Manager, MD see completed history
    if (!canViewCompletedInsurance(actor.role, actor.userType)) {
      return [];
    }
    filter.status = { $in: ['completed', 'expired'] };
  } else if (query.status === 'pending') {
    // Only HR Director sees pending
    if (!canViewPendingInsurance(actor.role, actor.userType)) {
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
      { policyId: searchRegex },
      { policyNo: searchRegex },
      { provider: searchRegex },
      { coverType: searchRegex },
      { vesselName: searchRegex },
    ];
  }

  if (mongoose.connection.readyState !== 1) {
    // Mock / in-memory fallback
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
          String(item.policyId || '').toLowerCase().includes(q) ||
          String(item.policyNo || '').toLowerCase().includes(q) ||
          String(item.provider || '').toLowerCase().includes(q) ||
          String(item.coverType || '').toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }

  const list = await InsurancePolicy.find(filter)
    .populate('vessel', 'name vesselCode')
    .sort({ createdAt: -1 })
    .lean();

  return list;
}

/**
 * GET SINGLE POLICY
 */
async function getInsurancePolicyById(clientId, id, actor = {}) {
  if (!canReadInsurance(actor.role, actor.userType)) {
    throw httpError('Role not permitted to view insurance policy', 403);
  }

  if (mongoose.connection.readyState !== 1) {
    const found = inMemoryStore.find(
      (p) =>
        String(p.client) === String(clientId) &&
        (String(p._id) === String(id) || p.policyId === id || p.policyNo === id)
    );
    if (!found) throw httpError('Insurance policy not found', 404);
    return found;
  }

  const query = { client: clientId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    query._id = new mongoose.Types.ObjectId(id);
  } else {
    query.$or = [{ policyId: id }, { policyNo: id }];
  }

  const doc = await InsurancePolicy.findOne(query).populate('vessel', 'name vesselCode').lean();
  if (!doc) {
    throw httpError('Insurance policy not found', 404);
  }

  return doc;
}

/**
 * CREATE INSURANCE POLICY (Initiator: HR Director / Crewing Manager)
 *
 * Enforces:
 * - Initiator role check (403 if unauthorized)
 * - Required field validation (policyNo, provider -> 400)
 * - Duplicate submission idempotency (returns existing record ID, NO second row)
 * - Tampering protection (server sets status='active', verified=false, createdBy, policyId)
 */
async function createInsurancePolicy(clientId, payload = {}, actor = {}) {
  // 1. Role Authorization Check
  if (!canWriteInsurance(actor.role, actor.userType)) {
    throw httpError('Role not permitted for this action', 403);
  }

  // 2. Required Fields Validation
  if (!payload.policyNo || String(payload.policyNo).trim() === '') {
    throw httpError('Policy number is required', 400);
  }

  if (!payload.provider || String(payload.provider).trim() === '') {
    throw httpError('Provider is required', 400);
  }

  const trimmedPolicyNo = String(payload.policyNo).trim();
  const trimmedProvider = String(payload.provider).trim();
  const trimmedCoverType = String(payload.coverType || 'Crew P&I').trim();

  let validFrom = null;
  if (payload.validFrom) {
    validFrom = new Date(payload.validFrom);
    if (isNaN(validFrom.getTime())) validFrom = null;
  }

  let validTo = null;
  if (payload.validTo) {
    validTo = new Date(payload.validTo);
    if (isNaN(validTo.getTime())) validTo = null;
  }

  const premiumUSD =
    payload.premiumUSD !== undefined && payload.premiumUSD !== null && payload.premiumUSD !== ''
      ? Number(payload.premiumUSD) || 0
      : 0;

  // 3. Duplicate Submission Check (Idempotency)
  const submissionHash = computeSubmissionHash(
    clientId,
    trimmedPolicyNo,
    trimmedProvider,
    trimmedCoverType,
    validFrom,
    validTo,
    premiumUSD
  );

  if (mongoose.connection.readyState === 1) {
    const existing = await InsurancePolicy.findOne({
      client: clientId,
      $or: [
        { submissionHash },
        { policyNo: trimmedPolicyNo },
        { policyId: trimmedPolicyNo },
      ],
    }).populate('vessel', 'name vesselCode').lean();

    if (existing) {
      console.log(`[FLOW F38] Duplicate submit detected. Returning existing record ${existing.policyId}`);
      return {
        record: existing,
        isDuplicate: true,
        message: 'Duplicate submission detected: returning existing record',
      };
    }
  } else {
    // In-memory duplicate check
    const existing = inMemoryStore.find(
      (p) =>
        String(p.client) === String(clientId) &&
        (p.submissionHash === submissionHash || p.policyNo === trimmedPolicyNo || p.policyId === trimmedPolicyNo)
    );
    if (existing) {
      return {
        record: existing,
        isDuplicate: true,
        message: 'Duplicate submission detected: returning existing record',
      };
    }
  }

  // 4. Resolve Vessel (if vesselId provided)
  const vesselIdRaw = payload.vesselId || payload.vessel;
  let vesselId = null;
  let vesselName = String(payload.vesselName || '').trim();

  if (vesselIdRaw) {
    if (mongoose.Types.ObjectId.isValid(vesselIdRaw)) {
      vesselId = new mongoose.Types.ObjectId(vesselIdRaw);
      if (!vesselName && mongoose.connection.readyState === 1) {
        try {
          const vDoc = await Vessel.findById(vesselId).select('name').lean();
          if (vDoc) vesselName = vDoc.name;
        } catch {
          // ignore
        }
      }
    } else {
      vesselId = vesselIdRaw;
    }
  }

  // 5. Generate Record ID & Sanitize Server-Set Fields (Tampering Protection)
  // Even if client sent status, verified, createdBy, they are strictly set by server
  const policyId = trimmedPolicyNo; // Record ID matches policyId / policyNo

  const newRecordData = {
    client: clientId,
    policyId,
    policyNo: trimmedPolicyNo,
    provider: trimmedProvider,
    coverType: trimmedCoverType,
    validFrom,
    validTo,
    premiumUSD,
    coverage: String(payload.coverage || '').trim(),
    deductible: String(payload.deductible || '').trim(),
    vessel: vesselId,
    vesselName,
    status: 'active', // SERVER ENFORCED: active on create
    verified: false,  // SERVER ENFORCED: verified=false
    verifiedBy: null,
    verifiedByName: '',
    verifiedAt: null,
    createdBy: actor.userId || null,
    createdByRole: actor.role || 'hr_director',
    createdByName: actor.name || 'HR Director',
    assignedBy: actor.userId || null,
    assignedByName: actor.name || 'HR Director',
    assignedAt: new Date(),
    notes: String(payload.notes || '').trim(),
    submissionHash,
    history: [
      {
        action: 'CREATED',
        timestamp: new Date(),
        actor: actor.name || 'System',
        role: actor.role || 'hr_director',
        remarks: 'Insurance policy created',
      },
    ],
  };

  if (mongoose.connection.readyState === 1) {
    const createdDoc = await InsurancePolicy.create(newRecordData);
    const populated = await InsurancePolicy.findById(createdDoc._id)
      .populate('vessel', 'name vesselCode')
      .lean();

    return {
      record: populated,
      isDuplicate: false,
      message: 'Insurance policy created successfully',
    };
  }

  // In-memory save fallback
  const mockCreated = {
    _id: new mongoose.Types.ObjectId(),
    ...newRecordData,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  inMemoryStore.push(mockCreated);

  return {
    record: mockCreated,
    isDuplicate: false,
    message: 'Insurance policy created successfully',
  };
}

/**
 * VERIFY POLICY (Verifier: Crewing Manager)
 */
async function verifyInsurancePolicy(clientId, id, body = {}, actor = {}) {
  if (!canVerifyInsurance(actor.role, actor.userType)) {
    throw httpError('Role not authorized to verify policy. Crewing Manager verification required.', 403);
  }

  const query = { client: clientId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    query._id = new mongoose.Types.ObjectId(id);
  } else {
    query.$or = [{ policyId: id }, { policyNo: id }];
  }

  if (mongoose.connection.readyState !== 1) {
    const item = inMemoryStore.find((p) => String(p.client) === String(clientId) && (String(p._id) === String(id) || p.policyId === id || p.policyNo === id));
    if (!item) throw httpError('Insurance policy not found', 404);
    item.verified = true;
    item.verifiedBy = actor.userId;
    item.verifiedByName = actor.name;
    item.verifiedAt = new Date();
    item.history.push({
      action: 'VERIFIED',
      timestamp: new Date(),
      actor: actor.name,
      role: actor.role,
      remarks: body.remarks || 'Policy verified by Crewing Manager',
    });
    return item;
  }

  const doc = await InsurancePolicy.findOne(query);
  if (!doc) throw httpError('Insurance policy not found', 404);

  doc.verified = true;
  doc.verifiedBy = actor.userId;
  doc.verifiedByName = actor.name;
  doc.verifiedAt = new Date();
  doc.history.push({
    action: 'VERIFIED',
    timestamp: new Date(),
    actor: actor.name,
    role: actor.role,
    remarks: body.remarks || 'Policy verified by Crewing Manager',
  });

  await doc.save();
  return doc.toObject();
}

/**
 * EXPIRE POLICY (Final state: expired)
 */
async function expireInsurancePolicy(clientId, id, body = {}, actor = {}) {
  const query = { client: clientId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    query._id = new mongoose.Types.ObjectId(id);
  } else {
    query.$or = [{ policyId: id }, { policyNo: id }];
  }

  if (mongoose.connection.readyState !== 1) {
    const item = inMemoryStore.find((p) => String(p.client) === String(clientId) && (String(p._id) === String(id) || p.policyId === id || p.policyNo === id));
    if (!item) throw httpError('Insurance policy not found', 404);
    item.status = 'expired';
    item.history.push({
      action: 'EXPIRED',
      timestamp: new Date(),
      actor: actor.name,
      role: actor.role,
      remarks: body.remarks || 'Policy marked as expired',
    });
    return item;
  }

  const doc = await InsurancePolicy.findOne(query);
  if (!doc) throw httpError('Insurance policy not found', 404);

  doc.status = 'expired';
  doc.history.push({
    action: 'EXPIRED',
    timestamp: new Date(),
    actor: actor.name,
    role: actor.role,
    remarks: body.remarks || 'Policy marked as expired',
  });

  await doc.save();
  return doc.toObject();
}

/**
 * UPDATE POLICY
 */
async function updateInsurancePolicy(clientId, id, updates = {}, actor = {}) {
  if (!canWriteInsurance(actor.role, actor.userType)) {
    throw httpError('Role not permitted to update insurance policy', 403);
  }

  const query = { client: clientId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    query._id = new mongoose.Types.ObjectId(id);
  } else {
    query.$or = [{ policyId: id }, { policyNo: id }];
  }

  // Prevent tampering of status, verified, policyId via normal update
  delete updates.status;
  delete updates.verified;
  delete updates.policyId;
  delete updates.client;
  delete updates.createdBy;

  if (mongoose.connection.readyState !== 1) {
    const item = inMemoryStore.find((p) => String(p.client) === String(clientId) && (String(p._id) === String(id) || p.policyId === id || p.policyNo === id));
    if (!item) throw httpError('Insurance policy not found', 404);
    Object.assign(item, updates);
    return item;
  }

  const doc = await InsurancePolicy.findOneAndUpdate(query, { $set: updates }, { new: true }).lean();
  if (!doc) throw httpError('Insurance policy not found', 404);
  return doc;
}

module.exports = {
  INSURANCE_READ_ROLES,
  INSURANCE_INITIATOR_ROLES,
  INSURANCE_FORBIDDEN_WRITE_ROLES,
  INSURANCE_VERIFIER_ROLES,
  INSURANCE_PENDING_VISIBLE_ROLES,
  INSURANCE_COMPLETED_VISIBLE_ROLES,
  canReadInsurance,
  canWriteInsurance,
  canVerifyInsurance,
  canViewPendingInsurance,
  canViewCompletedInsurance,
  computeSubmissionHash,
  generatePolicyId,
  listInsurancePolicies,
  getInsurancePolicyById,
  createInsurancePolicy,
  verifyInsurancePolicy,
  expireInsurancePolicy,
  updateInsurancePolicy,
  inMemoryStore,
};

