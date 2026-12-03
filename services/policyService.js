/**
 * F30 — Policy, SOP & Circulars Service
 * Handles Policy creation, verification/publishing, vessel/role distribution,
 * acknowledgement tracking, and change log history.
 */

const mongoose = require('mongoose');
const Policy = require('../models/Policy');
const { CATEGORIES, DISTRIBUTIONS, POLICY_STATUSES } = require('../models/Policy');
const { ROLES } = require('../config/roles');
const Vessel = require('../models/Vessel');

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

const ISSUER_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.DPA,
  ROLES.HR_DIRECTOR,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.ADMIN,
];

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

function parseDateOnly(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function nextSequentialPolicyId(clientId) {
  const count = await Policy.countDocuments({ client: clientId });
  let nextNum = count + 1;
  let candidate = `POL-${String(nextNum).padStart(3, '0')}`;
  while (await Policy.exists({ client: clientId, policyId: candidate })) {
    nextNum += 1;
    candidate = `POL-${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

async function listPolicies(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  const roleNorm = String(actor.role || '').toLowerCase().replace(/[\s-]+/g, '_');
  const isVesselBound = VESSEL_BOUND_ROLES.some((r) => r.toLowerCase() === roleNorm)
    || roleNorm.includes('master')
    || roleNorm.includes('hod')
    || roleNorm.includes('vessel')
    || actor.userType === 'vessel';

  // 1. Status Filter
  const statusParam = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;

  if (isVesselBound) {
    // Vessel users only see published / active policies; draft/pending returns empty
    if (statusParam === 'draft' || statusParam === 'pending' || statusParam === 'pending_verification') {
      filter.status = '__NONE__';
    } else {
      filter.status = { $in: ['published', 'active'] };
    }
  } else if (statusParam === 'pending' || statusParam === 'draft') {
    filter.status = { $in: ['draft', 'pending', 'pending_verification'] };
  } else if (statusParam === 'completed' || statusParam === 'published' || statusParam === 'active') {
    filter.status = includeHistory
      ? { $in: ['published', 'active', 'archived', 'completed'] }
      : { $in: ['published', 'active', 'completed'] };
  } else if (statusParam && statusParam !== 'all') {
    filter.status = statusParam;
  }

  // 2. Scope Filter (Vessel enforcement)
  if (isVesselBound) {
    const actorVesselOid = oid(actor.vesselId);
    filter.$and = [
      {
        $or: [
          { vessel: null },
          ...(actorVesselOid ? [{ vessel: actorVesselOid }] : []),
        ],
      },
    ];
  } else if (query.vesselId) {
    const vesselOid = oid(query.vesselId);
    if (vesselOid) {
      filter.$or = [{ vessel: null }, { vessel: vesselOid }];
    }
  }

  // 3. Category Filter
  if (query.category && query.category !== 'all') {
    filter.category = new RegExp(`^${query.category.trim()}$`, 'i');
  }

  // 4. Search Filter
  if (query.search) {
    const s = String(query.search).trim();
    filter.$or = [
      { title: new RegExp(s, 'i') },
      { policyId: new RegExp(s, 'i') },
      { content: new RegExp(s, 'i') },
      { body: new RegExp(s, 'i') },
    ];
  }

  const items = await Policy.find(filter)
    .sort({ createdAt: -1 })
    .lean();

  // Augment with acknowledgement status for the current user
  const currentUserIdStr = actor.userId ? String(actor.userId) : null;
  const currentVesselIdStr = actor.vesselId ? String(actor.vesselId) : null;

  const data = items.map((item) => {
    const acks = Array.isArray(item.acknowledgements) ? item.acknowledgements : [];
    const userAck = acks.find((a) => {
      if (currentUserIdStr && a.userId && String(a.userId) === currentUserIdStr) return true;
      if (currentVesselIdStr && a.vesselId && String(a.vesselId) === currentVesselIdStr) return true;
      return false;
    });

    return {
      ...item,
      acknowledgementCount: acks.length,
      isAcknowledged: Boolean(userAck),
      userAcknowledgedAt: userAck ? userAck.acknowledgedAt : null,
    };
  });

  return { ok: true, count: data.length, data };
}

async function createPolicy(clientId, body = {}, actor = {}, options = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  // Field Validation
  const title = String(body.title || '').trim();
  if (!title) {
    throw httpError('Policy title is required', 400);
  }

  const content = String(body.content || body.body || '').trim();
  if (!content) {
    throw httpError('Policy content is required', 400);
  }

  // Category Validation
  let category = 'General';
  if (body.category) {
    const matchedCategory = CATEGORIES.find(
      (c) => c.toLowerCase() === String(body.category).trim().toLowerCase()
    );
    if (!matchedCategory) {
      throw httpError(`Invalid policy category: ${body.category}`, 400);
    }
    category = matchedCategory;
  }

  // Distribution Validation
  let distribution = 'All Staff + Vessels';
  if (body.distribution) {
    const matchedDist = DISTRIBUTIONS.find(
      (d) => d.toLowerCase() === String(body.distribution).trim().toLowerCase()
    );
    if (matchedDist) {
      distribution = matchedDist;
    }
  }

  // Idempotency check via options.idempotencyKey
  const idempotencyKey = String(options.idempotencyKey || body.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const existingByIdem = await Policy.findOne({ client: clientOid, idempotencyKey }).lean();
    if (existingByIdem) {
      return { ok: true, duplicate: true, data: existingByIdem };
    }
  }

  // Check if identical policy already exists for this client (same title + content/body)
  const existingSame = await Policy.findOne({
    client: clientOid,
    title,
    $or: [{ content }, { body: content }],
  }).sort({ createdAt: -1 });

  if (existingSame) {
    if (body.policyId && String(body.policyId).trim() !== existingSame.policyId) {
      // Different policyId specified -> continue to check by policyId below
    } else {
      // Duplicate submit: submit same payload twice without changing anything -> same record ID, NO second row
      return { ok: true, duplicate: true, data: existingSame.toObject() };
    }
  }

  // Policy ID formatting or auto-generation
  let policyId = String(body.policyId || '').trim();
  if (!policyId) {
    policyId = await nextSequentialPolicyId(clientOid);
  }

  // Duplicate Check by policyId
  const existingByPolicyId = await Policy.findOne({ client: clientOid, policyId });
  if (existingByPolicyId) {
    const isSameTitle = existingByPolicyId.title.trim() === title;
    const isSameContent = existingByPolicyId.content.trim() === content;
    if (isSameTitle && isSameContent) {
      return { ok: true, duplicate: true, data: existingByPolicyId.toObject() };
    }
    throw httpError(`Policy with ID ${policyId} already exists`, 409);
  }

  // Server-Set Fields (Tamper Proof)
  // Client cannot set status, verified, verifiedBy, or createdBy in body
  const version = String(body.version || 'v1.0').trim();
  const effectiveDate = parseDateOnly(body.effectiveDate);
  const reviewDate = parseDateOnly(body.reviewDate);

  const initialChangeLog = [
    {
      date: new Date(),
      change: 'Policy Created by Issuing Role',
      version,
      approvedBy: actor.staffName || actor.role || 'Crewing Manager',
      status: 'Draft',
    },
    {
      date: new Date(),
      change: 'Policy Saved as Draft',
      version,
      approvedBy: actor.staffName || actor.role || 'Crewing Manager',
      status: 'Draft',
    },
  ];

  const newDoc = new Policy({
    client: clientOid,
    policyId,
    title,
    category,
    version,
    effectiveDate,
    reviewDate,
    content,
    body: content,
    documentUrl: String(body.documentUrl || '').trim(),
    distribution,
    targetRoles: Array.isArray(body.targetRoles)
      ? body.targetRoles
      : (typeof body.targetRoles === 'string' ? body.targetRoles.split(',').map((s) => s.trim()).filter(Boolean) : []),
    status: 'draft', // strictly server set
    owner: actor.staffName || 'Crewing Manager',
    createdBy: oid(actor.userId),
    createdByName: actor.staffName || actor.fullName || '',
    createdByRole: actor.role || 'Crewing Manager',
    verified: false, // strictly server set
    verifiedBy: '',
    verifiedAt: null,
    vessel: oid(body.vesselId) || null,
    vesselName: String(body.vesselName || '').trim(),
    idempotencyKey,
    acknowledgements: [],
    changeLog: initialChangeLog,
  });

  await newDoc.save();
  return { ok: true, data: newDoc.toObject() };
}

async function getPolicyById(clientId, idOrPolicyId, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(String(idOrPolicyId))
    ? { client: clientOid, $or: [{ _id: idOrPolicyId }, { policyId: idOrPolicyId }] }
    : { client: clientOid, policyId: idOrPolicyId };

  const policy = await Policy.findOne(query).lean();
  if (!policy) throw httpError('Policy not found', 404);

  return { ok: true, data: policy };
}

async function verifyPolicy(clientId, idOrPolicyId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(String(idOrPolicyId))
    ? { client: clientOid, $or: [{ _id: idOrPolicyId }, { policyId: idOrPolicyId }] }
    : { client: clientOid, policyId: idOrPolicyId };

  const policy = await Policy.findOne(query);
  if (!policy) throw httpError('Policy not found', 404);

  const verifierName = actor.staffName || actor.role || 'Managing Director';
  policy.status = 'published';
  policy.verified = true;
  policy.verifiedBy = verifierName;
  policy.verifiedAt = new Date();

  policy.changeLog.push({
    date: new Date(),
    change: 'Policy Verified by Managing Director',
    version: policy.version,
    approvedBy: 'Managing Director',
    status: 'Approved',
  });
  policy.changeLog.push({
    date: new Date(),
    change: 'Policy Published Successfully',
    version: policy.version,
    approvedBy: 'Managing Director',
    status: 'Published',
  });

  await policy.save();
  return { ok: true, data: policy.toObject() };
}

async function acknowledgePolicy(clientId, idOrPolicyId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(String(idOrPolicyId))
    ? { client: clientOid, $or: [{ _id: idOrPolicyId }, { policyId: idOrPolicyId }] }
    : { client: clientOid, policyId: idOrPolicyId };

  const policy = await Policy.findOne(query);
  if (!policy) throw httpError('Policy not found', 404);

  if (policy.status !== 'published' && policy.status !== 'active') {
    throw httpError('Policy must be published before it can be acknowledged', 400);
  }

  const userId = oid(actor.userId);
  const vesselId = oid(actor.vesselId);
  const userName = actor.staffName || actor.fullName || body.userName || 'User';
  const role = body.role || actor.role || 'Recipient';
  const comments = String(body.comments || '').trim();

  // Check if this user already acknowledged
  const existingAckIndex = policy.acknowledgements.findIndex((a) => {
    if (userId && a.userId && String(a.userId) === String(userId)) return true;
    if (vesselId && a.vesselId && String(a.vesselId) === String(vesselId) && a.role === role) return true;
    return false;
  });

  const now = new Date();
  if (existingAckIndex >= 0) {
    policy.acknowledgements[existingAckIndex].comments = comments;
    policy.acknowledgements[existingAckIndex].acknowledgedAt = now;
  } else {
    policy.acknowledgements.push({
      userId,
      userName,
      role,
      vesselId,
      vesselName: actor.vesselName || '',
      comments,
      acknowledgedAt: now,
    });
  }

  policy.changeLog.push({
    date: now,
    change: `Policy Acknowledged by ${role === 'Master' ? 'Vessel Master' : role}`,
    version: policy.version,
    approvedBy: userName,
    status: 'Acknowledged',
  });

  await policy.save();
  return {
    ok: true,
    data: {
      policyId: policy.policyId,
      acknowledged: true,
      acknowledgedAt: now,
      acknowledgedBy: policy.acknowledgements,
    },
  };
}

async function getAcknowledgements(clientId, idOrPolicyId, actor = {}) {
  const { data: policy } = await getPolicyById(clientId, idOrPolicyId, actor);
  return {
    ok: true,
    count: policy.acknowledgements.length,
    data: policy.acknowledgements,
  };
}

async function getChangeLogs(clientId, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const policies = await Policy.find({ client: clientOid })
    .select('policyId title version changeLog')
    .lean();

  const flatLogs = [];
  policies.forEach((p) => {
    (p.changeLog || []).forEach((c) => {
      flatLogs.push({
        policyId: p.policyId,
        policyTitle: p.title,
        version: c.version || p.version,
        change: c.change,
        approvedBy: c.approvedBy,
        status: c.status,
        date: c.date,
      });
    });
  });

  flatLogs.sort((a, b) => new Date(b.date) - new Date(a.date));
  return { ok: true, count: flatLogs.length, data: flatLogs };
}

module.exports = {
  listPolicies,
  createPolicy,
  getPolicyById,
  verifyPolicy,
  acknowledgePolicy,
  getAcknowledgements,
  getChangeLogs,
};
