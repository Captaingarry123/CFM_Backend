const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { auth, clientAuth, vesselAuth } = require('../middleware/auth');
const CrewChange = require('../models/CrewChange');
const Approval = require('../models/Approval');
const Crew = require('../models/Crew');
const CrewAssignment = require('../models/CrewAssignment');
const Vessel = require('../models/Vessel');
const {
  canViewCrewChanges,
  isFleetDirector,
  isVesselMaster,
  isCrewingOffice,
  canCreateCrewChanges,
} = require('../utils/crewChangeRoles');
const {
  notifyCrewChangeSubmitted,
  notifyCrewChangeCompleted,
} = require('../services/crewChangeNotificationService');
const { createCrewChangeApproval } = require('../services/approvalService');
const { emitSocketEvent } = require('../services/socketService');
const { attachPortalRole } = require('../middleware/rbac');

function crewChangeAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Not authenticated',
      message: 'Not authenticated',
    });
  }
  return auth(req, res, next);
}

function serializeCrewChange(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject({ virtuals: true }) : { ...doc };
  const id = String(obj._id);
  const vesselId = obj.vessel && typeof obj.vessel === 'object'
    ? (obj.vessel._id || obj.vessel.id)
    : obj.vessel;
  obj.crewChangeId = id;
  obj.id = id;
  obj.plannedDate = obj.targetDate || null;
  obj.vesselId = vesselId || null;
  if (obj.estimatedCostUSD == null) obj.estimatedCostUSD = obj.actualCostUSD || 0;
  return obj;
}

function stripClientOwnedFields(body = {}) {
  const clean = { ...body };
  delete clean.status;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.verified;
  delete clean.submittedAt;
  delete clean.submittedBy;
  delete clean.approvedAt;
  delete clean.completedAt;
  delete clean.completedBy;
  delete clean.completedByName;
  delete clean.approval;
  delete clean.client;
  delete clean._id;
  delete clean.id;
  delete clean.crewChangeId;
  return clean;
}

async function populateCrewChange(id) {
  return CrewChange.findById(id)
    .populate('vessel', 'name imoNumber')
    .populate('approval')
    .populate('onSigners.crew', 'personalInfo.firstName personalInfo.lastName')
    .populate('offSigners.crew', 'personalInfo.firstName personalInfo.lastName');
}

async function broadcastCrewChangeUpdated(id) {
  const populated = await populateCrewChange(id);
  if (populated) emitSocketEvent('crew_change:updated', serializeCrewChange(populated));
  return populated;
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    return req.user?.vessel?.client || req.user?.client || null;
  }
  return req.user?._id || null;
}

function getStaffId(req) {
  return req.user?.staffId || null;
}

async function nextReferenceCode(clientId) {
  const year = new Date().getFullYear();
  const prefix = `CC-${year}-`;
  const latest = await CrewChange.findOne({
    client: clientId,
    referenceCode: new RegExp(`^${prefix}`),
  })
    .sort({ referenceCode: -1 })
    .select('referenceCode')
    .lean();

  let seq = 1;
  if (latest?.referenceCode) {
    const part = latest.referenceCode.split('-').pop();
    const n = parseInt(part, 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function normalizeSigners(list = []) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => ({
      crew: s.crew || s.crewId || undefined,
      name: s.name || s.crewName || '',
      rank: s.rank || s.position || '',
      nationality: s.nationality || '',
      notes: s.notes || '',
    }))
    .filter((s) => s.crew || s.name);
}

const CHANGE_TYPE_ENUM = new Set([
  'Planned Rotation',
  'Relief Rotation',
  'Emergency Replacement',
  'Contract Completion',
  'Medical Repatriation',
  'Medical',
  'Compassionate',
  'Performance',
  'Dry Dock',
  'Sign On',
  'Sign Off',
  'Transfer',
  'Other',
]);

function normalizeChangeType(raw = '') {
  const value = String(raw || '').trim();
  if (!value) return 'Planned Rotation';
  if (CHANGE_TYPE_ENUM.has(value)) return value;
  const key = value.toLowerCase();
  if (key.includes('relief') || key.includes('rotation') || key.includes('planned')) {
    return 'Relief Rotation';
  }
  if (key.includes('emergency')) return 'Emergency Replacement';
  if (key.includes('contract')) return 'Contract Completion';
  if (key.includes('medical') || key.includes('repatriat')) return 'Medical Repatriation';
  if (key.includes('compassion')) return 'Compassionate';
  if (key.includes('performance') || key.includes('disciplin')) return 'Performance';
  if (key.includes('dry')) return 'Dry Dock';
  if (key.includes('sign on') || key.includes('sign-on')) return 'Sign On';
  if (key.includes('sign off') || key.includes('sign-off')) return 'Sign Off';
  if (key.includes('transfer')) return 'Transfer';
  return 'Other';
}

function parseFlexibleDate(raw) {
  if (!raw) return undefined;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  const str = String(raw).trim();
  if (!str) return undefined;
  // DD-MM-YYYY or DD/MM/YYYY
  const dmy = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) {
    const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function mapTabToStatuses(tab) {
  const t = String(tab || '').toLowerCase();
  if (t === 'upcoming') return ['draft', 'pending_approval', 'approved'];
  if (t === 'in_progress' || t === 'in-progress' || t === 'inprogress') {
    return ['pending_approval', 'approved'];
  }
  if (t === 'pending') return ['pending_approval'];
  if (t === 'completed') return ['completed'];
  if (t === 'draft') return ['draft'];
  return null;
}

function normalizeStatusQuery(status) {
  const raw = String(status || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'pending') return ['pending_approval'];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

async function findRecentDuplicate(clientId, payload) {
  const since = new Date(Date.now() - 2 * 60 * 1000);
  const vesselId = payload.vessel;
  const port = String(payload.port || '').trim().toLowerCase();
  const target = payload.targetDate ? new Date(payload.targetDate).getTime() : null;
  const recent = await CrewChange.find({
    client: clientId,
    vessel: vesselId,
    createdAt: { $gte: since },
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();
  return recent.find((row) => {
    const samePort = String(row.port || '').trim().toLowerCase() === port;
    const rowDate = row.targetDate ? new Date(row.targetDate).getTime() : null;
    const sameDate = target == null || rowDate == null || rowDate === target;
    return samePort && sameDate;
  });
}

async function resolveVesselClient(vesselId) {
  const vessel = await Vessel.findById(vesselId).select('client name');
  return vessel;
}

router.use(crewChangeAuth);
router.use(attachPortalRole);

/**
 * GET /api/crew-changes
 * Query: status, tab, vesselId, page, limit, includeHistory, overdue
 */
router.get('/', async (req, res) => {
  try {
    const userType = req.userType;

    if (userType === 'admin') {
      // admin can list all with optional filters
    } else if (userType === 'vessel') {
      // vessel master/admin can see their vessel's crew changes
    } else if (!canViewCrewChanges(req.user, userType)) {
      return res.status(403).json({ message: 'Access denied to crew changes.' });
    }

    const {
      status,
      tab,
      vesselId,
      page = 1,
      limit = 50,
      includeHistory,
    } = req.query;

    const query = {};
    const history = includeHistory === 'true' || includeHistory === true;

    if (userType === 'vessel') {
      const vesselObjId = req.user.vessel?._id || req.user.vessel;
      query.vessel = vesselObjId;
      if (!status && !tab) {
        query.status = { $in: ['pending_approval', 'approved', 'completed'] };
      }
    } else if (userType !== 'admin') {
      query.client = getClientId(req);
    } else if (req.query.clientId) {
      query.client = req.query.clientId;
    }

    const tabStatuses = mapTabToStatuses(tab);
    if (tabStatuses) {
      query.status = { $in: tabStatuses };
    } else if (status) {
      const statuses = normalizeStatusQuery(status);
      if (statuses?.length === 1) query.status = statuses[0];
      else if (statuses?.length > 1) query.status = { $in: statuses };
    }

    // Vessel-bound roles ignore a foreign vesselId in the query (own vessel only).
    if (vesselId && userType !== 'vessel') {
      query.vessel = vesselId;
    }

    if (req.query.overdue === 'true') {
      query.targetDate = { $lt: new Date() };
      query.status = { $in: ['draft', 'pending_approval', 'approved'] };
    }

    // PART 5 — Fleet Director sees DONE, not PENDING.
    if (userType !== 'admin' && userType !== 'vessel' && isFleetDirector(req.user) && !isCrewingOffice(req.user)) {
      const pendingOnly = query.status === 'pending_approval'
        || (query.status && query.status.$in && query.status.$in.length > 0
          && query.status.$in.every((s) => s === 'pending_approval'));
      if (pendingOnly && !history) {
        query.status = { $in: [] };
      } else if (!status && !tab && req.query.overdue !== 'true') {
        query.status = { $in: ['approved', 'completed', 'rejected', 'cancelled'] };
      } else if (query.status && query.status.$in) {
        query.status.$in = query.status.$in.filter((s) => s !== 'pending_approval' && s !== 'draft');
      } else if (query.status === 'pending_approval' || query.status === 'draft') {
        query.status = { $in: [] };
      }
    }

    const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const [items, total] = await Promise.all([
      CrewChange.find(query)
        .populate('vessel', 'name imoNumber flag type')
        .populate('onSigners.crew', 'personalInfo.firstName personalInfo.lastName rank')
        .populate('offSigners.crew', 'personalInfo.firstName personalInfo.lastName rank')
        .populate('approval')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit, 10)),
      CrewChange.countDocuments(query),
    ]);

    res.json({
      ok: true,
      success: true,
      data: items.map(serializeCrewChange),
      pagination: {
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        total,
        pages: Math.ceil(total / parseInt(limit, 10)) || 1,
      },
    });
  } catch (error) {
    console.error('[GET /crew-changes]', error);
    res.status(500).json({ message: error.message || 'Failed to list crew changes' });
  }
});

/**
 * GET /api/crew-changes/:id
 */
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Crew change not found' });
    }
    const item = await CrewChange.findById(req.params.id)
      .populate('vessel', 'name imoNumber flag type client')
      .populate('onSigners.crew')
      .populate('offSigners.crew')
      .populate('approval');

    if (!item) {
      return res.status(404).json({ message: 'Crew change not found' });
    }

    if (req.userType === 'vessel') {
      const vesselObjId = String(req.user.vessel?._id || req.user.vessel);
      if (String(item.vessel._id || item.vessel) !== vesselObjId) {
        return res.status(403).json({ message: 'Access denied' });
      }
    } else if (req.userType !== 'admin') {
      if (String(item.client) !== String(getClientId(req))) {
        return res.status(403).json({ message: 'Access denied' });
      }
      if (!canViewCrewChanges(req.user, req.userType)) {
        return res.status(403).json({ message: 'Access denied' });
      }
    }

    res.json({ ok: true, success: true, data: serializeCrewChange(item) });
  } catch (error) {
    console.error('[GET /crew-changes/:id]', error);
    res.status(500).json({ message: error.message || 'Failed to get crew change' });
  }
});

/**
 * POST /api/crew-changes
 * Create draft (Crewing Officer / shore staff with access)
 */
router.post('/', clientAuth, async (req, res) => {
  try {
    if (req.userType !== 'admin' && !canCreateCrewChanges(req.user, req.userType)) {
      return res.status(403).json({
        ok: false,
        error: 'Role not permitted for this action',
        message: 'Role not permitted for this action',
      });
    }

    const body = stripClientOwnedFields(req.body || {});
    const {
      vesselId,
      vessel,
      vesselName,
      changeType,
      port,
      targetDate,
      plannedDate,
      reason,
      notes,
      handoverNotes,
      specialEquipmentTraining,
      priority,
      onSigners,
      offSigners,
      country,
      agentId,
      estimatedCostUSD,
    } = body;

    let resolvedVesselId = vesselId || vessel;
    let vesselDoc = resolvedVesselId ? await resolveVesselClient(resolvedVesselId) : null;

    // Allow create from UI selects that still store vessel display name
    if (!vesselDoc && (vesselName || resolvedVesselId)) {
      const nameQuery = String(vesselName || resolvedVesselId).trim();
      vesselDoc = await Vessel.findOne({
        client: getClientId(req),
        name: new RegExp(`^${nameQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      }).select('_id client name');
      if (vesselDoc) resolvedVesselId = vesselDoc._id;
    }

    if (!resolvedVesselId || !vesselDoc) {
      return res.status(400).json({ ok: false, error: 'vesselId is required (or a valid vessel name)' });
    }
    if (!String(port || '').trim()) {
      return res.status(400).json({ ok: false, error: 'port is required' });
    }
    if (!parseFlexibleDate(targetDate || plannedDate)) {
      return res.status(400).json({ ok: false, error: 'plannedDate (targetDate) is required' });
    }

    const clientId = getClientId(req);
    if (String(vesselDoc.client) !== String(clientId)) {
      return res.status(403).json({ message: 'Vessel does not belong to your organization' });
    }

    const normalizedOn = normalizeSigners(onSigners);
    const normalizedOff = normalizeSigners(offSigners);
    if (!normalizedOn.length && !normalizedOff.length) {
      return res.status(400).json({
        ok: false,
        error: 'Add at least one on-signer or off-signer',
      });
    }

    const draftPayload = {
      vessel: resolvedVesselId,
      port: String(port).trim(),
      targetDate: parseFlexibleDate(targetDate || plannedDate),
      onSigners: normalizedOn,
      offSigners: normalizedOff,
    };
    const duplicate = await findRecentDuplicate(clientId, draftPayload);
    if (duplicate) {
      const populatedDup = await CrewChange.findById(duplicate._id)
        .populate('vessel', 'name imoNumber')
        .populate('onSigners.crew', 'personalInfo.firstName personalInfo.lastName')
        .populate('offSigners.crew', 'personalInfo.firstName personalInfo.lastName');
      return res.status(201).json({
        ok: true,
        success: true,
        duplicate: true,
        message: 'Crew change already saved',
        data: serializeCrewChange(populatedDup),
      });
    }

    const referenceCode = await nextReferenceCode(clientId);

    const crewChange = await CrewChange.create({
      client: clientId,
      referenceCode,
      vessel: resolvedVesselId,
      changeType: normalizeChangeType(changeType),
      port: String(port).trim(),
      country: String(country || '').trim(),
      agentId: String(agentId || '').trim(),
      targetDate: parseFlexibleDate(targetDate || plannedDate),
      reason,
      notes: notes || '',
      handoverNotes: handoverNotes || '',
      specialEquipmentTraining: specialEquipmentTraining || '',
      priority: priority || 'normal',
      status: 'draft',
      onSigners: normalizedOn,
      offSigners: normalizedOff,
      createdBy: getStaffId(req),
      createdByName: req.user.staffName || req.user.contactPerson || '',
      actualCostUSD: Number(estimatedCostUSD ?? body.actualCostUSD ?? body.costUSD) || 0,
      travelCostUSD: Number(body.travelCostUSD) || 0,
    });

    if ((crewChange.actualCostUSD || 0) > 0 || (crewChange.travelCostUSD || 0) > 0) {
      const { rollCrewChangeCostsIntoBudget } = require('../services/budgetService');
      await rollCrewChangeCostsIntoBudget(crewChange, {
        role: req.portalRole,
        userType: req.userType,
        userId: req.user?._id,
        staffId: getStaffId(req),
        staffName: req.user.staffName || req.user.contactPerson || '',
      });
    }

    const populated = await CrewChange.findById(crewChange._id)
      .populate('vessel', 'name imoNumber')
      .populate('onSigners.crew', 'personalInfo.firstName personalInfo.lastName')
      .populate('offSigners.crew', 'personalInfo.firstName personalInfo.lastName');

    emitSocketEvent('crew_change:created', serializeCrewChange(populated));

    res.status(201).json({
      ok: true,
      success: true,
      message: 'Crew change created as draft',
      data: serializeCrewChange(populated),
    });
  } catch (error) {
    console.error('[POST /crew-changes]', error);
    res.status(500).json({ message: error.message || 'Failed to create crew change' });
  }
});

/**
 * PATCH /api/crew-changes/:id
 * Update draft
 */
router.patch('/:id', clientAuth, async (req, res) => {
  try {
    const item = await CrewChange.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Crew change not found' });
    if (String(item.client) !== String(getClientId(req))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const body = stripClientOwnedFields(req.body || {});
    const {
      vesselId,
      vessel,
      changeType,
      port,
      targetDate,
      plannedDate,
      reason,
      notes,
      handoverNotes,
      specialEquipmentTraining,
      priority,
      onSigners,
      offSigners,
      actualCostUSD,
      costUSD,
      travelCostUSD,
      country,
      agentId,
      estimatedCostUSD,
    } = body;

    let costsChanged = false;
    if (actualCostUSD != null || costUSD != null || estimatedCostUSD != null) {
      item.actualCostUSD = Number(actualCostUSD ?? costUSD ?? estimatedCostUSD) || 0;
      costsChanged = true;
    }
    if (travelCostUSD != null) {
      item.travelCostUSD = Number(travelCostUSD) || 0;
      costsChanged = true;
    }

    const handoverUpdates =
      handoverNotes !== undefined || specialEquipmentTraining !== undefined;
    const otherUpdates = vesselId || vessel || changeType !== undefined || port !== undefined
      || targetDate !== undefined || plannedDate !== undefined || reason !== undefined || notes !== undefined
      || priority !== undefined || onSigners !== undefined || offSigners !== undefined
      || country !== undefined || agentId !== undefined;

    if (item.status !== 'draft' && otherUpdates) {
      return res.status(400).json({ message: 'Only draft crew changes can be edited' });
    }

    if (['cancelled', 'rejected'].includes(item.status) && handoverUpdates) {
      return res.status(400).json({ message: 'Cannot update handover notes on a closed crew change' });
    }

    if (item.status === 'draft') {
      if (vesselId || vessel) {
        const vid = vesselId || vessel;
        const vesselDoc = await resolveVesselClient(vid);
        if (!vesselDoc || String(vesselDoc.client) !== String(getClientId(req))) {
          return res.status(400).json({ message: 'Invalid vessel' });
        }
        item.vessel = vid;
      }
      if (changeType !== undefined) item.changeType = changeType;
      if (port !== undefined) item.port = port;
      if (country !== undefined) item.country = country;
      if (agentId !== undefined) item.agentId = agentId;
      if (targetDate !== undefined || plannedDate !== undefined) {
        item.targetDate = parseFlexibleDate(targetDate || plannedDate) || null;
      }
      if (reason !== undefined) item.reason = reason;
      if (notes !== undefined) item.notes = notes;
      if (priority !== undefined) item.priority = priority;
      if (onSigners !== undefined) item.onSigners = normalizeSigners(onSigners);
      if (offSigners !== undefined) item.offSigners = normalizeSigners(offSigners);
    }

    if (handoverNotes !== undefined) item.handoverNotes = handoverNotes;
    if (specialEquipmentTraining !== undefined) {
      item.specialEquipmentTraining = specialEquipmentTraining;
    }

    await item.save();

    if (costsChanged) {
      const { rollCrewChangeCostsIntoBudget } = require('../services/budgetService');
      await rollCrewChangeCostsIntoBudget(item, {
        role: req.portalRole,
        userType: req.userType,
        userId: req.user?._id,
        staffId: getStaffId(req),
        staffName: req.user.staffName || req.user.contactPerson || '',
      });
    }

    const populated = await broadcastCrewChangeUpdated(item._id);

    res.json({ ok: true, success: true, data: serializeCrewChange(populated) });
  } catch (error) {
    console.error('[PATCH /crew-changes/:id]', error);
    res.status(500).json({ message: error.message || 'Failed to update crew change' });
  }
});

/**
 * POST /api/crew-changes/:id/submit
 * Submit draft for approval → creates Approval (Supt → Manager), notifies Master + Supt
 */
router.post('/:id/submit', clientAuth, async (req, res) => {
  try {
    const item = await CrewChange.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Crew change not found' });
    if (String(item.client) !== String(getClientId(req))) {
      return res.status(403).json({ message: 'Access denied' });
    }
    if (item.status === 'pending_approval' && item.approval) {
      const populatedPending = await broadcastCrewChangeUpdated(item._id);
      return res.json({
        ok: true,
        success: true,
        duplicate: true,
        message: 'Crew change already submitted for approval',
        data: serializeCrewChange(populatedPending),
      });
    }
    if (item.status !== 'draft') {
      return res.status(400).json({
        message: `Cannot submit. Current status is "${item.status}". Only drafts can be submitted.`,
      });
    }

    if ((!item.onSigners || item.onSigners.length === 0) && (!item.offSigners || item.offSigners.length === 0)) {
      return res.status(400).json({
        message: 'Add at least one sign-on or sign-off crew member before submitting.',
      });
    }

    const approval = await createCrewChangeApproval(item, {
      staffId: getStaffId(req) || item.createdBy,
      staffName: req.user.staffName || item.createdByName || '',
    });

    item.status = 'pending_approval';
    item.submittedAt = new Date();
    item.submittedBy = getStaffId(req);
    item.approval = approval._id;
    await item.save();

    const notifyResult = await notifyCrewChangeSubmitted(item, item.client);

    const populated = await broadcastCrewChangeUpdated(item._id);

    res.json({
      ok: true,
      success: true,
      message: 'Crew change submitted for approval',
      data: serializeCrewChange(populated),
      notifications: notifyResult,
    });
  } catch (error) {
    console.error('[POST /crew-changes/:id/submit]', error);
    res.status(500).json({ message: error.message || 'Failed to submit crew change' });
  }
});

/**
 * POST /api/crew-changes/:id/complete
 * Master completes approved crew change → updates ON/OFF crew + assignments
 */
router.post('/:id/complete', vesselAuth, async (req, res) => {
  if (!isVesselMaster(req.user, req.userType) && req.user.role !== 'Vessel Admin') {
    return res.status(403).json({ message: 'Only Vessel Master can complete crew changes.' });
  }

  const item = await CrewChange.findById(req.params.id);
  if (!item) {
    return res.status(404).json({ message: 'Crew change not found' });
  }

  const vesselObjId = String(req.user.vessel?._id || req.user.vessel);
  if (String(item.vessel) !== vesselObjId) {
    return res.status(403).json({ message: 'This crew change belongs to another vessel.' });
  }

  if (item.status !== 'approved') {
    const code = ['draft', 'pending_approval'].includes(item.status) ? 409 : 400;
    return res.status(code).json({
      ok: false,
      error: `Cannot complete from status '${item.status}'`,
      message: `Cannot complete from status '${item.status}'`,
    });
  }

  let session = null;
  try {
    session = await mongoose.startSession();
    session.startTransaction();
  } catch {
    if (session) {
      session.endSession();
      session = null;
    }
  }

  const run = async (sess) => {
    const q = (query) => (sess ? query.session(sess) : query);
    const live = sess ? await CrewChange.findById(item._id).session(sess) : item;
    const vesselId = live.vessel;
    const clientId = live.client;
    const completeDate = new Date();

    for (const signer of live.onSigners || []) {
      if (!signer.crew) continue;
      const crew = await q(Crew.findById(signer.crew));
      if (!crew) continue;

      let assignment = null;
      if (crew.currentAssignment) {
        assignment = await q(CrewAssignment.findById(crew.currentAssignment));
      }
      if (!assignment) {
        assignment = new CrewAssignment({
          crew: crew._id,
          vessel: vesselId,
          client: clientId,
          assignmentType: 'joining',
          joiningDate: live.targetDate || completeDate,
          joiningPort: live.port || '',
          joiningNotes: `Crew change ${live.referenceCode}`,
          status: 'Active',
          assignedAt: completeDate,
        });
      }
      assignment.status = 'Active';
      assignment.vessel = vesselId;
      assignment.actualSignOn = completeDate;
      assignment.joiningDate = assignment.joiningDate || live.targetDate || completeDate;
      assignment.joiningPort = assignment.joiningPort || live.port || '';
      await assignment.save(sess ? { session: sess } : undefined);

      crew.currentVessel = vesselId;
      crew.currentAssignment = assignment._id;
      crew.assignmentStatus = 'Assigned';
      crew.crewType = 'onboard';
      crew.operationalStatus = 'onboard';
      await crew.save(sess ? { session: sess } : undefined);
    }

    for (const signer of live.offSigners || []) {
      if (!signer.crew) continue;
      const crew = await q(Crew.findById(signer.crew));
      if (!crew) continue;

      if (crew.currentAssignment) {
        await q(CrewAssignment.findByIdAndUpdate(
          crew.currentAssignment,
          {
            status: 'Completed',
            actualSignOff: completeDate,
            signOffDate: completeDate,
            signOffReason: 'Contract Completed',
            signOffNote: `Crew change ${live.referenceCode}`,
            completedAt: completeDate,
          }
        ));
      }

      crew.currentVessel = null;
      crew.currentAssignment = null;
      crew.assignmentStatus = 'On Leave';
      crew.operationalStatus = 'on_leave';
      await crew.save(sess ? { session: sess } : undefined);
    }

    const { assertCrewChangeOnboardingReady } = require('../services/onboardingService');
    await assertCrewChangeOnboardingReady(live);

    live.status = 'completed';
    live.completedAt = completeDate;
    live.completedBy = req.user._id;
    live.completedByName = req.user.fullName || '';
    await live.save(sess ? { session: sess } : undefined);
    return live;
  };

  try {
    await run(session);
    if (session) await session.commitTransaction();

    await notifyCrewChangeCompleted(item, item.client);
    const populated = await broadcastCrewChangeUpdated(item._id);
    return res.json({
      ok: true,
      success: true,
      message: 'Crew change completed. Crew and assignments updated.',
      data: serializeCrewChange(populated),
    });
  } catch (error) {
    if (session) await session.abortTransaction().catch(() => {});
    console.error('[POST /crew-changes/:id/complete]', error);
    const status = error.status || 500;
    return res.status(status).json({
      ok: false,
      error: error.message || 'Failed to complete crew change',
      message: error.message || 'Failed to complete crew change',
    });
  } finally {
    if (session) session.endSession();
  }
});

/**
 * POST /api/crew-changes/:id/cancel
 */
router.post('/:id/cancel', clientAuth, async (req, res) => {
  try {
    const item = await CrewChange.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Crew change not found' });
    if (String(item.client) !== String(getClientId(req))) {
      return res.status(403).json({ message: 'Access denied' });
    }
    if (['completed', 'cancelled'].includes(item.status)) {
      return res.status(400).json({ message: `Cannot cancel a ${item.status} crew change` });
    }

    item.status = 'cancelled';
    await item.save();

    if (item.approval) {
      await Approval.findByIdAndUpdate(item.approval, {
        status: 'cancelled',
        completedAt: new Date(),
      });
    }

    const populated = await broadcastCrewChangeUpdated(item._id);

    res.json({ ok: true, success: true, data: serializeCrewChange(populated || item) });
  } catch (error) {
    console.error('[POST /crew-changes/:id/cancel]', error);
    res.status(500).json({ message: error.message || 'Failed to cancel crew change' });
  }
});

/**
 * DELETE /api/crew-changes/:id
 */
router.delete('/:id', clientAuth, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.json({ success: true, message: 'Record deleted' });
    }
    const item = await CrewChange.findById(req.params.id);
    if (!item) {
      return res.json({ success: true, message: 'Record deleted' });
    }
    if (req.userType !== 'admin' && String(item.client) !== String(getClientId(req))) {
      return res.status(403).json({ message: 'Access denied' });
    }

    if (item.approval) {
      await Approval.findByIdAndDelete(item.approval).catch(() => null);
    }
    await CrewChange.findByIdAndDelete(req.params.id);

    emitSocketEvent('crew_change:deleted', { id: req.params.id });

    res.json({ ok: true, success: true, message: 'Crew change deleted successfully' });
  } catch (error) {
    console.error('[DELETE /crew-changes/:id]', error);
    res.status(500).json({ message: error.message || 'Failed to delete crew change' });
  }
});

module.exports = router;
