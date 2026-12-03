const mongoose = require('mongoose');

/**
 * Generic document store for Crewdex admin (S3-backed).
 *
 * Files themselves live in S3; this collection holds metadata + the public S3
 * URL so the admin "Document Center" can list / search / download / delete
 * uploaded files. Every document is tied to the admin who uploaded it so we
 * keep a basic audit trail and can show "uploaded by" in the UI.
 */
const documentSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: 2000,
    },
    category: {
      type: String,
      default: 'General',
      trim: true,
      maxlength: 80,
      index: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    fileName: {
      type: String,
      required: true,
      trim: true,
    },
    fileUrl: {
      type: String,
      default: '',
    },
    fileType: {
      type: String,
      default: '',
    },
    fileSize: {
      // Size in S3 (post-compression). This is what we actually pay for.
      type: Number,
      default: 0,
    },
    originalFileSize: {
      // Size of the file before our compression layer. Used to show admins
      // how much space was saved.
      type: Number,
      default: 0,
    },
    compression: {
      // Which compression strategy we applied, if any.
      type: String,
      enum: ['none', 'gzip', 'pdf-restream'],
      default: 'none',
    },
    s3Key: {
      type: String,
      default: '',
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
    },
    uploadedByName: {
      type: String,
      default: '',
      trim: true,
    },
    /**
     * STEP 12 — generated reports are stored as Documents.
     * Existing admin uploads remain source: 'admin'.
     */
    source: {
      type: String,
      enum: ['admin', 'report', 'registry'],
      default: 'admin',
      index: true,
    },
    /**
     * F10 — Document Registry (phase 1). Admin uploads stay source: 'admin'.
     * Registry rows are metadata (S3 collection) created by the Crewing Coordinator.
     */
    documentCode: {
      type: String,
      trim: true,
      index: true,
    },
    mimeType: {
      type: String,
      default: '',
      trim: true,
    },
    entityType: {
      type: String,
      default: '',
      trim: true,
      index: true,
    },
    entityId: {
      type: String,
      default: '',
      trim: true,
      index: true,
    },
    sizeBytes: {
      type: Number,
      default: 0,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['draft', 'pending_approval', 'approved', 'rejected', 'completed'],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    createdByName: {
      type: String,
      default: '',
      trim: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      index: true,
    },
    approval: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
    },
    submittedAt: { type: Date },
    verifiedAt: { type: Date },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    verifiedByName: {
      type: String,
      default: '',
      trim: true,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
      index: true,
    },
    report: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Report',
      default: null,
      index: true,
    },
  },
  { timestamps: true }
);

// Indexes used by the search endpoint. The text index gives a cheap weighted
// search across the human-readable fields; the per-field indexes power the
// fallback regex search and the category filter.
documentSchema.index(
  { title: 'text', description: 'text', tags: 'text', fileName: 'text' },
  {
    weights: { title: 5, tags: 3, fileName: 2, description: 1 },
    name: 'DocumentTextIndex',
  }
);
documentSchema.index({ title: 1 });
documentSchema.index({ createdAt: -1 });
documentSchema.index({ client: 1, source: 1, status: 1, createdAt: -1 });
documentSchema.index({ client: 1, documentCode: 1 });

module.exports = mongoose.model('Document', documentSchema);
