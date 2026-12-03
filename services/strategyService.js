/**
 * FLOW F32 — Strategic Planning & Board Service
 * Collections: BoardReport, Objective
 * Record ID: planId
 * Initiator: MD | Assigner: MD | Executor: MD | Verifier: Board
 * Sees PENDING: MD
 * Sees DONE: MD, Fleet Director, HR Director
 */

const mongoose = require('mongoose');
const BoardReport = require('../models/BoardReport');
const Objective = require('../models/Objective');
const { ROLES } = require('../config/roles');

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

function normalizeRole(role) {
  return String(role || '').toLowerCase().replace(/[\s-]+/g, '_');
}

function isMdRole(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return r === ROLES.MD_DIRECTOR || r.includes('md') || r.includes('managing_director');
}

function isFleetDirectorRole(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return r === ROLES.FLEET_DIRECTOR || r.includes('fleet_director');
}

function isHrDirectorRole(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return r === ROLES.HR_DIRECTOR || r.includes('hr_director');
}

async function nextSequentialPlanId(clientId) {
  const count = await BoardReport.countDocuments({ client: clientId });
  let nextNum = count + 1;
  let candidate = `BR-${String(nextNum).padStart(3, '0')}`;
  while (await BoardReport.exists({ client: clientId, planId: candidate })) {
    nextNum += 1;
    candidate = `BR-${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

/**
 * List Board Reports with status filters and role visibility rules
 */
async function listStrategy(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  const roleNorm = normalizeRole(actor.role);
  const isVesselBound =
    VESSEL_BOUND_ROLES.some((r) => r.toLowerCase() === roleNorm) ||
    roleNorm.includes('master') ||
    roleNorm.includes('hod') ||
    roleNorm.includes('vessel') ||
    actor.userType === 'vessel';

  const statusParam = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;

  // 1. Vessel-Bound Scoping & Restrictions
  if (isVesselBound) {
    // Vessel-bound users cannot see pending / draft board reports
    if (statusParam === 'draft' || statusParam === 'pending' || statusParam === 'under_review') {
      return { ok: true, count: 0, data: [] };
    }

    // Force OWN VESSEL only: ignore any external vesselId passed in query
    const actorVesselOid = oid(actor.vesselId);
    filter.$and = [
      {
        $or: [
          { vessel: null }, // Fleet-wide
          ...(actorVesselOid ? [{ vessel: actorVesselOid }] : []),
        ],
      },
      { status: { $in: ['published', 'completed'] } },
    ];
  } else {
    // 2. Shore Roles Visibility
    if (statusParam === 'pending') {
      // Visible ONLY to MD (and Admin)
      if (!isMdRole(actor)) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = { $in: ['draft', 'pending', 'under_review'] };
    } else if (statusParam === 'draft') {
      if (!isMdRole(actor)) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = 'draft';
    } else if (statusParam === 'completed') {
      // Visible to MD, Fleet Director, HR Director (and Admin)
      const isAllowed = isMdRole(actor) || isFleetDirectorRole(actor) || isHrDirectorRole(actor);
      if (!isAllowed) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = includeHistory
        ? { $in: ['published', 'completed', 'verified', 'archived'] }
        : { $in: ['published', 'completed', 'verified'] };
    } else if (statusParam === 'published') {
      filter.status = { $in: ['published', 'completed', 'verified'] };
    } else if (statusParam && statusParam !== 'all') {
      filter.status = statusParam;
    } else {
      // Default: No status specified (GET /api/strategy)
      if (isMdRole(actor)) {
        // MD sees all statuses
      } else if (isFleetDirectorRole(actor) || isHrDirectorRole(actor)) {
        // Fleet & HR Directors see published / completed
        filter.status = { $in: ['published', 'completed', 'verified'] };
      } else {
        filter.status = { $in: ['published', 'completed'] };
      }
    }

    // Optional vessel filter for shore users
    if (query.vesselId) {
      const vesselOid = oid(query.vesselId);
      if (vesselOid) {
        filter.$or = [{ vessel: null }, { vessel: vesselOid }];
      }
    }
  }

  // 3. Period Filter
  if (query.period && query.period !== 'all') {
    filter.period = new RegExp(`^${query.period.trim()}$`, 'i');
  }

  // 4. Search Filter
  if (query.search) {
    const s = String(query.search).trim();
    const searchRegex = new RegExp(s, 'i');
    const searchConditions = [
      { title: searchRegex },
      { planId: searchRegex },
      { period: searchRegex },
      { reportType: searchRegex },
    ];
    if (filter.$and) {
      filter.$and.push({ $or: searchConditions });
    } else {
      filter.$or = searchConditions;
    }
  }

  const items = await BoardReport.find(filter)
    .sort({ createdAt: -1 })
    .lean();

  return { ok: true, count: items.length, data: items };
}

/**
 * Create a new Strategic Board Report
 * Server-set fields (status, createdBy, verified) are strictly enforced and protected against tampering.
 */
async function createStrategy(clientId, body = {}, actor = {}, options = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  // Field Validation: title * is strictly required
  const title = String(body.title || '').trim();
  if (!title) {
    throw httpError('Report title is required', 400);
  }

  // Field Validation: period *
  const period = String(body.period || 'Q2 2026').trim();
  if (!period) {
    throw httpError('Period is required', 400);
  }

  // Idempotency check via options.idempotencyKey or body.idempotencyKey
  const idempotencyKey = String(options.idempotencyKey || body.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const existingByIdem = await BoardReport.findOne({ client: clientOid, idempotencyKey }).lean();
    if (existingByIdem) {
      return { ok: true, duplicate: true, data: existingByIdem };
    }
  }

  // Duplicate Submit check: Submit the same payload twice without changing anything
  // PASS: same record ID, NO second row
  const existingSame = await BoardReport.findOne({
    client: clientOid,
    title,
    period,
  }).sort({ createdAt: -1 });

  if (existingSame) {
    if (body.planId && String(body.planId).trim() !== existingSame.planId) {
      // Explicitly requested different planId -> proceed
    } else {
      return { ok: true, duplicate: true, data: existingSame.toObject() };
    }
  }

  // Plan ID auto-generation or formatting
  let planId = String(body.planId || '').trim();
  if (!planId) {
    planId = await nextSequentialPlanId(clientOid);
  }

  // Check unique planId
  const existingByPlanId = await BoardReport.findOne({ client: clientOid, planId });
  if (existingByPlanId) {
    if (existingByPlanId.title.trim() === title && existingByPlanId.period.trim() === period) {
      return { ok: true, duplicate: true, data: existingByPlanId.toObject() };
    }
    throw httpError(`Strategic plan with ID ${planId} already exists`, 409);
  }

  // Objectives handling
  const rawObjectives = Array.isArray(body.objectives) ? body.objectives : [];
  const processedObjectives = rawObjectives.map((obj, idx) => ({
    objectiveId: obj.objectiveId || `OBJ-${planId}-${String(idx + 1).padStart(2, '0')}`,
    title: String(obj.title || obj.name || '').trim(),
    target: String(obj.target || '').trim(),
    progress: obj.progress !== undefined ? obj.progress : 0,
    due: String(obj.due || obj.dueDate || '').trim(),
    owner: String(obj.owner || 'Fleet Director').trim(),
    status: obj.status || 'On Track',
  }));

  // Targets handling
  const targets = body.targets && typeof body.targets === 'object' ? body.targets : {};

  // Server-set fields (Tamper Proof):
  // status defaults to 'draft', verified is false, createdBy is set from actor.
  // Any values for status, verified, createdBy sent in body are IGNORED.
  const newReport = new BoardReport({
    client: clientOid,
    planId,
    title,
    period,
    reportType: String(body.reportType || 'Quarterly Operations Report').trim(),
    objectives: processedObjectives,
    targets,
    preparedBy: String(body.preparedBy || actor.staffName || 'MD Director').trim(),
    approvedBy: String(body.approvedBy || 'Board of Directors').trim(),
    includeSections: String(body.includeSections || 'Standard Executive Pack').trim(),
    format: String(body.format || 'PDF + DOCX').trim(),
    distributionList: String(body.distributionList || 'Board of Directors + Chairman').trim(),
    confidentiality: String(body.confidentiality || 'Confidential — Board Only').trim(),
    reportLanguage: String(body.reportLanguage || 'English').trim(),
    includeCharts: String(body.includeCharts || 'Yes — Full charts with data tables').trim(),
    comparisonBaseline: String(body.comparisonBaseline || 'Previous Quarter (Q1 2026)').trim(),
    signOffRequired: String(body.signOffRequired || 'Yes — MD must review and sign').trim(),
    pages: Number(body.pages) || 24,
    vessel: oid(body.vesselId) || null,
    vesselName: String(body.vesselName || '').trim(),
    status: 'draft', // SERVER SET
    verified: false, // SERVER SET
    verifiedBy: '', // SERVER SET
    verifiedAt: null, // SERVER SET
    publishedAt: null, // SERVER SET
    createdBy: oid(actor.userId) || null, // SERVER SET
    createdByName: actor.staffName || actor.role || 'MD Director',
    idempotencyKey,
    history: [
      {
        action: 'Report Created as Draft',
        notes: `Created by ${actor.staffName || actor.role || 'MD Director'}`,
        actedByName: actor.staffName || actor.role || 'MD Director',
        actedByRole: actor.role || 'MD Director',
        createdAt: new Date(),
      },
    ],
  });

  await newReport.save();

  // Also sync objectives into Objective collection
  if (processedObjectives.length > 0) {
    const objectiveDocs = processedObjectives.map((obj) => ({
      client: clientOid,
      boardReport: newReport._id,
      planId,
      title: obj.title,
      target: obj.target,
      progress: obj.progress,
      due: obj.due,
      owner: obj.owner,
      status: obj.status,
    }));
    await Objective.insertMany(objectiveDocs).catch((e) => {
      console.warn('Objective insertMany error (non-fatal):', e.message);
    });
  }

  return { ok: true, duplicate: false, data: newReport.toObject() };
}

/**
 * Get single Strategic Plan by ID or planId
 */
async function getStrategyById(clientId, id, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(id)
    ? { client: clientOid, $or: [{ _id: id }, { planId: id }] }
    : { client: clientOid, planId: id };

  const report = await BoardReport.findOne(query).lean();
  if (!report) {
    throw httpError('Board report not found', 404);
  }

  return { ok: true, data: report };
}

/**
 * Update Strategic Plan
 */
async function updateStrategy(clientId, id, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(id)
    ? { client: clientOid, $or: [{ _id: id }, { planId: id }] }
    : { client: clientOid, planId: id };

  const report = await BoardReport.findOne(query);
  if (!report) {
    throw httpError('Board report not found', 404);
  }

  if (body.title) report.title = String(body.title).trim();
  if (body.period) report.period = String(body.period).trim();
  if (body.reportType) report.reportType = String(body.reportType).trim();
  if (body.targets) report.targets = { ...report.targets, ...body.targets };
  if (body.confidentiality) report.confidentiality = String(body.confidentiality).trim();
  if (body.distributionList) report.distributionList = String(body.distributionList).trim();

  if (Array.isArray(body.objectives)) {
    report.objectives = body.objectives;
  }

  report.history.push({
    action: 'Report Updated',
    notes: body.notes || 'Updated by MD Director',
    actedByName: actor.staffName || actor.role || 'MD Director',
    actedByRole: actor.role || 'MD Director',
    createdAt: new Date(),
  });

  await report.save();
  return { ok: true, data: report.toObject() };
}

/**
 * Publish Board Report to Board of Directors
 * Sets status -> 'published', verified -> true
 */
async function publishStrategy(clientId, id, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(id)
    ? { client: clientOid, $or: [{ _id: id }, { planId: id }] }
    : { client: clientOid, planId: id };

  const report = await BoardReport.findOne(query);
  if (!report) {
    throw httpError('Board report not found', 404);
  }

  report.status = 'published';
  report.verified = true;
  report.verifiedBy = actor.staffName || 'Board of Directors';
  report.verifiedAt = new Date();
  report.publishedAt = new Date();

  report.history.push({
    action: 'Report Published to Board',
    notes: body.notes || 'Published to Board of Directors',
    actedByName: actor.staffName || actor.role || 'MD Director',
    actedByRole: actor.role || 'MD Director',
    createdAt: new Date(),
  });

  await report.save();
  return { ok: true, data: report.toObject() };
}

/**
 * Board / MD Verification
 */
async function verifyStrategy(clientId, id, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = mongoose.Types.ObjectId.isValid(id)
    ? { client: clientOid, $or: [{ _id: id }, { planId: id }] }
    : { client: clientOid, planId: id };

  const report = await BoardReport.findOne(query);
  if (!report) {
    throw httpError('Board report not found', 404);
  }

  const decision = String(body.decision || 'publish').toLowerCase();
  const nextStatus = decision === 'publish' ? 'published' : 'verified';

  report.verified = true;
  report.status = nextStatus;
  report.verifiedBy = actor.staffName || 'Board of Directors';
  report.verifiedAt = new Date();
  if (nextStatus === 'published') {
    report.publishedAt = new Date();
  }

  report.history.push({
    action: nextStatus === 'published' ? 'Verified and Published' : 'Verified by Board',
    notes: body.notes || `Decision: ${decision}`,
    actedByName: actor.staffName || actor.role || 'Board',
    actedByRole: actor.role || 'Board',
    createdAt: new Date(),
  });

  await report.save();
  return { ok: true, data: report.toObject() };
}

/**
 * List Objectives
 */
async function listObjectives(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  if (query.planId) filter.planId = query.planId;
  if (query.status) filter.status = query.status;

  const objectives = await Objective.find(filter).sort({ createdAt: -1 }).lean();
  return { ok: true, count: objectives.length, data: objectives };
}

module.exports = {
  listStrategy,
  createStrategy,
  getStrategyById,
  updateStrategy,
  publishStrategy,
  verifyStrategy,
  listObjectives,
};
