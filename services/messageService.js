/**
 * F05 — Communications & Inbox (Phase 1)
 *
 * Shared Message collection across all portal sections.
 *   GET  /api/messages
 *   POST /api/messages
 *   PATCH /api/messages/:id/read
 */

const mongoose = require('mongoose');
const Message = require('../models/Message');
const { uploadToS3 } = require('./s3Service');
const {
  MESSAGE_CATEGORIES,
  MESSAGE_STATUSES,
  MESSAGE_PRIORITIES,
} = require('../models/Message');
const { ROLES } = require('../config/roles');
const { emitSocketEvent } = require('./socketService');

const COLLECTIONS = ['Message'];

const MESSAGE_ACCESS_ROLES = Object.values(ROLES);
const MESSAGE_WRITE_ROLES = Object.values(ROLES);

const MESSAGE_PRIMARY_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_COORDINATOR,
];

const SORTABLE_FIELDS = new Set([
  'createdAt',
  'updatedAt',
  'sentAt',
  'subject',
  'priority',
  'status',
  'category',
]);

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessMessages(role) {
  return roleAllowed(role, MESSAGE_ACCESS_ROLES);
}

function canWriteMessages(role) {
  return roleAllowed(role, MESSAGE_WRITE_ROLES);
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

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function sectionKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function sectionFilter(raw) {
  const key = sectionKey(raw);
  if (!key) return null;
  const aliases = {
    message: { category: 'message' },
    messages: { category: 'message' },
    compose: { category: 'message' },
    inbox: { category: 'message' },
    sent: { status: { $in: ['sent', 'published'] } },
    outbox: { status: { $in: ['sent', 'published'] } },
    request: { category: 'request' },
    requests: { category: 'request' },
    masterrequest: { category: 'request' },
    masterrequests: { category: 'request' },
    respond: { category: 'request' },
    notice: { category: { $in: ['notice', 'circular'] } },
    notices: { category: { $in: ['notice', 'circular'] } },
    circular: { category: { $in: ['notice', 'circular'] } },
    circulars: { category: { $in: ['notice', 'circular'] } },
    noticescirculars: { category: { $in: ['notice', 'circular'] } },
    noticesandcirculars: { category: { $in: ['notice', 'circular'] } },
    directive: { category: 'directive' },
    directives: { category: 'directive' },
    template: { category: 'template' },
    templates: { category: 'template' },
    announcement: { category: 'announcement' },
    announcements: { category: 'announcement' },
  };
  return aliases[key] || null;
}

function normalizeCategory(raw) {
  if (raw == null || raw === '') return null;
  const mapped = sectionFilter(raw);
  if (mapped && typeof mapped.category === 'string') return mapped.category;
  if (mapped && mapped.category && Array.isArray(mapped.category.$in)) {
    return mapped.category.$in[0];
  }
  const key = sectionKey(raw);
  return MESSAGE_CATEGORIES.includes(key) ? key : null;
}

function parseSort(raw) {
  const fallback = { createdAt: -1 };
  if (raw == null || raw === '') return fallback;
  const token = String(raw).trim();
  if (!token) return fallback;
  const desc = token.startsWith('-');
  const field = desc
    ? token.slice(1)
    : token.startsWith('+')
      ? token.slice(1)
      : token;
  if (!SORTABLE_FIELDS.has(field)) return fallback;
  return { [field]: desc ? -1 : 1 };
}

function normalizeIdList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .map((item) => oid(item))
    .filter(Boolean);
}

function normalizeRoleList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((item) => String(item || '').trim()).filter(Boolean);
}

function normalizeAttachments(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const name = pickText(item.name, item.fileName);
      if (!name) return null;
      return {
        name,
        url: pickText(item.url),
        mimeType: pickText(item.mimeType, item.type),
        size: Number(item.size) || 0,
      };
    })
    .filter(Boolean);
}

function actorStaffId(actor = {}) {
  return oid(actor.staffId || actor.userId);
}

function hasReadReceipt(row, staffId) {
  if (!staffId || !row?.readBy?.length) return false;
  return row.readBy.some((r) => r.staffId && String(r.staffId) === String(staffId));
}

function normalizeRoleKey(role) {
  return String(role || '').trim().toLowerCase();
}

function roleMatchesTarget(actorRole, targetRoles = []) {
  const role = normalizeRoleKey(actorRole);
  if (!role) return false;
  return (targetRoles || []).some((r) => normalizeRoleKey(r) === role);
}

function isRecipient(row, actor = {}) {
  const staffId = actorStaffId(actor);
  const role = actor.role || '';
  if (staffId && row.toUserIds?.some((id) => String(id) === String(staffId))) {
    return true;
  }
  if (roleMatchesTarget(role, row.toRoles)) return true;
  if (staffId && row.createdBy && String(row.createdBy) === String(staffId)) return false;
  if (!row.toUserIds?.length && !row.toRoles?.length) return true;
  return false;
}

function isParticipant(row, actor = {}) {
  const staffId = actorStaffId(actor);
  if (!staffId) return false;
  if (row.createdBy && String(row.createdBy) === String(staffId)) return true;
  if (row.toUserIds?.some((id) => String(id) === String(staffId))) return true;
  if (hasReadReceipt(row, staffId)) return true;
  return false;
}

function resolveActorVesselId(actor = {}) {
  if (actor.vesselId) return oid(actor.vesselId);
  const vessel = actor.vessel;
  if (vessel && typeof vessel === 'object') return oid(vessel._id || vessel.id);
  return oid(vessel);
}

function applyVesselScope(filter, actor = {}) {
  if (actor.userType !== 'vessel') return filter;
  const vesselId = resolveActorVesselId(actor);
  if (!vesselId) return filter;
  filter.$and = filter.$and || [];
  filter.$and.push({
    $or: [
      { vesselId },
      { vesselId: null },
      { vesselId: { $exists: false } },
    ],
  });
  return filter;
}

function applyPendingFilter(filter, actor = {}) {
  const staffId = actorStaffId(actor);
  const role = actor.role || '';
  const or = [];
  if (staffId) or.push({ toUserIds: staffId });
  if (role) or.push({ toRoles: role });
  if (!or.length) {
    filter._id = null;
    return filter;
  }
  filter.$and = filter.$and || [];
  filter.$and.push({ $or: or });
  if (staffId) {
    filter.$and.push({ 'readBy.staffId': { $ne: staffId } });
  }
  return filter;
}

function applyMailboxFilter(filter, actor = {}, box = '') {
  const key = String(box || '').trim().toLowerCase();
  if (!key || key === 'all') return filter;

  const staffId = actorStaffId(actor);
  const role = actor.role || '';

  if (key === 'inbox') {
    const recipientOr = [];
    if (staffId) recipientOr.push({ toUserIds: staffId });
    if (role) recipientOr.push({ toRoles: role });
    if (!recipientOr.length) {
      filter._id = null;
      return filter;
    }
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: recipientOr });
    if (staffId) {
      filter.$and.push({ createdBy: { $ne: staffId } });
    }
    filter.$and.push({
      $or: [
        { threadId: null },
        { threadId: { $exists: false } },
      ],
    });
    filter.$and.push({ status: { $nin: ['archived'] } });
    return filter;
  }

  if (key === 'sent') {
    if (!staffId) {
      filter._id = null;
      return filter;
    }
    filter.createdBy = staffId;
    return filter;
  }

  if (key === 'chat') {
    const participantOr = [];
    if (staffId) {
      participantOr.push({ createdBy: staffId });
      participantOr.push({ toUserIds: staffId });
      participantOr.push({ 'readBy.staffId': staffId });
    }
    if (role) participantOr.push({ toRoles: role });
    if (!participantOr.length) {
      filter._id = null;
      return filter;
    }
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: participantOr });
    return filter;
  }

  return filter;
}

function applyCompletedFilter(filter, actor = {}, includeHistory = false) {
  const staffId = actorStaffId(actor);
  if (!staffId) {
    filter._id = null;
    return filter;
  }
  const participantOr = [
    { createdBy: staffId },
    { toUserIds: staffId },
    { 'readBy.staffId': staffId },
  ];
  if (includeHistory) {
    filter.$or = participantOr;
  } else {
    filter.$and = filter.$and || [];
    filter.$and.push({ $or: participantOr });
    filter.$and.push({ 'readBy.staffId': staffId });
  }
  return filter;
}

function serializeMessage(doc, actor = {}) {
  if (!doc) return null;
  const m = doc.toObject ? doc.toObject() : doc;
  const staffId = actorStaffId(actor);
  const read = staffId ? hasReadReceipt(m, staffId) : false;
  const recipient = staffId ? isRecipient(m, actor) : false;
  const baseStatus = String(m.status || 'sent').toLowerCase();
  let status = baseStatus || 'sent';
  if (read) {
    status = 'read';
  } else if (recipient) {
    status = 'unread';
  }

  return {
    _id: m._id,
    id: String(m._id),
    messageId: String(m._id),
    category: m.category || 'message',
    subject: m.subject || '',
    body: m.body || '',
    fromName: m.fromName || '',
    toName: m.toName || '',
    toUserIds: (m.toUserIds || []).map((id) => String(id)),
    toRoles: m.toRoles || [],
    threadId: m.threadId ? String(m.threadId) : null,
    attachments: m.attachments || [],
    vesselId: m.vesselId ? String(m.vesselId) : null,
    priority: m.priority || 'normal',
    status,
    sentAt: m.sentAt || m.createdAt || null,
    createdBy: m.createdBy ? String(m.createdBy) : null,
    createdByName: m.createdByName || '',
    verified: Boolean(m.verified),
    unread: recipient && !read,
    viewed: read,
    readBy: (m.readBy || []).map((r) => ({
      staffId: r.staffId ? String(r.staffId) : null,
      readAt: r.readAt,
    })),
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

async function emitMessageUpdate(messageOrId, action = 'updated') {
  try {
    let row = messageOrId;
    if (!row || !row.subject) {
      row = await Message.findById(messageOrId);
    }
    if (!row) return;
    emitSocketEvent('message:updated', {
      action,
      clientId: String(row.client),
      messageId: String(row._id),
      category: row.category,
      message: serializeMessage(row, {}),
    });
  } catch (err) {
    console.warn('[socket] message emit failed:', err?.message || err);
  }
}

function stripServerOwnedFields(body = {}) {
  const clean = { ...body };
  delete clean.verified;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.fromName;
  delete clean.status;
  delete clean.sentAt;
  delete clean.readBy;
  delete clean._id;
  delete clean.id;
  delete clean.messageId;
  return clean;
}

function buildToName(toUserIds, toRoles) {
  const parts = [];
  if (toRoles.length) parts.push(toRoles.join(', '));
  if (toUserIds.length) parts.push(`${toUserIds.length} recipient(s)`);
  return parts.join(' — ') || 'Recipients';
}

async function findDuplicateMessage(clientOid, body, actor) {
  const subject = pickText(body.subject);
  const messageBody = pickText(body.body);
  const toUserIds = normalizeIdList(body.toUserIds);
  const toRoles = normalizeRoleList(body.toRoles);
  const createdBy = actorStaffId(actor);
  if (!subject || !messageBody || !createdBy) return null;

  const filter = {
    client: clientOid,
    subject,
    body: messageBody,
    createdBy,
  };
  if (toUserIds.length) {
    filter.toUserIds = { $all: toUserIds, $size: toUserIds.length };
  }
  if (toRoles.length) {
    filter.toRoles = { $all: toRoles, $size: toRoles.length };
  }

  const recent = await Message.findOne(filter).sort({ createdAt: -1 });
  if (recent && Date.now() - new Date(recent.createdAt).getTime() < 2 * 60 * 1000) {
    return recent;
  }
  return null;
}

/**
 * GET list — shared across all Communication sections.
 */
async function listMessages(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;
  const boxKey = String(query.box || query.mailbox || '').trim().toLowerCase();
  const threadIdParam = oid(query.threadId);
  const sort = (boxKey === 'chat' || threadIdParam)
    ? { sentAt: 1, createdAt: 1 }
    : parseSort(query.sort);

  const filter = { client: clientOid };

  const extra = sectionFilter(
    query.category || query.section || query.view || query.folder || query.type
  );
  if (extra) Object.assign(filter, extra);

  const statusQuery = String(query.status || '').trim().toLowerCase();
  const includeHistory =
    query.includeHistory === 'true'
    || query.includeHistory === true
    || statusQuery === 'completed';

  if (statusQuery === 'pending') {
    applyPendingFilter(filter, actor);
  } else if (statusQuery === 'completed') {
    applyCompletedFilter(filter, actor, includeHistory);
  } else if (query.status && !filter.status) {
    const s = statusQuery;
    if (MESSAGE_STATUSES.includes(s)) filter.status = s;
  }

  applyVesselScope(filter, actor);
  if (threadIdParam) {
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { _id: threadIdParam },
        { threadId: threadIdParam },
      ],
    });
  } else {
    applyMailboxFilter(filter, actor, query.box || query.mailbox || query.folder);
  }

  const q = String(query.q || '').trim();
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { subject: rx },
        { body: rx },
        { fromName: rx },
        { toName: rx },
      ],
    });
  }

  const [rows, total] = await Promise.all([
    Message.find(filter).sort(sort).skip(skip).limit(limit),
    Message.countDocuments(filter),
  ]);

  return {
    ok: true,
    data: rows.map((row) => serializeMessage(row, actor)),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

async function getMessageById(clientId, messageId, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(messageId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid message id', 400);

  const filter = { _id: id, client: clientOid };
  applyVesselScope(filter, actor);

  const row = await Message.findOne(filter);
  if (!row) throw httpError('Message not found', 404);

  return { ok: true, data: serializeMessage(row, actor) };
}

async function createMessage(clientId, body = {}, actor = {}) {
  if (!canWriteMessages(actor.role) && actor.userType !== 'admin' && actor.userType !== 'client') {
    throw httpError('Role not permitted for this action', 403);
  }

  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  body = stripServerOwnedFields(body);

  const subject = pickText(body.subject);
  const messageBody = pickText(body.body);
  if (!subject) throw httpError('Subject is required', 400);
  if (subject.length < 2 || subject.length > 200) {
    throw httpError('Subject must be 2–200 characters', 400);
  }
  if (!messageBody) throw httpError('Body is required', 400);

  const toUserIds = normalizeIdList(body.toUserIds);
  const toRoles = normalizeRoleList(body.toRoles);
  if (!toUserIds.length && !toRoles.length) {
    throw httpError('At least one recipient (toUserIds or toRoles) is required', 400);
  }

  const duplicate = await findDuplicateMessage(clientOid, body, actor);
  if (duplicate) {
    return {
      ok: true,
      data: serializeMessage(duplicate, actor),
      duplicate: true,
    };
  }

  const category = normalizeCategory(body.category) || 'message';
  const priorityRaw = pickText(body.priority).toLowerCase();
  const priority = MESSAGE_PRIORITIES.includes(priorityRaw) ? priorityRaw : 'normal';
  const threadId = oid(body.threadId);
  const vesselId = oid(body.vesselId) || resolveActorVesselId(actor);
  const attachments = normalizeAttachments(body.attachments);

  const row = await Message.create({
    client: clientOid,
    category,
    subject,
    body: messageBody,
    fromName: pickText(actor.staffName, actor.fullName, 'System'),
    toName: pickText(body.toName, buildToName(toUserIds, toRoles)),
    toUserIds,
    toRoles,
    threadId: threadId || undefined,
    attachments,
    vesselId: vesselId || undefined,
    priority,
    status: 'sent',
    sentAt: new Date(),
    createdBy: actorStaffId(actor) || undefined,
    createdByName: pickText(actor.staffName, actor.fullName),
    verified: false,
    readBy: [],
  });

  await emitMessageUpdate(row, 'created');
  return {
    ok: true,
    data: serializeMessage(row, actor),
    statusCode: 201,
  };
}

const MESSAGE_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

const MAX_MESSAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

async function uploadMessageAttachment(clientId, file, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!file || !file.buffer) throw httpError('No file uploaded', 400);

  if (!MESSAGE_ATTACHMENT_MIME_TYPES.includes(file.mimetype)) {
    throw httpError(
      'Invalid file type. Allowed: PDF, images (JPG/PNG/GIF/WebP), Word (DOC/DOCX).',
      400
    );
  }
  if (file.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
    throw httpError('File size exceeds 10 MB limit', 400);
  }

  const uploadResult = await uploadToS3(
    file.buffer,
    file.originalname,
    file.mimetype,
    'message-attachments'
  );

  return {
    ok: true,
    data: {
      name: uploadResult.fileName || file.originalname,
      url: uploadResult.fileUrl,
      mimeType: uploadResult.mimeType || file.mimetype,
      size: uploadResult.size || file.size,
    },
  };
}

async function deleteMessage(clientId, messageId, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(messageId);
  const staffId = actorStaffId(actor);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid message id', 400);

  const filter = { _id: id, client: clientOid };
  applyVesselScope(filter, actor);

  const row = await Message.findOne(filter);
  if (!row) throw httpError('Message not found', 404);

  const canDelete =
    actor.userType === 'admin'
    || actor.userType === 'client'
    || (staffId && row.createdBy && String(row.createdBy) === String(staffId))
    || isRecipient(row, actor);

  if (!canDelete) {
    throw httpError('Not authorized to delete this message', 403);
  }

  await Message.deleteOne({ _id: id, client: clientOid });
  emitSocketEvent('message:updated', {
    action: 'deleted',
    clientId: String(clientOid),
    messageId: String(id),
    category: row.category,
  });

  return { ok: true, data: { id: String(id), deleted: true } };
}

async function markMessageRead(clientId, messageId, actor = {}) {
  const clientOid = oid(clientId);
  const id = oid(messageId);
  const staffId = actorStaffId(actor);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid message id', 400);
  if (!staffId) throw httpError('Staff context required', 400);

  const filter = { _id: id, client: clientOid };
  applyVesselScope(filter, actor);

  const row = await Message.findOne(filter);
  if (!row) throw httpError('Message not found', 404);

  const canMarkRead =
    actor.userType === 'admin'
    || actor.userType === 'client'
    || isRecipient(row, actor)
    || isParticipant(row, actor);
  if (!canMarkRead) {
    throw httpError('Not authorized to update this message', 403);
  }

  if (!hasReadReceipt(row, staffId)) {
    row.readBy.push({ staffId, readAt: new Date() });
    row.markModified('readBy');
    await row.save();
    await emitMessageUpdate(row, 'read');
  }

  return { ok: true, data: serializeMessage(row, actor) };
}

module.exports = {
  COLLECTIONS,
  MESSAGE_ACCESS_ROLES,
  MESSAGE_WRITE_ROLES,
  MESSAGE_PRIMARY_ROLES,
  MESSAGE_CATEGORIES,
  roleAllowed,
  canAccessMessages,
  canWriteMessages,
  listMessages,
  getMessageById,
  createMessage,
  uploadMessageAttachment,
  markMessageRead,
  deleteMessage,
  serializeMessage,
  normalizeCategory,
  parseSort,
  sectionFilter,
  emitMessageUpdate,
};
