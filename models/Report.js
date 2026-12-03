const mongoose = require('mongoose');

/**
 * STEP 12 + STEP 29 — Reports (Phase 1)
 *
 * Generated reports live here; the finished file is also stored as a Document.
 *
 *   GET  /api/reports                 Report List → { ok: true, data: [...] }
 *   GET  /api/reports?includeHistory=true
 *   POST /api/reports/generate        Custom Report Builder (async)
 *   GET  /api/reports/:id             Poll until status = ready
 *   GET  /api/reports/:id/download    PDF / XLSX / CSV
 *
 * Statuses: queued | generating | ready | failed
 */

const REPORT_CATEGORIES = [
  'crew',
  'compliance',
  'financial',
  'welfare',
  'board',
  'rest_hours',
];

const REPORT_FORMATS = ['pdf', 'xlsx', 'csv'];

const REPORT_STATUSES = ['queued', 'generating', 'ready', 'failed'];

const reportSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: REPORT_CATEGORIES,
      required: true,
      index: true,
    },
    format: {
      type: String,
      enum: REPORT_FORMATS,
      required: true,
    },
    status: {
      type: String,
      enum: REPORT_STATUSES,
      default: 'queued',
      index: true,
    },
    title: { type: String, trim: true, default: '' },
    periodFrom: { type: Date, default: null },
    periodTo: { type: Date, default: null },
    filters: { type: mongoose.Schema.Types.Mixed, default: {} },
    /** Vessel ids the generator was allowed to see — preserved scope, never widened. */
    vesselScope: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Vessel' }],
      default: [],
    },
    rowCount: { type: Number, default: 0 },
    preview: { type: mongoose.Schema.Types.Mixed, default: [] },
    headers: { type: [String], default: [] },

    document: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      default: null,
    },
    fileName: { type: String, trim: true, default: '' },
    fileType: { type: String, trim: true, default: '' },
    fileSize: { type: Number, default: 0 },
    fileBuffer: {
      type: Buffer,
      select: false,
    },

    errorMessage: { type: String, trim: true, default: '' },
    /** In-flight idempotency key. Unique only while queued or generating. */
    requestKey: { type: String, default: '' },
    generatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    generatedByName: { type: String, trim: true, default: '' },
    generatedByRole: { type: String, trim: true, default: '' },
    readyAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'reports' }
);

reportSchema.index({ client: 1, createdAt: -1 });
reportSchema.index({ client: 1, status: 1, createdAt: -1 });
reportSchema.index({ document: 1 });
reportSchema.index(
  { requestKey: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['queued', 'generating'] }, requestKey: { $gt: '' } },
  }
);

module.exports = mongoose.model('Report', reportSchema);
module.exports.REPORT_CATEGORIES = REPORT_CATEGORIES;
module.exports.REPORT_FORMATS = REPORT_FORMATS;
module.exports.REPORT_STATUSES = REPORT_STATUSES;
