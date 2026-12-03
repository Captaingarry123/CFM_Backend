const mongoose = require('mongoose');

const sectionSchema = new mongoose.Schema({
  sectionId: {
    type: String,
    required: true,
    trim: true,
  },
  name: {
    type: String,
    required: true,
    trim: true,
  },
  path: {
    type: String,
    default: '',
    trim: true,
  },
  description: {
    type: String,
    default: '',
  },
  icon: {
    type: String,
    default: 'LayoutDashboard',
  },
  isEnabled: {
    type: Boolean,
    default: true,
  },
  isHidden: {
    type: Boolean,
    default: false,
  },
  isRemoved: {
    type: Boolean,
    default: false,
  },
  isProtected: {
    type: Boolean,
    default: false,
  },
  order: {
    type: Number,
    default: 0,
  },
  features: [
    {
      key: { type: String, required: true },
      name: { type: String, required: true },
      isEnabled: { type: Boolean, default: true },
    },
  ],
});

const portalConfigSchema = new mongoose.Schema(
  {
    portalId: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      enum: ['Core', 'Department', 'HR & Crewing', 'Technical', 'QHSE', 'Vessel', 'Partner', 'Custom'],
      default: 'Core',
    },
    description: {
      type: String,
      default: '',
    },
    path: {
      type: String,
      required: true,
      trim: true,
    },
    icon: {
      type: String,
      default: 'Ship',
    },
    isEnabled: {
      type: Boolean,
      default: true,
    },
    isProtected: {
      type: Boolean,
      default: false,
    },
    allowedRoles: {
      type: [String],
      default: [],
    },
    sections: [sectionSchema],
    settings: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    lastModifiedBy: {
      type: String,
      default: 'super_admin',
    },
  },
  {
    timestamps: true,
  }
);

portalConfigSchema.index({ category: 1 });
portalConfigSchema.index({ isEnabled: 1 });

module.exports = mongoose.model('PortalConfig', portalConfigSchema);
