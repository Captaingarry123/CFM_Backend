const mongoose = require('mongoose');

/**
 * STEP 7 — Manning Agents / Port Agents / Vendors
 * One shared Agent record visible across Crew Manager, Superintendent, Officer, Senior Officer.
 */

const agentUpdateSchema = new mongoose.Schema(
  {
    updateType: {
      type: String,
      enum: ['manning', 'port', 'general'],
      default: 'general',
    },
    title: { type: String, trim: true, default: '' },
    message: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const agentWorkflowSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: '' },
    vessel: { type: String, trim: true, default: '' },
    stage: { type: String, trim: true, default: '' },
    status: { type: String, trim: true, default: 'ongoing' },
    dueDate: { type: Date },
  },
  { _id: true }
);

const agentSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    /** manning | port | vendor */
    type: {
      type: String,
      enum: ['manning', 'port', 'vendor'],
      required: true,
      index: true,
    },
    name: {
      type: String,
      trim: true,
      required: true,
    },
    company: {
      type: String,
      trim: true,
      default: '',
    },
    port: {
      type: String,
      trim: true,
      default: '',
    },
    country: {
      type: String,
      trim: true,
      default: '',
    },
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
    },
    website: {
      type: String,
      trim: true,
      default: '',
    },
    contactPerson: {
      type: String,
      trim: true,
      default: '',
    },
    fee: {
      type: String,
      trim: true,
      default: '',
    },
    feeStructure: {
      type: String,
      trim: true,
      default: '',
    },
    contractRef: {
      type: String,
      trim: true,
      default: '',
    },
    contractValue: {
      type: String,
      trim: true,
      default: '',
    },
    contractStart: {
      type: Date,
    },
    contractEnd: {
      type: Date,
    },
    licenseNumber: {
      type: String,
      trim: true,
      default: '',
    },
    licenseExpiry: {
      type: Date,
    },
    services: {
      type: String,
      trim: true,
      default: '',
    },
    exclusivity: {
      type: String,
      trim: true,
      default: '',
    },
    portalAccess: {
      type: String,
      trim: true,
      default: '',
    },
    rating: {
      type: String,
      trim: true,
      default: '',
    },
    kpiTargets: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    /**
     * active | pending | inactive | renewing
     * Active Assignments filter: ?status=active
     */
    /**
     * Server-generated public id (AGT-YYYY-NNNN). Clients must not supply this.
     */
    agentId: {
      type: String,
      trim: true,
    },
    city: {
      type: String,
      trim: true,
      default: '',
    },
    ranksSupplied: {
      type: [String],
      default: [],
    },
    /** Server-controlled. Set true only after a successful create. */
    active: {
      type: Boolean,
      default: false,
      index: true,
    },
    /** Existing Client/company record. Never created from the agent form. */
    companyRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'pending', 'inactive', 'renewing', 'completed'],
      default: 'pending',
      index: true,
    },
    verified: { type: Boolean, default: false },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    approvalStatus: { type: String, trim: true, default: '' },
    history: {
      type: [
        {
          status: { type: String, trim: true, default: '' },
          active: { type: Boolean, default: false },
          note: { type: String, trim: true, default: '' },
          at: { type: Date, default: Date.now },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
        },
      ],
      default: [],
    },
    // Active assignment metadata (Port Agents / Active Assignments)
    vessel: {
      type: String,
      trim: true,
      default: '',
    },
    ccId: {
      type: String,
      trim: true,
      default: '',
    },
    assignmentDate: {
      type: Date,
    },
    crewCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    stage: {
      type: String,
      trim: true,
      default: '',
    },
    // Agent Monitoring — updates (write), workflows/performance (read via GET)
    updates: {
      type: [agentUpdateSchema],
      default: [],
    },
    workflows: {
      type: [agentWorkflowSchema],
      default: [],
    },
    performance: {
      score: { type: Number, default: null },
      grade: { type: String, trim: true, default: '' },
      responseTime: { type: String, trim: true, default: '' },
      accuracy: { type: String, trim: true, default: '' },
      slaRisk: { type: String, trim: true, default: '' },
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
  },
  { timestamps: true }
);

agentSchema.index({ client: 1, createdAt: -1 });
agentSchema.index({ client: 1, type: 1, status: 1 });
agentSchema.index({ client: 1, status: 1 });
agentSchema.index({ agentId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Agent', agentSchema);
