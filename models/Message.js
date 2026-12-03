const mongoose = require('mongoose');

/**
 * F05 — Communications & Inbox (Phase 1)
 *
 * Shared Message collection for every portal section:
 *   Communication Hub → Messages, Compose, Sent
 *   Master Requests   → Requests, Respond
 *   Crew Communication → Notices & Circulars, Directives, Templates
 *
 *   GET  /api/messages
 *   POST /api/messages
 *   PATCH /api/messages/:id/read
 */

const MESSAGE_CATEGORIES = [
  'message',
  'notice',
  'directive',
  'template',
  'circular',
  'announcement',
  'request',
];

const MESSAGE_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const MESSAGE_STATUSES = ['draft', 'sent', 'published', 'archived', 'read'];

const attachmentSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: '' },
    url: { type: String, trim: true, default: '' },
    mimeType: { type: String, trim: true, default: '' },
    size: { type: Number, default: 0 },
  },
  { _id: false }
);

const readReceiptSchema = new mongoose.Schema(
  {
    staffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', required: true },
    readAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: MESSAGE_CATEGORIES,
      default: 'message',
      index: true,
    },
    subject: { type: String, trim: true, default: '' },
    body: { type: String, trim: true, default: '' },
    fromName: { type: String, trim: true, default: '' },
    toName: { type: String, trim: true, default: '' },
    toUserIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Staff' }],
    toRoles: [{ type: String, trim: true }],
    threadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
      index: true,
    },
    attachments: [attachmentSchema],
    vesselId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    priority: {
      type: String,
      enum: MESSAGE_PRIORITIES,
      default: 'normal',
    },
    status: {
      type: String,
      enum: MESSAGE_STATUSES,
      default: 'sent',
      index: true,
    },
    sentAt: { type: Date, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    createdByName: { type: String, trim: true, default: '' },
    readBy: [readReceiptSchema],
    verified: { type: Boolean, default: false },
  },
  { timestamps: true }
);

messageSchema.index({ client: 1, createdAt: -1 });
messageSchema.index({ client: 1, updatedAt: -1 });
messageSchema.index({ client: 1, category: 1, createdAt: -1 });
messageSchema.index({ client: 1, status: 1, createdAt: -1 });
messageSchema.index({ client: 1, subject: 1, body: 1, createdBy: 1 });

module.exports = mongoose.model('Message', messageSchema);
module.exports.MESSAGE_CATEGORIES = MESSAGE_CATEGORIES;
module.exports.MESSAGE_PRIORITIES = MESSAGE_PRIORITIES;
module.exports.MESSAGE_STATUSES = MESSAGE_STATUSES;
