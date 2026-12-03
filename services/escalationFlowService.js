/**
 * F15 — Notifications & Escalation.
 * One Notification row. Recipient comes from ESCALATES_TO. Sender, id,
 * delivery, and read state are server-owned.
 */
const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const { getEscalationTarget } = require('../config/roles');
const { serializeNotification, canAccessNotifications } = require('./portalNotificationService');

const SEVERITIES = ['low', 'medium', 'high', 'urgent'];
const ENTITY_TYPES = [
  'crew', 'client', 'assignment', 'request', 'vessel', 'task',
  'crew_change', 'approval', 'escalation', 'notification',
];
const PROTECTED = [
  'notificationId', 'notificationCode', '_id', 'id',
  'senderId', 'createdBy', 'createdByName', 'recipientId', 'receiverId',
  'targetUserId', 'targetRole', 'escalatesToRole', 'status', 'deliveryStatus',
  'read', 'isRead', 'readAt', 'deliveredAt', 'createdAt', 'updatedAt',
  'acknowledgedAt', 'sent', 'sentAt',
];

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

function assertActor(actor = {}) {
  if (actor.userType === 'admin') return;
  if (!actor.role || !canAccessNotifications(actor.role)) {
    throw httpError('Not authorized to access Notifications', 403);
  }
}

function stripProtected(body = {}) {
  const clean = { ...body };
  PROTECTED.forEach((key) => { delete clean[key]; });
  return clean;
}

async function nextNotificationCode(clientId) {
  const year = new Date().getFullYear();
  const prefix = `NTF-${year}-`;
  const latest = await Notification.findOne({
    client: clientId,
    notificationCode: new RegExp(`^${prefix}`),
  }).sort({ notificationCode: -1 }).select('notificationCode').lean();
  let seq = 1;
  if (latest?.notificationCode) {
    const n = parseInt(String(latest.notificationCode).split('-').pop(), 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function emitNotification(event, clientId, record, extra = {}) {
  const { emitNotificationEvent } = require('./socketService');
  emitNotificationEvent(event, {
    clientId: String(clientId),
    targetRole: record.escalatesToRole || record.targetRole || null,
    senderId: record.createdBy ? String(record.createdBy) : null,
    vesselId: record.vessel ? String(record.vessel) : null,
    record,
    ...extra,
  });
}

async function createEscalation(clientId, rawBody = {}, actor = {}) {
  assertActor(actor);
  const body = stripProtected(rawBody);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!actor.role) throw httpError('Not authorized to escalate', 403);

  const title = String(body.title || '').trim();
  if (!title) throw httpError('title is required', 400);

  const severity = String(body.severity || body.priority || 'medium').trim().toLowerCase();
  if (!SEVERITIES.includes(severity)) throw httpError('Invalid severity', 400);

  const entityType = String(body.entityType || body.relatedType || '').trim().toLowerCase();
  if (entityType && !ENTITY_TYPES.includes(entityType)) {
    throw httpError('Invalid entity type', 400);
  }
  const entityIdRaw = body.entityId || body.relatedId || '';
  if (entityIdRaw && !mongoose.Types.ObjectId.isValid(String(entityIdRaw))) {
    throw httpError('Invalid entity id', 400);
  }

  const nextRole = getEscalationTarget(actor.role);
  if (!nextRole) throw httpError('No escalation path configured for this role', 400);

  const requested = body.toRole || body.receiverRole || body.role || body.escalatesTo;
  if (requested) {
    const key = String(requested).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (key !== nextRole) {
      throw httpError('Receiver must be determined from ESCALATES_TO configuration', 400);
    }
  }

  const idempotencyKey = String(
    body.idempotencyKey || rawBody.idempotencyKey || ''
  ).trim();
  if (idempotencyKey) {
    const existing = await Notification.findOne({ client: clientOid, idempotencyKey, channel: 'escalation' });
    if (existing) {
      return { ok: true, duplicate: true, data: serializeNotification(existing) };
    }
  }

  const text = String(body.body || body.message || '').trim();
  const notificationCode = await nextNotificationCode(clientOid);
  const staffId = oid(actor.staffId || actor.userId);

  const doc = await Notification.create({
    client: clientOid,
    channel: 'escalation',
    type: 'issue_escalated',
    title,
    message: text || title,
    body: text,
    severity,
    priority: severity,
    notificationCode,
    phase: 1,
    targetKind: 'role',
    targetRole: nextRole,
    escalatesToRole: nextRole,
    escalatedFromRole: actor.role,
    sourceRole: actor.role,
    sourcePortal: actor.role,
    sourceAction: 'escalate',
    createdBy: staffId || undefined,
    createdByName: actor.staffName || '',
    relatedType: entityType || undefined,
    relatedId: entityIdRaw ? oid(entityIdRaw) : undefined,
    vessel: oid(body.vesselId || actor.vesselId) || undefined,
    deliveryStatus: 'routed',
    isRead: false,
    idempotencyKey: idempotencyKey || undefined,
    metadata: {
      entityType: entityType || null,
      entityId: entityIdRaw ? String(entityIdRaw) : null,
      escalatedByName: actor.staffName || '',
      escalatedFromRole: actor.role,
    },
  });

  doc.deliveryStatus = 'delivered';
  doc.deliveredAt = new Date();
  await doc.save();

  const record = serializeNotification(doc);
  emitNotification('notification:created', clientOid, record);
  emitNotification('notification:delivered', clientOid, record);
  return { ok: true, data: record };
}

async function loadOwned(clientId, idOrCode, actor, { requireRecipient = false } = {}) {
  const clientOid = oid(clientId);
  const key = String(idOrCode || '').trim();
  if (!key) throw httpError('Invalid notification id', 400);
  const base = { client: clientOid, channel: { $ne: 'emergency' } };
  let row = null;
  if (mongoose.Types.ObjectId.isValid(key)) {
    row = await Notification.findOne({ ...base, _id: key });
  }
  if (!row) row = await Notification.findOne({ ...base, notificationCode: key });
  if (!row) throw httpError('Notification not found', 404);

  const selfIds = [actor.staffId, actor.userId].filter(Boolean).map(String);
  const createdBy = row.createdBy ? String(row.createdBy) : '';
  const isSender = createdBy && selfIds.includes(createdBy);
  const isRecipient = row.targetRole && row.targetRole === actor.role
    && row.targetKind === 'role'
    && !row.recipientId;
  const direct = [row.recipientId, row.targetUserId].filter(Boolean).map(String);
  const isDirect = direct.some((id) => selfIds.includes(id));

  if (requireRecipient) {
    if (!(isRecipient || isDirect) || (isSender && !isRecipient && !isDirect)) {
      throw httpError('Not authorized to update this notification', 403);
    }
  } else if (!isSender && !isRecipient && !isDirect && actor.userType !== 'admin') {
    throw httpError('Not authorized to access this notification', 403);
  }
  return row;
}

async function markEscalationRead(clientId, idOrCode, actor = {}) {
  assertActor(actor);
  const row = await loadOwned(clientId, idOrCode, actor, { requireRecipient: true });
  if (!row.isRead) {
    row.isRead = true;
    row.readAt = new Date();
    await row.save();
  }
  const record = serializeNotification(row);
  emitNotification('notification:read', clientId, record);
  return { ok: true, data: record };
}

async function acknowledgeEscalation(clientId, idOrCode, actor = {}) {
  assertActor(actor);
  const row = await loadOwned(clientId, idOrCode, actor, { requireRecipient: true });
  row.isRead = true;
  row.readAt = row.readAt || new Date();
  row.acknowledgedAt = row.acknowledgedAt || new Date();
  await row.save();
  const record = serializeNotification(row);
  emitNotification('notification:acknowledged', clientId, record);
  return { ok: true, data: record };
}

module.exports = {
  SEVERITIES,
  ENTITY_TYPES,
  createEscalation,
  markEscalationRead,
  acknowledgeEscalation,
  stripProtected,
};
