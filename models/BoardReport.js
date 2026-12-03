const mongoose = require('mongoose');

const REPORT_STATUSES = [
  'draft',
  'pending',
  'under_review',
  'verified',
  'published',
  'completed',
  'archived',
];

const objectiveItemSchema = new mongoose.Schema(
  {
    objectiveId: { type: String, trim: true, default: '' },
    title: { type: String, trim: true, default: '' },
    target: { type: String, trim: true, default: '' },
    progress: { type: mongoose.Schema.Types.Mixed, default: 0 },
    due: { type: String, trim: true, default: '' },
    owner: { type: String, trim: true, default: '' },
    status: { type: String, trim: true, default: 'On Track' },
  },
  { _id: true }
);

const boardReportSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    planId: {
      type: String,
      trim: true,
      required: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
    },
    period: {
      type: String,
      trim: true,
      required: true,
    },
    reportType: {
      type: String,
      trim: true,
      default: 'Quarterly Operations Report',
    },
    objectives: {
      type: [objectiveItemSchema],
      default: [],
    },
    targets: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    preparedBy: {
      type: String,
      trim: true,
      default: 'MD Director',
    },
    approvedBy: {
      type: String,
      trim: true,
      default: 'Board of Directors',
    },
    includeSections: {
      type: String,
      trim: true,
      default: 'Standard Executive Pack',
    },
    format: {
      type: String,
      trim: true,
      default: 'PDF + DOCX',
    },
    distributionList: {
      type: String,
      trim: true,
      default: 'Board of Directors + Chairman',
    },
    confidentiality: {
      type: String,
      trim: true,
      default: 'Confidential — Board Only',
    },
    reportLanguage: {
      type: String,
      trim: true,
      default: 'English',
    },
    includeCharts: {
      type: String,
      trim: true,
      default: 'Yes — Full charts with data tables',
    },
    comparisonBaseline: {
      type: String,
      trim: true,
      default: 'Previous Quarter (Q1 2026)',
    },
    signOffRequired: {
      type: String,
      trim: true,
      default: 'Yes — MD must review and sign',
    },
    pages: {
      type: Number,
      default: 24,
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
    status: {
      type: String,
      enum: REPORT_STATUSES,
      default: 'draft',
      index: true,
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
    publishedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    createdByName: {
      type: String,
      trim: true,
      default: '',
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: '',
    },
    history: [
      {
        action: { type: String, trim: true, default: '' },
        notes: { type: String, trim: true, default: '' },
        actedByName: { type: String, trim: true, default: '' },
        actedByRole: { type: String, trim: true, default: '' },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

boardReportSchema.index({ client: 1, planId: 1 }, { unique: true });
boardReportSchema.index({ client: 1, status: 1, createdAt: -1 });
boardReportSchema.index({ client: 1, title: 1, period: 1 });
boardReportSchema.index(
  { client: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

const BoardReport = mongoose.model('BoardReport', boardReportSchema);

module.exports = BoardReport;
module.exports.REPORT_STATUSES = REPORT_STATUSES;
