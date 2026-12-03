const mongoose = require('mongoose');

/**
 * Phase 4 — Payroll, Wages & Allotments
 *
 * Single shared Payroll collection for every connected portal.
 * Wage Overview, Allotments, Overtime, Budget, Wage Scale, Reports,
 * and History all use the same records — portals never get a copy.
 *
 *   GET  /api/payroll
 *   GET  /api/payroll?page=&limit=
 *   GET  /api/payroll?includeHistory=true
 *   POST /api/payroll
 */

const PAYROLL_KINDS = [
  'wage',
  'allotment',
  'overtime',
  'budget',
  'wage_scale',
  'wage_adjustment',
];

const PAYROLL_STATUSES = [
  'draft',
  'pending',
  'pending_approval',
  'changes_requested',
  'approved',
  'processed',
  'paid',
  'adjusted',
  'cancelled',
  'rejected',
];

const deductionLineSchema = new mongoose.Schema(
  {
    type: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    amount: { type: Number, default: 0 },
    remarks: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const allotmentLineSchema = new mongoose.Schema(
  {
    allotteeName: { type: String, trim: true, default: '' },
    relationship: { type: String, trim: true, default: '' },
    bankName: { type: String, trim: true, default: '' },
    amount: { type: Number, default: 0 },
    currency: { type: String, trim: true, default: 'USD' },
    remarks: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const payrollSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    payrollId: {
      type: String,
      trim: true,
      index: true,
    },
    payrollCode: {
      type: String,
      trim: true,
      index: true,
    },
    kind: {
      type: String,
      enum: PAYROLL_KINDS,
      default: 'wage',
      index: true,
    },
    crewMember: {
      type: String,
      required: true,
      trim: true,
    },
    crewRank: {
      type: String,
      trim: true,
      default: '',
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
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
    period: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    periodMonth: {
      type: Number,
      default: null,
    },
    periodYear: {
      type: Number,
      default: null,
    },
    currency: {
      type: String,
      trim: true,
      default: 'USD',
    },
    basicWage: {
      type: Number,
      default: 0,
    },
    allowances: {
      type: Number,
      default: 0,
    },
    overtimeHours: {
      type: Number,
      default: 0,
    },
    overtimeRate: {
      type: Number,
      default: 0,
    },
    overtimeAmount: {
      type: Number,
      default: 0,
    },
    deductions: {
      type: Number,
      default: 0,
    },
    deductionLines: {
      type: [deductionLineSchema],
      default: [],
    },
    allotmentLines: {
      type: [allotmentLineSchema],
      default: [],
    },
    approval: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
      default: null,
    },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    processedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    paymentReference: { type: String, trim: true, default: '' },
    rejectionReason: { type: String, trim: true, default: '' },
    changeRequestComments: { type: String, trim: true, default: '' },
    gross: {
      type: Number,
      default: 0,
    },
    net: {
      type: Number,
      default: 0,
    },
    allotmentAmount: {
      type: Number,
      default: 0,
    },
    allottee: {
      type: String,
      trim: true,
      default: '',
    },
    allotteeRelation: {
      type: String,
      trim: true,
      default: '',
    },
    allotteeBank: {
      type: String,
      trim: true,
      default: '',
    },
    budgetAmount: {
      type: Number,
      default: 0,
    },
    actualAmount: {
      type: Number,
      default: 0,
    },
    variance: {
      type: Number,
      default: 0,
    },
    wageScale: {
      type: String,
      trim: true,
      default: '',
    },
    cba: {
      type: String,
      trim: true,
      default: '',
    },
    adjustmentType: {
      type: String,
      trim: true,
      default: '',
    },
    adjustmentAmount: {
      type: Number,
      default: 0,
    },
    adjustmentReason: {
      type: String,
      trim: true,
      default: '',
    },
    processedByName: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    sourceChannel: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: PAYROLL_STATUSES,
      default: 'pending',
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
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
      index: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    updatedByName: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true, collection: 'payrolls' }
);

payrollSchema.index({ client: 1, status: 1, createdAt: -1 });
payrollSchema.index({ client: 1, kind: 1, status: 1 });
payrollSchema.index({ client: 1, payrollCode: 1 });
payrollSchema.index({ client: 1, vesselName: 1, period: 1 });

module.exports = mongoose.model('Payroll', payrollSchema);
module.exports.PAYROLL_KINDS = PAYROLL_KINDS;
module.exports.PAYROLL_STATUSES = PAYROLL_STATUSES;
