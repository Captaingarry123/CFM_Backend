const mongoose = require('mongoose');

const superAdminAuditLogSchema = new mongoose.Schema(
  {
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
      default: null,
    },
    actorEmail: {
      type: String,
      default: 'superadmin@gmail.com',
      index: true,
    },
    actorName: {
      type: String,
      default: 'Super Administrator',
    },
    action: {
      type: String,
      required: true,
      index: true,
      // e.g., 'PORTAL_ENABLED', 'PORTAL_DISABLED', 'PORTAL_CREATED', 'PORTAL_UPDATED',
      // 'SECTION_ENABLED', 'SECTION_DISABLED', 'SECTION_HIDDEN', 'SECTION_SHOWN',
      // 'SECTION_REMOVED', 'SECTION_RESTORED', 'SECTION_CREATED', 'SECTION_UPDATED',
      // 'USER_CREATED', 'USER_UPDATED', 'USER_DEACTIVATED', 'USER_ACTIVATED', 'USER_PASSWORD_RESET',
      // 'ROLE_UPDATED', 'SETTING_UPDATED'
    },
    entityType: {
      type: String,
      required: true,
      index: true,
      // 'portal', 'section', 'user', 'role', 'setting', 'feature'
    },
    entityId: {
      type: String,
      default: '',
    },
    entityName: {
      type: String,
      default: '',
    },
    details: {
      type: String,
      default: '',
    },
    previousState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    newState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    ipAddress: {
      type: String,
      default: '',
    },
    userAgent: {
      type: String,
      default: '',
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

superAdminAuditLogSchema.index({ timestamp: -1 });
superAdminAuditLogSchema.index({ action: 1, timestamp: -1 });
superAdminAuditLogSchema.index({ entityType: 1, timestamp: -1 });

module.exports = mongoose.model('SuperAdminAuditLog', superAdminAuditLogSchema);

