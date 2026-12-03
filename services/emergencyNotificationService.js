/**
 * F11 — Emergency Response (Phase 1)
 *
 * Collection: Notification (channel: emergency, severity: critical)
 * Record id: notificationId (EMR-YYYY-NNNN)
 *
 * Create / assign: DPA. Approval is skipped — the row is broadcast immediately
 * and stored as approved so the vessel can execute it.
 * Complete: Vessel Master of that vessel. Final status is acknowledged.
 * Pending: every notified role (vessel-bound roles stay on their own vessels).
 * Completed history: DPA, MD, Fleet Director, Crewing Manager.
 */

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { createPortalNotification } = require('./portalNotificationService');
const { emitSocketEvent } = require('./socketService');

const EMERGENCY_READ_ROLES = [
  ROLES.DPA,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.MASTER,
  ROLES.HOD,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_COORDINATOR,
];

const EMERGENCY_WRITE_ROLES = [ROLES.DPA];

const DONE_ROLES = [
  ROLES.DPA,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.CREWING_MANAGER,
];

const CREWING_OFFICE_NOTIFY_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_COORDINATOR,
];

const ACTIVE_STATUSES = ['sent', 'approved'];
const DONE_STATUSES = ['completed', 'acknowledged'];
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const EMERGENCY_SEVERITY_LEVELS = ['critical', 'high', 'medium', 'low'];

const EMERGENCY_PRIORITY_BY_SEVERITY = {
  critical: 'urgent',
  high: 'high',
  medium: 'medium',
  low: 'low',
};

function normalizeEmergencySeverity(value) {
  return String(value ?? '').trim().toLowerCase();
}

function isValidEmergencySeverity(value) {
  return EMERGENCY_SEVERITY_LEVELS.includes(normalizeEmergencySeverity(value));
}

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

function canReadEmergency(role) {
  return roleAllowed(role, EMERGENCY_READ_ROLES);
}

function canWriteEmergency(role) {
  return roleAllowed(role, EMERGENCY_WRITE_ROLES);
}

function assertRead(actor = {}) {
  if (canReadEmergency(actor.role) || actor.designationAllowsRead) return;
  throw httpError('Not authorized to view Emergency Response', 403);
}

function assertWrite(actor = {}) {
  if (canWriteEmergency(actor.role) || actor.isDpa) return;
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
  delete clean.sent;
  delete clean.sentAt;
  delete clean.notificationId;
  delete clean.notificationCode;
  delete clean.id;
  delete clean._id;
  delete clean.client;
  delete clean.channel;
  delete clean.type;
  delete clean.completedAt;
  delete clean.completedBy;
  delete clean.acknowledgedAt;
  delete clean.officeNotifiedAt;
  delete clean.phase;
  return clean;
}

function requiredText(value) {
  return String(value ?? '').trim();
}

function vesselBelongsToActor(actor, vesselId) {
  if (!vesselId) return false;
  const key = String(vesselId);
  return (actor.boundVesselIds || []).some((id) => String(id) === key);
}

function seesCompleted(actor = {}) {
  if (roleAllowed(actor.role, DONE_ROLES)) return true;
  // Master / vessel-bound — own-vessel acknowledged history (Acknowledged tab)
  if (actor.isMaster || actor.isVesselBound) return true;
  // Crewing office + other read roles — read-only acknowledged history
  if (canReadEmergency(actor.role) || actor.designationAllowsRead) return true;
  return false;
}

function applyVesselScope(filter, query, actor) {
  if (actor.isVesselBound) {
    let ids = (actor.boundVesselIds || []).map((id) => oid(id)).filter(Boolean);
    if (!ids.length && actor.ownVesselId) {
      const own = oid(actor.ownVesselId);
      if (own) ids = [own];
    }
    if (ids.length) filter.vessel = { $in: ids };
    return;
  }
  const requested = String(query.vesselId || query.vessel || '').trim();
  if (requested && mongoose.Types.ObjectId.isValid(requested)) {
    filter.vessel = oid(requested);
  }
}

function serializeEmergency(doc, { includeHistory = false } = {}) {
  if (!doc) return null;
  const n = doc.toObject ? doc.toObject() : doc;
  const notificationId = n.notificationCode || String(n._id);
  const vesselDoc = n.vessel && typeof n.vessel === 'object' && n.vessel.name != null
    ? n.vessel
    : null;
  const vesselId = vesselDoc
    ? String(vesselDoc._id || vesselDoc.id)
    : (n.vessel ? String(n.vessel._id || n.vessel) : null);
  const row = {
    _id: n._id,
    id: notificationId,
    notificationId,
    vesselId,
    vesselName: vesselDoc?.name || n.vesselName || '',
    vesselCode: vesselDoc?.vesselCode || n.vesselCode || '',
    title: n.title || '',
    severity: n.severity || 'critical',
    body: n.body || '',
    status: n.status || 'approved',
    sent: Boolean(n.sent),
    verified: Boolean(n.verified),
    createdBy: n.createdBy || null,
    createdByName: n.createdByName || '',
    completedAt: n.completedAt || null,
    completedByName: n.completedByName || '',
    acknowledgedAt: n.acknowledgedAt || null,
    client: n.client || null,
    phase: 1,
    channel: 'emergency',
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
  if (includeHistory) {
    row.history = [
      n.sentAt ? { status: 'sent', at: n.sentAt } : null,
      { status: 'approved', at: n.sentAt || n.createdAt || null },
      n.completedAt ? { status: 'completed', at: n.completedAt } : null,
      n.acknowledgedAt ? { status: 'acknowledged', at: n.acknowledgedAt } : null,
    ].filter(Boolean);
  }
  return row;
}

async function nextNotificationCode(clientId) {
  const year = new Date().getFullYear();
  const prefix = `EMR-${year}-`;
  const latest = await Notification.findOne({
    client: clientId,
    notificationCode: new RegExp(`^${prefix}`),
  })
    .sort({ notificationCode: -1 })
    .select('notificationCode')
    .lean();
  let seq = 1;
  if (latest?.notificationCode) {
    const part = String(latest.notificationCode).split('-').pop();
    const n = parseInt(part, 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

async function loadEmergency(clientId, idOrCode) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const key = String(idOrCode || '').trim();
  if (!key) throw httpError('Invalid notification id', 400);

  const base = { client: clientOid, channel: 'emergency' };
  const vesselPopulate = { path: 'vessel', select: 'name vesselCode imo' };
  if (mongoose.Types.ObjectId.isValid(key) && String(oid(key)) === key) {
    const byId = await Notification.findOne({ ...base, _id: key }).populate(vesselPopulate);
    if (byId) return byId;
  }
  return Notification.findOne({ ...base, notificationCode: key }).populate(vesselPopulate);
}

function emitEmergencyEvent(action, clientOid, row, includeHistory = false) {
  const payload = serializeEmergency(row, { includeHistory });
  emitSocketEvent('notification:updated', {
    action,
    clientId: String(clientOid),
    notificationId: payload.notificationId,
    record: payload,
  });
}

async function listEmergencies(clientId, query = {}, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const statusRaw = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;

  if (statusRaw === 'completed' && !includeHistory) {
    return { ok: true, data: [] };
  }
  if (statusRaw === 'completed' && !seesCompleted(actor)) {
    return { ok: true, data: [] };
  }

  const filter = {
    client: clientOid,
    channel: 'emergency',
  };

  if (statusRaw === 'pending') {
    filter.status = { $in: ACTIVE_STATUSES };
  } else if (statusRaw === 'completed') {
    filter.status = { $in: DONE_STATUSES };
  } else if (['draft', 'sent', 'approved', 'completed', 'acknowledged'].includes(statusRaw)) {
    filter.status = statusRaw;
  }

  applyVesselScope(filter, query, actor);

  const code = String(query.notificationId || '').trim();
  const search = String(query.search || query.q || '').trim();
  if (code) {
    filter.notificationCode = code;
  } else if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(safe, 'i');
    filter.$or = [
      { title: regex },
      { body: regex },
      { notificationCode: regex },
      { createdByName: regex },
    ];
  }

  const rows = await Notification.find(filter)
    .populate('vessel', 'name vesselCode imo')
    .sort({ createdAt: -1 })
    .limit(500);
  return {
    ok: true,
    data: rows.map((row) => serializeEmergency(row, { includeHistory })),
  };
}

async function createEmergency(clientId, body = {}, actor = {}) {
  assertWrite(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const clean = stripClientOwnedFields(body);
  const vesselRaw = requiredText(clean.vesselId || clean.vessel);
  const title = requiredText(clean.title).slice(0, 200);
  const severity = normalizeEmergencySeverity(clean.severity);
  const bodyText = requiredText(clean.body || clean.message).slice(0, 4000);

  if (!vesselRaw) throw httpError('vesselId is required', 400);
  const vesselId = oid(vesselRaw);
  if (!vesselId) throw httpError('vesselId is invalid', 400);
  if (!title) throw httpError('title is required', 400);
  if (!severity) throw httpError('severity is required', 400);
  if (!isValidEmergencySeverity(severity)) {
    throw httpError(`severity must be one of: ${EMERGENCY_SEVERITY_LEVELS.join(', ')}`, 400);
  }

  const vessel = await Vessel.findOne({ _id: vesselId, client: clientOid }).select('_id').lean();
  if (!vessel) throw httpError('vesselId is invalid', 400);

  const createdBy = oid(actor.staffId);
  const fingerprint = {
    client: clientOid,
    channel: 'emergency',
    severity,
    vessel: vesselId,
    title,
    body: bodyText,
    createdBy,
    status: { $in: ACTIVE_STATUSES },
  };

  if (createdBy) {
    const recent = await Notification.findOne(fingerprint).sort({ createdAt: -1 });
    if (recent && Date.now() - new Date(recent.createdAt).getTime() < DUPLICATE_WINDOW_MS) {
      const recentPop = await Notification.findById(recent._id).populate('vessel', 'name vesselCode imo');
      emitEmergencyEvent('created', clientOid, recentPop || recent);
      return { ok: true, data: serializeEmergency(recentPop || recent), duplicate: true };
    }
  }

  const now = new Date();
  const notificationCode = await nextNotificationCode(clientOid);

  const doc = await Notification.create({
    client: clientOid,
    channel: 'emergency',
    type: 'emergency_response',
    title: title.slice(0, 200),
    message: (bodyText || title).slice(0, 4000),
    body: bodyText.slice(0, 4000),
    severity,
    priority: EMERGENCY_PRIORITY_BY_SEVERITY[severity] || 'medium',
    vessel: vesselId,
    targetKind: 'vessel',
    notificationCode,
    status: 'approved',
    sent: true,
    sentAt: now,
    verified: false,
    createdBy: createdBy || undefined,
    createdByName: actor.staffName || '',
    sourcePortal: ROLES.DPA,
    sourceAction: 'emergency_broadcast',
    sourceRole: actor.role || ROLES.DPA,
    phase: 1,
    metadata: {
      flow: 'F11',
      broadcast: 'immediate',
      approval: 'none',
    },
  });

  const populated = await Notification.findById(doc._id).populate('vessel', 'name vesselCode imo');
  emitEmergencyEvent('created', clientOid, populated || doc);
  return { ok: true, data: serializeEmergency(populated || doc) };
}

async function notifyCrewingOffice(doc, clientId) {
  const notificationId = doc.notificationCode || String(doc._id);
  const message = doc.body || doc.message || doc.title;
  for (const role of CREWING_OFFICE_NOTIFY_ROLES) {
    try {
      await createPortalNotification({
        clientId,
        channel: 'inbox',
        type: 'system_alert',
        title: `Emergency completed: ${doc.title}`,
        message: `${notificationId} — ${message}`,
        priority: 'urgent',
        targetKind: 'role',
        targetRole: role,
        vesselId: doc.vessel,
        relatedId: doc._id,
        relatedType: 'notification',
        actionUrl: '/notifications?severity=critical',
        sourcePortal: ROLES.MASTER,
        sourceAction: 'emergency_completed',
        sourceRole: ROLES.MASTER,
        metadata: {
          flow: 'F11',
          notificationId,
          emergencyId: String(doc._id),
        },
      });
    } catch (err) {
      console.warn('[emergency] office notify failed:', role, err?.message || err);
    }
  }
}

async function completeEmergency(clientId, notificationId, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!actor.isMaster) {
    throw httpError('Role not permitted for this action', 403);
  }

  const row = await loadEmergency(clientId, notificationId);
  if (!row) throw httpError('Emergency notification not found', 404);

  const vesselId = row.vessel ? String(row.vessel._id || row.vessel) : '';
  if (!vesselBelongsToActor(actor, vesselId)) {
    throw httpError('This emergency belongs to another vessel.', 403);
  }

  if (row.status !== 'approved') {
    throw httpError(`Cannot complete from status '${row.status}'`, 409);
  }

  const now = new Date();
  row.completedAt = now;
  row.completedBy = oid(actor.userId) || undefined;
  row.completedByName = actor.staffName || '';
  row.officeNotifiedAt = now;
  row.acknowledgedAt = now;
  row.verified = true;
  row.verifiedAt = now;
  row.verifiedBy = row.createdBy || undefined;
  row.verifiedByName = row.createdByName || '';
  row.status = 'acknowledged';
  await row.save();

  await notifyCrewingOffice(row, clientOid);

  const data = serializeEmergency(row, { includeHistory: true });
  data.completed = true;
  emitEmergencyEvent('completed', clientOid, row, true);
  return { ok: true, data };
}

module.exports = {
  EMERGENCY_READ_ROLES,
  EMERGENCY_WRITE_ROLES,
  EMERGENCY_SEVERITY_LEVELS,
  DONE_ROLES,
  stripClientOwnedFields,
  listEmergencies,
  createEmergency,
  completeEmergency,
};
