const mongoose = require('mongoose');

/**
 * STEP 31 — HTTP Audit Log
 *
 * One entry per POST / PUT / PATCH / DELETE (success and failure).
 * Written only by audit middleware — controllers must not duplicate this.
 */

const httpAuditSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    role: {
      type: String,
      default: '',
      index: true,
    },
    method: {
      type: String,
      required: true,
      uppercase: true,
      enum: ['POST', 'PUT', 'PATCH', 'DELETE'],
    },
    path: {
      type: String,
      required: true,
      trim: true,
    },
    statusCode: {
      type: Number,
      required: true,
    },
    durationMs: {
      type: Number,
      default: 0,
    },
    body: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
      index: true,
    },
    userType: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

httpAuditSchema.index({ createdAt: -1 });
httpAuditSchema.index({ client: 1, createdAt: -1 });
httpAuditSchema.index({ method: 1, createdAt: -1 });
httpAuditSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('HttpAudit', httpAuditSchema);
