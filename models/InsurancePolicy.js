const mongoose = require('mongoose');

/**
 * FLOW F38 — INSURANCE & P&I
 *
 * Endpoint   : /api/insurance
 * Collection : InsurancePolicy
 * Phase      : 4
 * Record ID  : policyId
 * Initiator  : HR Director / Crewing Manager
 * Assigner   : HR Director
 * Executor   : HR Director
 * Verifier   : Crewing Manager
 * Approval   : None
 * Sees PENDING: HR Director
 * Sees DONE  : HR Director, Crewing Manager, MD
 * Final State: expired
 */

const INSURANCE_STATUSES = ['active', 'pending', 'expired', 'completed', 'cancelled'];

const insuranceHistorySchema = new mongoose.Schema(
  {
    action: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    actor: { type: String, default: '' },
    role: { type: String, default: '' },
    remarks: { type: String, default: '' },
  },
  { _id: false }
);

const insurancePolicySchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    policyId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    policyNo: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    provider: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    coverType: {
      type: String,
      trim: true,
      default: 'Crew P&I',
      index: true,
    },
    validFrom: {
      type: Date,
      default: null,
    },
    validTo: {
      type: Date,
      default: null,
    },
    premiumUSD: {
      type: Number,
      default: 0,
    },
    coverage: {
      type: String,
      trim: true,
      default: '',
    },
    deductible: {
      type: String,
      trim: true,
      default: '',
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: INSURANCE_STATUSES,
      default: 'active',
      index: true,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    verifiedByName: {
      type: String,
      trim: true,
      default: '',
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    createdByRole: {
      type: String,
      trim: true,
      default: '',
    },
    createdByName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    assignedByName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    submissionHash: {
      type: String,
      trim: true,
      index: true,
      default: '',
    },
    history: {
      type: [insuranceHistorySchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

insurancePolicySchema.index({ client: 1, policyId: 1 }, { unique: true });
insurancePolicySchema.index({ client: 1, policyNo: 1 });
insurancePolicySchema.index({ client: 1, status: 1 });

module.exports = mongoose.model('InsurancePolicy', insurancePolicySchema);

