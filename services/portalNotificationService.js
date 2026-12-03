/**
 * STEP 13 — Notifications & Escalation (Phase 1)
 *
 * Shared Notification collection is the official portal-interconnection mechanism:
 *
 *   Portal A action → backend creates Notification → targeted to user / role / vessel
 *                   → Portal B bell / All Notifications / Tasks / Escalation Hub
 *
 * APIs:
 *   GET  /api/notifications?page=&limit=     All Notifications + Escalation Hub
 *   POST /api/notifications                  Tasks & Assignments
 *   PUT  /api/notifications                  Tasks & Assignments (same contract)
 *   POST /api/notifications/escalate         Escalate via ESCALATES_TO (not hardcoded)
 *
 * Response shape: { ok: true, data, pagination? }
 *
 * Receiver for tasks/escalation is ALWAYS resolved from config/roles.js
 * ESCALATES_TO — never from a hardcoded role/user in the route.
 */

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const { emitSocketEvent, emitNotificationEvent } = require('./socketService');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { ROLES, ESCALATES_TO, resolvePortalRole, getEscalationTarget } = require('../config/roles');

/** Spec: all roles have read/write access to Notifications / Escalation Hub */
const NOTIFICATION_ACCESS_ROLES = Object.values(ROLES);

/** Portals named in STEP 13 (same shared collection) */
const NOTIFICATION_PRIMARY_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.HR_DIRECTOR,
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
];

const NOTIFICATION_WRITE_ROLES = NOTIFICATION_ACCESS_ROLES;

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessNotifications(role) {
  return roleAllowed(role, NOTIFICATION_ACCESS_ROLES);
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

function assertAccess(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (!role) return;
    if (canAccessNotifications(role)) return;
    throw httpError('Not authorized to access Notifications', 403);
  }
  throw httpError('Not authorized to access Notifications', 403);
}

function normalizeRoleKey(raw) {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (Object.values(ROLES).includes(key)) return key;
  if (Object.values(ROLES).includes(raw)) return raw;
  return key || null;
}

function normalizeChannel(query = {}) {
  const raw = String(query.section || query.channel || query.view || query.tab || '').trim().toLowerCase();
  if (!raw) return null;
  const compact = raw.replace(/[^a-z0-9]+/g, '');
  if (/task|assign/.test(compact)) return 'task';
  if (/escalat|hub/.test(compact)) return 'escalation';
  if (compact === 'inbox' || compact === 'all' || compact === 'allnotifications') return null;
  if (raw === 'task' || raw === 'escalation' || raw === 'inbox') return raw;
  return null;
}

function actorIds(actor = {}) {
  return [actor.staffId, actor.userId].map(oid).filter(Boolean);
}

/**
 * Visibility: only the targeted user / role / vessel sees the record.
 * Unrelated users do not receive it. Same collection for every permitted portal.
 */
function buildVisibilityFilter(clientId, actor = {}) {
  const clientOid = oid(clientId);
  const ids = actorIds(actor);
  const or = [];

  if (ids.length) {
    or.push({ recipientId: { $in: ids } });
    or.push({ targetKind: 'user', targetUserId: { $in: ids } });
    or.push({ createdBy: { $in: ids } });
  }

  if (actor.role) {
    or.push({
      targetKind: 'role',
      targetRole: actor.role,
      $or: [{ recipientId: { $exists: false } }, { recipientId: null }],
    });
  }

  if (actor.vesselId) {
    const vesselMatch = {
      targetKind: 'vessel',
      vessel: oid(actor.vesselId),
      $or: [{ recipientId: { $exists: false } }, { recipientId: null }],
    };
    if (actor.role) {
      vesselMatch.$and = [
        {
          $or: [
            { targetRole: actor.role },
            { targetRole: { $exists: false } },
            { targetRole: null },
            { targetRole: '' },
          ],
        },
      ];
    }
    or.push(vesselMatch);
  }

  if (!or.length) {
    return { _id: null };
  }

  const targeted = { $or: or };
  if (!clientOid) return targeted;

  return {
    $or: [
      { client: clientOid, ...targeted },
      {
        $and: [
          { $or: [{ client: { $exists: false } }, { client: null }] },
          ids.length ? { recipientId: { $in: ids } } : { _id: null },
        ],
      },
    ],
  };
}

function serializeNotification(doc) {
  if (!doc) return null;
  const n = doc.toObject ? doc.toObject() : doc;
  return {
    _id: n._id,
    id: String(n._id),
    type: n.type,
    title: n.title || '',
    message: n.message || '',
    channel: n.channel || 'inbox',
    priority: n.priority || 'medium',
    targetKind: n.targetKind || null,
    targetRole: n.targetRole || null,
    targetUserId: n.targetUserId || null,
    vessel: n.vessel || null,
    sourcePortal: n.sourcePortal || null,
    sourceAction: n.sourceAction || null,
    sourceRole: n.sourceRole || null,
    escalatedFromRole: n.escalatedFromRole || null,
    escalatesToRole: n.escalatesToRole || null,
    relatedId: n.relatedId || null,
    relatedType: n.relatedType || null,
    recipientType: n.recipientType || null,
    recipientId: n.recipientId || null,
    isRead: Boolean(n.isRead),
    readAt: n.readAt || null,
    notificationId: n.notificationCode || String(n._id),
    notificationCode: n.notificationCode || null,
    body: n.body || n.message || '',
    severity: n.severity || n.priority || null,
    deliveryStatus: n.deliveryStatus || null,
    deliveredAt: n.deliveredAt || null,
    acknowledgedAt: n.acknowledgedAt || null,
    entityType: n.metadata?.entityType || n.relatedType || null,
    entityId: n.metadata?.entityId || (n.relatedId ? String(n.relatedId) : null),
    createdByName: n.createdByName || n.metadata?.escalatedByName || n.metadata?.assignedByName || '',
    status: n.acknowledgedAt ? 'acknowledged' : (n.isRead ? 'read' : 'unread'),
    actionUrl: n.actionUrl || null,
    metadata: n.metadata || {},
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
}

async function findReceivers({ clientId, targetKind, targetRole, targetUserId, vesselId }) {
  const role = normalizeRoleKey(targetRole);

  if (targetKind === 'user' && targetUserId) {
    const id = oid(targetUserId);
    if (!id) return [];
    return [{
      recipientType: 'staff',
      recipientId: id,
      recipientModel: 'Staff',
      targetUserId: id,
    }];
  }

  const isMaster = role === ROLES.MASTER || targetKind === 'vessel';
  if (isMaster && (role === ROLES.MASTER || !role)) {
    const q = { isActive: true };
    if (vesselId) q.vessel = oid(vesselId);
    if (role === ROLES.MASTER) q.role = 'Vessel Master';
    const users = await VesselUser.find(q).select('_id vessel role').lean();
    return users.map((u) => ({
      recipientType: 'vessel',
      recipientId: u._id,
      recipientModel: 'VesselUser',
      targetUserId: u._id,
      vesselId: u.vessel,
    }));
  }

  if (!role || !clientId) return [];

  const staffRows = await Staff.find({
    client: oid(clientId),
    isActive: true,
  }).select('_id designation fullName responsibilityVessel').lean();

  const roleMatches = staffRows.filter((s) => resolvePortalRole(s, 'client') === role);
  const vesselKey = vesselId ? String(vesselId) : '';
  const vesselMatches = vesselKey
    ? roleMatches.filter((s) => (s.responsibilityVessel || []).some((id) => String(id) === vesselKey))
    : [];
  const withVessels = roleMatches.filter((s) => (s.responsibilityVessel || []).length);
  const chosen = vesselMatches.length
    ? vesselMatches
    : (withVessels.length ? withVessels : roleMatches);

  return chosen.map((s) => ({
    recipientType: 'staff',
    recipientId: s._id,
    recipientModel: 'Staff',
    targetUserId: s._id,
  }));
}

/**
 * Create a Notification targeted at user / role / vessel.
 * Used by workflows (Crew Change submit, etc.) — users do not create these from the page.
 */
async function createPortalNotification(input = {}) {
  const clientId = oid(input.clientId || input.client);
  if (!clientId) throw httpError('Client context required', 400);

  const title = String(input.title || '').trim();
  const message = String(input.message || '').trim();
  if (!title || !message) throw httpError('title and message are required', 400);

  const type = input.type || 'system_alert';
  const channel = input.channel || 'inbox';
  const targetKind = input.targetKind || (input.targetUserId ? 'user' : input.vesselId ? 'vessel' : 'role');
  const targetRole = normalizeRoleKey(input.targetRole) || null;
  const vesselId = oid(input.vesselId || input.vessel);

  const receivers = await findReceivers({
    clientId,
    targetKind,
    targetRole,
    targetUserId: input.targetUserId,
    vesselId,
  });

  const base = {
    client: clientId,
    channel,
    type,
    title,
    message,
    priority: input.priority || 'medium',
    actionUrl: input.actionUrl || null,
    relatedId: oid(input.relatedId) || undefined,
    relatedType: input.relatedType || undefined,
    sourcePortal: input.sourcePortal || input.sourceRole || null,
    sourceAction: input.sourceAction || null,
    sourceRole: input.sourceRole || null,
    escalatedFromRole: input.escalatedFromRole || null,
    escalatesToRole: input.escalatesToRole || targetRole || null,
    vessel: vesselId || undefined,
    metadata: {
      ...(input.metadata || {}),
      sourcePortal: input.sourcePortal || input.sourceRole || null,
      sourceAction: input.sourceAction || null,
      sourceRole: input.sourceRole || null,
      targetKind,
      targetRole,
    },
  };

  const created = [];

  if (receivers.length) {
    for (const r of receivers) {
      const doc = await Notification.create({
        ...base,
        recipientType: r.recipientType,
        recipientId: r.recipientId,
        recipientModel: r.recipientModel,
        targetKind: 'user',
        targetUserId: r.targetUserId,
        targetRole,
        vessel: r.vesselId || vesselId || undefined,
      });
      created.push(doc);
    }
  } else {
    const broadcastKind = targetKind === 'vessel' || vesselId ? 'vessel' : 'role';
    const doc = await Notification.create({
      ...base,
      targetKind: broadcastKind,
      targetRole,
      vessel: vesselId || undefined,
    });
    created.push(doc);
  }

  const items = created.map(serializeNotification);
  items.forEach((item) => {
    emitSocketEvent('notification:updated', {
      action: 'created',
      clientId: String(clientId),
      notificationId: item.notificationId || item.id,
      record: item,
    });
    emitNotificationEvent('notification:created', {
      clientId: String(clientId),
      targetRole: item.targetRole || targetRole || null,
      senderId: item.createdBy ? String(item.createdBy) : null,
      vesselId: item.vessel ? String(item.vessel) : (vesselId ? String(vesselId) : null),
      record: item,
    });
  });
  return {
    ok: true,
    data: items.length === 1 ? items[0] : items,
    items,
    receiverRole: targetRole,
    targetKind: receivers.length ? 'user' : (targetKind === 'vessel' || vesselId ? 'vessel' : 'role'),
    count: items.length,
  };
}

async function listNotifications(clientId, query = {}, actor = {}) {
  assertAccess(actor.role, actor.userType);

  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const visibility = buildVisibilityFilter(clientOid, actor);
  const extras = {};
  const channel = normalizeChannel(query);
  // F11 emergency rows are listed only via ?severity=critical.
  if (channel) extras.channel = channel;
  else extras.channel = { $ne: 'emergency' };
  if (query.unreadOnly === 'true' || query.unreadOnly === true) extras.isRead = false;
  if (query.type) extras.type = query.type;

  const status = String(query.status || '').trim().toLowerCase();
  if (status === 'pending' || status === 'unread') extras.isRead = false;
  if (status === 'completed' || status === 'read' || query.includeHistory === 'true') {
    if (status === 'completed' || status === 'read') extras.isRead = true;
  }
  if (query.severity) extras.severity = String(query.severity).trim().toLowerCase();
  if (query.notificationId) {
    extras.notificationCode = String(query.notificationId).trim();
  }
  const search = String(query.q || query.search || '').trim();
  if (search) {
    const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    extras.$or = [
      { title: regex },
      { message: regex },
      { body: regex },
      { notificationCode: regex },
      { severity: regex },
      { 'metadata.entityType': regex },
    ];
  }
  const direction = String(query.direction || query.view || '').trim().toLowerCase();
  if (direction === 'upward' || direction === 'outgoing') {
    extras.channel = 'escalation';
    if (actor.role) extras.sourceRole = actor.role;
  }
  if (direction === 'downward' || direction === 'incoming') {
    extras.channel = 'escalation';
    if (actor.role) extras.targetRole = actor.role;
  }
  if (actor.isVesselBound) {
    const allowed = (actor.boundVesselIds || []).map((id) => oid(id)).filter(Boolean);
    const requested = String(query.vesselId || '').trim();
    if (requested && !allowed.some((id) => String(id) === requested)) {
      extras.vessel = { $in: [] };
    } else if (requested) {
      extras.vessel = oid(requested);
    } else if (allowed.length) {
      extras.vessel = { $in: allowed };
    } else {
      extras.vessel = { $in: [] };
    }
  }

  const finalFilter = Object.keys(extras).length
    ? { $and: [visibility, extras] }
    : visibility;

  const [rows, total, unreadCount] = await Promise.all([
    Notification.find(finalFilter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Notification.countDocuments(finalFilter),
    Notification.countDocuments({
      $and: [visibility, { isRead: false }, { channel: { $ne: 'emergency' } }],
    }),
  ]);

  return {
    ok: true,
    data: rows.map(serializeNotification),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    unreadCount,
  };
}

async function countUnread(clientId, actor = {}) {
  assertAccess(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const visibility = buildVisibilityFilter(clientOid, actor);
  const unreadCount = await Notification.countDocuments({
    $and: [visibility, { isRead: false }, { channel: { $ne: 'emergency' } }],
  });
  return { ok: true, data: { unreadCount }, unreadCount };
}

function requestedReceiverRole(body = {}) {
  const raw = body.toRole || body.receiverRole || body.targetRole || body.escalatesTo || body.role;
  return raw ? normalizeRoleKey(raw) : null;
}

/**
 * Tasks & Assignments — POST/PUT /api/notifications
 * Receiver is ESCALATES_TO[currentRole], never a hardcoded route target.
 */
async function assignTask(clientId, body = {}, actor = {}) {
  assertAccess(actor.role, actor.userType);
  if (!actor.role) throw httpError('Not authorized to assign tasks', 403);

  const nextRole = getEscalationTarget(actor.role);
  if (!nextRole) {
    throw httpError('No escalation path configured for this role', 400);
  }

  const requested = requestedReceiverRole(body);
  if (requested && requested !== nextRole) {
    throw httpError('Receiver must be determined from ESCALATES_TO configuration', 400);
  }

  const title = String(body.title || body.taskTitle || 'Task assigned').trim();
  const message = String(
    body.message || body.task || body.description || `A task was assigned and delivered to ${nextRole}.`
  ).trim();

  const result = await createPortalNotification({
    clientId,
    channel: 'task',
    type: 'task_assigned',
    title,
    message,
    priority: body.priority || 'high',
    targetKind: 'role',
    targetRole: nextRole,
    vesselId: body.vesselId || body.vessel || actor.vesselId,
    relatedId: body.relatedId,
    relatedType: body.relatedType || 'task',
    actionUrl: body.actionUrl || '/notifications/tasks',
    sourcePortal: actor.role,
    sourceAction: 'assign_task',
    sourceRole: actor.role,
    escalatesToRole: nextRole,
    metadata: {
      assignedBy: actor.staffId || actor.userId || null,
      assignedByName: actor.staffName || '',
      assignedByRole: actor.role,
    },
  });

  return {
    ok: true,
    data: {
      items: result.items,
      notification: result.items[0] || null,
      receiverRole: nextRole,
      escalatesToRole: nextRole,
      sourceRole: actor.role,
      sourceAction: 'assign_task',
      targetKind: result.targetKind,
    },
  };
}

/**
 * Escalation Hub — POST /api/notifications/escalate
 * Next role comes from ESCALATES_TO[currentRole] in src/config/roles.js.
 */
async function escalateNotification(clientId, body = {}, actor = {}) {
  assertAccess(actor.role, actor.userType);
  if (!actor.role) throw httpError('Not authorized to escalate', 403);

  const nextRole = getEscalationTarget(actor.role);
  if (!nextRole) {
    throw httpError('No escalation path configured for this role', 400);
  }

  const requested = requestedReceiverRole(body);
  if (requested && requested !== nextRole) {
    throw httpError('Invalid escalation target. Receiver is determined from ESCALATES_TO', 400);
  }

  const title = String(body.title || 'Issue escalated').trim();
  const message = String(
    body.message || body.issue || body.reason || `Issue escalated from ${actor.role} to ${nextRole}.`
  ).trim();

  const result = await createPortalNotification({
    clientId,
    channel: 'escalation',
    type: 'issue_escalated',
    title,
    message,
    priority: body.priority || 'urgent',
    targetKind: 'role',
    targetRole: nextRole,
    vesselId: body.vesselId || body.vessel || actor.vesselId,
    relatedId: body.notificationId || body.relatedId,
    relatedType: body.relatedType || 'escalation',
    actionUrl: body.actionUrl || '/notifications/escalation',
    sourcePortal: actor.role,
    sourceAction: 'escalate',
    sourceRole: actor.role,
    escalatedFromRole: actor.role,
    escalatesToRole: nextRole,
    metadata: {
      escalatedBy: actor.staffId || actor.userId || null,
      escalatedByName: actor.staffName || '',
      escalatedFromRole: actor.role,
    },
  });

  return {
    ok: true,
    data: {
      items: result.items,
      notification: result.items[0] || null,
      receiverRole: nextRole,
      escalatesToRole: nextRole,
      sourceRole: actor.role,
      sourceAction: 'escalate',
      targetKind: result.targetKind,
    },
  };
}

module.exports = {
  NOTIFICATION_ACCESS_ROLES,
  NOTIFICATION_PRIMARY_ROLES,
  NOTIFICATION_WRITE_ROLES,
  roleAllowed,
  canAccessNotifications,
  getEscalationTarget,
  ESCALATES_TO,
  normalizeChannel,
  buildVisibilityFilter,
  serializeNotification,
  createPortalNotification,
  listNotifications,
  countUnread,
  assignTask,
  escalateNotification,
};
