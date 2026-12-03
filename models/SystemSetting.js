const mongoose = require('mongoose');

const systemSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'global_settings',
    },
    maintenanceMode: {
      type: Boolean,
      default: false,
    },
    maintenanceMessage: {
      type: String,
      default: 'The system is undergoing scheduled maintenance. Please check back shortly.',
    },
    allowUserRegistration: {
      type: Boolean,
      default: true,
    },
    demoLoginEnabled: {
      type: Boolean,
      default: true,
    },
    sessionTimeoutHours: {
      type: Number,
      default: 24,
    },
    announcementBanner: {
      active: { type: Boolean, default: false },
      message: { type: String, default: '' },
      level: { type: String, enum: ['info', 'warning', 'critical'], default: 'info' },
    },
    security: {
      requireStrongPassword: { type: Boolean, default: true },
      maxLoginAttempts: { type: Number, default: 5 },
      lockoutDurationMinutes: { type: Number, default: 15 },
    },
    supportEmail: {
      type: String,
      default: 'support@dexcentral.net',
    },
    supportPhone: {
      type: String,
      default: '+1 (555) 019-2834',
    },
    updatedBy: {
      type: String,
      default: 'super_admin',
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('SystemSetting', systemSettingSchema);

