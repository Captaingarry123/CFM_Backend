const mongoose = require('mongoose');

const CATEGORIES = [
  'Recruitment',
  'Operations',
  'Compliance',
  'Safety',
  'Training',
  'Agencies',
  'General',
  'Regulatory',
];

const DISTRIBUTIONS = [
  'All Junior Staff',
  'Crewing Superintendents Only',
  'All Staff + Vessels',
  'All Staff + Connected Portals',
  'All',
  'Specific Vessel',
  'Manning Agencies',
];

const POLICY_STATUSES = [
  'draft',
  'pending',
  'pending_verification',
  'published',
  'active',
  'archived',
  'review_due',
];

const acknowledgementSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    userName: { type: String, trim: true, default: '' },
    role: { type: String, trim: true, default: '' },
    vesselId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vessel', default: null },
    vesselName: { type: String, trim: true, default: '' },
    comments: { type: String, trim: true, default: '' },
    acknowledgedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const changeLogSchema = new mongoose.Schema(
  {
    date: { type: Date, default: Date.now },
    change: { type: String, trim: true, default: '' },
    version: { type: String, trim: true, default: '' },
    approvedBy: { type: String, trim: true, default: '' },
    status: { type: String, trim: true, default: 'Approved' },
  },
  { _id: true }
);

const policySchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    policyId: {
      type: String,
      trim: true,
      required: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
    },
    category: {
      type: String,
      trim: true,
      enum: CATEGORIES,
      default: 'General',
    },
    version: {
      type: String,
      trim: true,
      default: 'v1.0',
    },
    effectiveDate: {
      type: Date,
      default: null,
    },
    reviewDate: {
      type: Date,
      default: null,
    },
    content: {
      type: String,
      trim: true,
      required: true,
    },
    body: {
      type: String,
      trim: true,
      default: '',
    },
    documentUrl: {
      type: String,
      trim: true,
      default: '',
    },
    distribution: {
      type: String,
      trim: true,
      enum: DISTRIBUTIONS,
      default: 'All Staff + Vessels',
    },
    targetRoles: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: POLICY_STATUSES,
      default: 'draft',
      index: true,
    },
    owner: {
      type: String,
      trim: true,
      default: 'Crewing Manager',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    createdByName: {
      type: String,
      trim: true,
      default: '',
    },
    createdByRole: {
      type: String,
      trim: true,
      default: '',
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: String,
      trim: true,
      default: '',
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: '',
    },
    businessKey: {
      type: String,
      trim: true,
      default: '',
    },
    acknowledgements: {
      type: [acknowledgementSchema],
      default: [],
    },
    changeLog: {
      type: [changeLogSchema],
      default: [],
    },
  },
  { timestamps: true }
);

policySchema.index({ client: 1, status: 1, createdAt: -1 });
policySchema.index({ client: 1, policyId: 1 }, { unique: true });
policySchema.index(
  { client: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

const Policy = mongoose.model('Policy', policySchema);

module.exports = Policy;
module.exports.CATEGORIES = CATEGORIES;
module.exports.DISTRIBUTIONS = DISTRIBUTIONS;
module.exports.POLICY_STATUSES = POLICY_STATUSES;
