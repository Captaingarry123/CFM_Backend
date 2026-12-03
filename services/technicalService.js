/**
 * FLOW F33 — Technical Department Link Service
 * Collections: Equipment, JobOrder, Defect (Phase 2)
 * Record ID: defectId
 * Initiator: Tech Superintendent
 * Assigner: Tech Superintendent
 * Executor: Tech Officer
 * Verifier: Tech Director
 * Approval: None
 * Sees PENDING: Technical wing
 * Sees DONE: Technical wing + Crewing Officer (crew impact)
 */

const mongoose = require('mongoose');
const Defect = require('../models/Defect');
const Equipment = require('../models/Equipment');
const JobOrder = require('../models/JobOrder');
const Vessel = require('../models/Vessel');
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

function isTechnicalWing(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return (
    r === ROLES.TECH_DIRECTOR ||
    r === ROLES.TECH_SUPERINTENDENT ||
    r === ROLES.TECH_OFFICER ||
    r === ROLES.FLEET_DIRECTOR ||
    r === ROLES.PORT_ENGINEER ||
    r === ROLES.MARINE_SUPERINTENDENT ||
    r.includes('tech') ||
    r.includes('fleet_director') ||
    r.includes('port_engineer') ||
    r.includes('marine_superintendent')
  );
}

function canWriteTechnical(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return (
    r === ROLES.FLEET_DIRECTOR ||
    r === ROLES.TECH_SUPERINTENDENT ||
    r === ROLES.TECH_OFFICER ||
    r === ROLES.TECH_DIRECTOR ||
    r === ROLES.PORT_ENGINEER ||
    r.includes('fleet_director') ||
    r.includes('tech_superintendent') ||
    r.includes('tech_officer') ||
    r.includes('tech_director') ||
    r.includes('port_engineer')
  );
}

function isCrewingWing(actor = {}) {
  const r = normalizeRole(actor.role);
  return (
    r === ROLES.CREWING_OFFICER ||
    r === ROLES.SENIOR_CREWING_OFFICER ||
    r === ROLES.CREWING_SUPERINTENDENT ||
    r === ROLES.CREWING_MANAGER ||
    r.includes('crewing')
  );
}

function isMdRole(actor = {}) {
  if (actor.userType === 'admin') return true;
  const r = normalizeRole(actor.role);
  return r === ROLES.MD_DIRECTOR || r.includes('md') || r.includes('managing_director');
}

async function nextSequentialDefectId(clientId) {
  const count = await Defect.countDocuments({ client: clientId });
  let nextNum = count + 1;
  let candidate = `DEF-${String(nextNum).padStart(3, '0')}`;
  while (await Defect.exists({ client: clientId, defectId: candidate })) {
    nextNum += 1;
    candidate = `DEF-${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

/**
 * List Defects with role-based visibility and status filters
 */
async function listTechnical(clientId, query = {}, actor = {}) {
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

  // 1. Vessel-Bound Scoping (Scope Test)
  if (isVesselBound) {
    if (statusParam === 'draft' || statusParam === 'pending') {
      return { ok: true, count: 0, data: [] };
    }

    // Force OWN VESSEL only: ignore any vesselId passed in query
    const actorVesselOid = oid(actor.vesselId);
    if (!actorVesselOid) {
      return { ok: true, count: 0, data: [] };
    }
    filter.vessel = actorVesselOid;
  } else {
    // 2. Shore Roles Visibility
    if (statusParam === 'pending') {
      // Visible ONLY to Technical wing
      if (!isTechnicalWing(actor)) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = { $in: ['pending', 'open'] };
    } else if (statusParam === 'completed') {
      // Visible to Technical wing + Crewing Officer (crew impact)
      const isAllowed = isTechnicalWing(actor) || isCrewingWing(actor) || isMdRole(actor);
      if (!isAllowed) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = includeHistory
        ? { $in: ['completed', 'closed', 'verified'] }
        : { $in: ['completed', 'closed'] };
    } else if (statusParam === 'closed') {
      const isAllowed = isTechnicalWing(actor) || isCrewingWing(actor) || isMdRole(actor);
      if (!isAllowed) {
        return { ok: true, count: 0, data: [] };
      }
      filter.status = 'closed';
    } else if (statusParam && statusParam !== 'all') {
      filter.status = statusParam;
    }

    // Optional vessel filter for shore users
    if (query.vesselId) {
      const vesselOid = oid(query.vesselId);
      if (vesselOid) {
        filter.vessel = vesselOid;
      }
    }
  }

  // 3. Search Filter
  if (query.search) {
    const s = String(query.search).trim();
    const searchRegex = new RegExp(s, 'i');
    const searchConditions = [
      { defectId: searchRegex },
      { description: searchRegex },
      { equipment: searchRegex },
      { vesselName: searchRegex },
      { title: searchRegex },
    ];
    if (filter.$and) {
      filter.$and.push({ $or: searchConditions });
    } else if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchConditions }];
      delete filter.$or;
    } else {
      filter.$or = searchConditions;
    }
  }

  const items = await Defect.find(filter)
    .populate('vessel', 'name imoNumber vesselType flag')
    .sort({ createdAt: -1 })
    .lean();

  return { ok: true, count: items.length, data: items };
}

/**
 * Create a new Technical Defect / Dry Dock record
 * Enforces permissions: Technical wing only (others get 403 "Role not permitted for this action")
 * Tamper-proof: status, createdBy, verified are strictly set by server.
 */
async function createTechnical(clientId, body = {}, actor = {}, options = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  // Authorization check: Only technical wing can write
  if (!canWriteTechnical(actor)) {
    throw httpError('Role not permitted for this action', 403);
  }

  // Field Validation: vesselId * is strictly required
  const rawVesselId = body.vesselId || body.vessel;
  if (!rawVesselId || !String(rawVesselId).trim()) {
    throw httpError('vesselId is required', 400);
  }
  const vesselOid = oid(rawVesselId);
  if (!vesselOid) {
    throw httpError('Valid vesselId is required', 400);
  }

  // Verify vessel exists under client
  const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid }).lean();
  const vesselName = vessel ? vessel.name : String(body.vesselName || '').trim();

  // Field Validation: description * is strictly required
  const description = String(body.description || '').trim();
  if (!description) {
    throw httpError('description is required', 400);
  }

  const equipment = String(body.equipment || '').trim();
  const rawSeverity = String(body.severity || 'Medium').trim();
  const severityMap = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
  const severity = severityMap[rawSeverity.toLowerCase()] || 'Medium';

  // Idempotency check via options.idempotencyKey or body.idempotencyKey
  const idempotencyKey = String(options.idempotencyKey || body.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const existingByIdem = await Defect.findOne({ client: clientOid, idempotencyKey }).lean();
    if (existingByIdem) {
      return { ok: true, duplicate: true, data: existingByIdem };
    }
  }

  // Duplicate Submit check: Submit the same payload twice without changing anything
  // PASS: same record ID, NO second row
  const existingSame = await Defect.findOne({
    client: clientOid,
    vessel: vesselOid,
    description,
    equipment,
  }).sort({ createdAt: -1 });

  if (existingSame) {
    if (body.defectId && String(body.defectId).trim() !== existingSame.defectId) {
      // Explicit different defectId requested -> proceed
    } else {
      return { ok: true, duplicate: true, data: existingSame.toObject() };
    }
  }

  // Defect ID auto-generation
  let defectId = String(body.defectId || '').trim();
  if (!defectId) {
    defectId = await nextSequentialDefectId(clientOid);
  }

  // Check unique defectId
  const existingByDefectId = await Defect.findOne({ client: clientOid, defectId });
  if (existingByDefectId) {
    if (
      String(existingByDefectId.vessel) === String(vesselOid) &&
      existingByDefectId.description.trim() === description
    ) {
      return { ok: true, duplicate: true, data: existingByDefectId.toObject() };
    }
    throw httpError(`Defect with ID ${defectId} already exists`, 409);
  }

  // Server-Set Field Tampering Protection:
  // Client-supplied status / createdBy / verified are completely IGNORED.
  // Status defaults to 'open', verified is false, createdBy is set to actor.
  const newDefect = new Defect({
    client: clientOid,
    defectId,
    vessel: vesselOid,
    vesselName,
    title: String(body.title || `${equipment ? equipment + ' - ' : ''}${description.slice(0, 40)}`).trim(),
    description,
    equipment,
    equipmentId: oid(body.equipmentId) || null,
    severity,
    category: String(body.category || 'Dry Dock').trim(),
    status: 'open', // SERVER SET
    verified: false, // SERVER SET
    crewImpact: body.crewImpact !== undefined ? Boolean(body.crewImpact) : true,
    dryDockRelated: body.dryDockRelated !== undefined ? Boolean(body.dryDockRelated) : true,
    assignedRole: String(body.assignedRole || 'tech_officer').trim(),
    assignedTo: oid(body.assignedTo) || null,
    assignedToName: String(body.assignedToName || '').trim(),
    assignedBy: actor.staffId ? oid(actor.staffId) : null,
    assignedByName: actor.staffName || '',
    createdBy: actor.staffId ? oid(actor.staffId) : oid(actor.userId),
    createdByName: actor.staffName || 'System',
    createdByRole: actor.role || '',
    idempotencyKey,
  });

  await newDefect.save();

  // Create linked Equipment if equipment name was provided and doesn't exist
  if (equipment) {
    try {
      const existingEquip = await Equipment.findOne({
        client: clientOid,
        vessel: vesselOid,
        name: equipment,
      });
      if (!existingEquip) {
        await Equipment.create({
          client: clientOid,
          vessel: vesselOid,
          name: equipment,
          equipmentCode: `EQ-${defectId.replace('DEF-', '')}`,
          status: 'Defective',
        });
      }
    } catch (e) {
      // non-fatal
    }
  }

  return { ok: true, duplicate: false, data: newDefect.toObject() };
}

/**
 * Get single Defect by defectId or _id
 */
async function getTechnicalById(clientId, idOrDefectId, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const query = {
    client: clientOid,
    $or: [{ defectId: idOrDefectId }],
  };
  const objId = oid(idOrDefectId);
  if (objId) query.$or.push({ _id: objId });

  const defect = await Defect.findOne(query).populate('vessel').lean();
  if (!defect) throw httpError('Technical record not found', 404);

  return { ok: true, data: defect };
}

/**
 * Update a Defect
 */
async function updateTechnical(clientId, idOrDefectId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  if (!canWriteTechnical(actor)) {
    throw httpError('Role not permitted for this action', 403);
  }

  const query = {
    client: clientOid,
    $or: [{ defectId: idOrDefectId }],
  };
  const objId = oid(idOrDefectId);
  if (objId) query.$or.push({ _id: objId });

  const defect = await Defect.findOne(query);
  if (!defect) throw httpError('Technical record not found', 404);

  if (body.description) defect.description = String(body.description).trim();
  if (body.equipment) defect.equipment = String(body.equipment).trim();
  if (body.severity) defect.severity = body.severity;
  if (body.title) defect.title = body.title;

  if (body.status) {
    const validStatuses = ['open', 'pending', 'in_progress', 'completed', 'closed', 'verified'];
    if (validStatuses.includes(body.status)) {
      defect.status = body.status;
      if (body.status === 'closed') {
        defect.closedBy = actor.staffId ? oid(actor.staffId) : oid(actor.userId);
        defect.closedByName = actor.staffName || 'System';
        defect.closedAt = new Date();
        if (body.closedNotes) defect.closedNotes = String(body.closedNotes);
      }
    }
  }

  if (body.assignedTo) {
    defect.assignedTo = oid(body.assignedTo);
    if (body.assignedToName) defect.assignedToName = body.assignedToName;
  }

  if (body.note) {
    defect.notes.push({
      author: actor.staffName || 'System',
      authorRole: actor.role || '',
      text: String(body.note),
      date: new Date(),
    });
  }

  await defect.save();
  return { ok: true, data: defect.toObject() };
}

/**
 * Close Defect
 */
async function closeTechnical(clientId, idOrDefectId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  if (!canWriteTechnical(actor)) {
    throw httpError('Role not permitted for this action', 403);
  }

  const query = {
    client: clientOid,
    $or: [{ defectId: idOrDefectId }],
  };
  const objId = oid(idOrDefectId);
  if (objId) query.$or.push({ _id: objId });

  const defect = await Defect.findOne(query);
  if (!defect) throw httpError('Technical record not found', 404);

  defect.status = 'closed';
  defect.closedBy = actor.staffId ? oid(actor.staffId) : oid(actor.userId);
  defect.closedByName = actor.staffName || 'System';
  defect.closedAt = new Date();
  if (body.notes || body.closedNotes) {
    defect.closedNotes = String(body.notes || body.closedNotes);
  }

  await defect.save();
  return { ok: true, data: defect.toObject() };
}

/**
 * Verify Defect (Tech Director or Admin only)
 */
async function verifyTechnical(clientId, idOrDefectId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const roleNorm = normalizeRole(actor.role);
  const isVerifier =
    actor.userType === 'admin' ||
    roleNorm === ROLES.TECH_DIRECTOR ||
    roleNorm.includes('tech_director');

  if (!isVerifier) {
    throw httpError('Only Tech Director can verify technical records', 403);
  }

  const query = {
    client: clientOid,
    $or: [{ defectId: idOrDefectId }],
  };
  const objId = oid(idOrDefectId);
  if (objId) query.$or.push({ _id: objId });

  const defect = await Defect.findOne(query);
  if (!defect) throw httpError('Technical record not found', 404);

  defect.verified = true;
  defect.verifiedBy = actor.staffId ? oid(actor.staffId) : oid(actor.userId);
  defect.verifiedByName = actor.staffName || 'Tech Director';
  defect.verifiedAt = new Date();
  if (body.notes) defect.verificationNotes = String(body.notes);

  await defect.save();
  return { ok: true, data: defect.toObject() };
}

/**
 * List Equipment
 */
async function listEquipment(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  if (query.vesselId) {
    const vesselOid = oid(query.vesselId);
    if (vesselOid) filter.vessel = vesselOid;
  }
  const items = await Equipment.find(filter).sort({ name: 1 }).lean();
  return { ok: true, count: items.length, data: items };
}

/**
 * List Job Orders
 */
async function listJobOrders(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  if (query.vesselId) {
    const vesselOid = oid(query.vesselId);
    if (vesselOid) filter.vessel = vesselOid;
  }
  if (query.defectId) {
    const defect = await Defect.findOne({ client: clientOid, defectId: query.defectId });
    if (defect) filter.defect = defect._id;
  }
  const items = await JobOrder.find(filter).sort({ createdAt: -1 }).lean();
  return { ok: true, count: items.length, data: items };
}

module.exports = {
  listTechnical,
  createTechnical,
  getTechnicalById,
  updateTechnical,
  closeTechnical,
  verifyTechnical,
  listEquipment,
  listJobOrders,
  isTechnicalWing,
  canWriteTechnical,
  isCrewingWing,
};
