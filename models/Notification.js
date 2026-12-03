const mongoose = require('mongoose');

const NOTIFICATION_CHANNELS = ['inbox', 'task', 'escalation', 'emergency'];
const EMERGENCY_STATUSES = ['draft', 'sent', 'approved', 'completed', 'acknowledged'];
const TARGET_KINDS = ['user', 'role', 'vessel'];

const notificationSchema = new mongoose.Schema({
  recipientType: {
    type: String,
    enum: ['admin', 'client', 'crew', 'staff', 'vessel'],
    required: false
  },
  recipientId: {
    type: mongoose.Schema.Types.ObjectId,
    required: false,
    refPath: 'recipientModel'
  },
  recipientModel: {
    type: String,
    enum: ['Admin', 'Client', 'Crew', 'Staff', 'VesselUser'],
    required: false
  },
  /** Tenant scope — all permitted portals read this same collection */
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: false,
    index: true
  },
  /** inbox = All Notifications / bell; task = Tasks & Assignments; escalation = Escalation Hub */
  channel: {
    type: String,
    enum: NOTIFICATION_CHANNELS,
    default: 'inbox',
    index: true
  },
  /** Targeting: user / role / vessel (not hardcoded in routes) */
  targetKind: {
    type: String,
    enum: TARGET_KINDS,
    required: false,
    index: true
  },
  targetRole: {
    type: String,
    required: false,
    index: true
  },
  targetUserId: {
    type: mongoose.Schema.Types.ObjectId,
    required: false,
    index: true
  },
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: false,
    index: true
  },
  sourcePortal: { type: String, required: false },
  sourceAction: { type: String, required: false },
  sourceRole: { type: String, required: false },
  escalatedFromRole: { type: String, required: false },
  /** Resolved from config/roles.js ESCALATES_TO — never from route hardcoding */
  escalatesToRole: { type: String, required: false },
  type: {
    type: String,
    enum: [
      'crew_assigned',
      'crew_swapped',
      'crew_registration',
      'client_request',
      'contract_upload_request',
      'assignment_created',
      'assignment_updated',
      'vessel_assigned',
      'system_alert',
      'certification_expired',
      'crew_action_updated',
      'task_assigned',
      'message',
      'crew_change_submitted',
      'crew_change_approval',
      'crew_change_approved',
      'crew_change_completed',
      'crew_change_rejected',
      'approval_submitted',
      'approval_required',
      'escalation',
      'issue_escalated',
      'emergency_response'
    ],
    required: true
  },
  title: {
    type: String,
    required: true
  },
  message: {
    type: String,
    required: true
  },
  relatedId: {
    type: mongoose.Schema.Types.ObjectId,
    required: false
  },
  relatedType: {
    type: String,
    enum: ['crew', 'client', 'assignment', 'request', 'vessel', 'task', 'crew_change', 'approval', 'escalation', 'notification'],
    required: false
  },
  isRead: {
    type: Boolean,
    default: false
  },
  readAt: {
    type: Date
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high', 'urgent'],
    default: 'medium'
  },
  actionUrl: {
    type: String,
    required: false
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  // For message threading - link replies to original message
  parentMessageId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Notification',
    required: false
  },
  /**
   * F11 — Emergency Response (phase 1).
   * One shared row (channel: emergency, severity: critical). Shore inbox copies are separate.
   */
  severity: {
    type: String,
    trim: true,
    index: true
  },
  body: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    enum: EMERGENCY_STATUSES
  },
  notificationCode: {
    type: String,
    trim: true,
    index: true
  },
  sent: {
    type: Boolean,
    default: false
  },
  sentAt: { type: Date },
  verified: {
    type: Boolean,
    default: false
  },
  verifiedAt: { type: Date },
  verifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff'
  },
  verifiedByName: {
    type: String,
    default: ''
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff'
  },
  createdByName: {
    type: String,
    default: ''
  },
  completedAt: { type: Date },
  completedBy: {
    type: mongoose.Schema.Types.ObjectId
  },
  completedByName: {
    type: String,
    default: ''
  },
  acknowledgedAt: { type: Date },
  officeNotifiedAt: { type: Date },
  phase: { type: Number },
  /**
   * F15 — server-owned delivery, separate from isRead.
   * created → routed → delivered. Read/ack stay on isRead / acknowledgedAt.
   */
  deliveryStatus: {
    type: String,
    enum: ['created', 'routed', 'delivered'],
  },
  deliveredAt: { type: Date },
  idempotencyKey: {
    type: String,
    trim: true,
    index: true,
  },
}, {
  timestamps: true
});

// Index for efficient queries
notificationSchema.index({ recipientType: 1, recipientId: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ client: 1, channel: 1, createdAt: -1 });
notificationSchema.index({ client: 1, targetRole: 1, createdAt: -1 });
notificationSchema.index({ client: 1, vessel: 1, createdAt: -1 });
notificationSchema.index({ client: 1, channel: 1, severity: 1, status: 1, createdAt: -1 });
notificationSchema.index({ client: 1, notificationCode: 1 });
notificationSchema.index(
  { client: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

module.exports = mongoose.model('Notification', notificationSchema);
module.exports.NOTIFICATION_CHANNELS = NOTIFICATION_CHANNELS;
module.exports.TARGET_KINDS = TARGET_KINDS;
module.exports.EMERGENCY_STATUSES = EMERGENCY_STATUSES;
