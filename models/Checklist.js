const mongoose = require('mongoose');

/**
 * STEP 9 — Onboarding & Joining Formalities
 * Checklist collection linked to an Onboarding record.
 */

const checklistItemSchema = new mongoose.Schema(
  {
    key: { type: String, trim: true, required: true },
    label: { type: String, trim: true, required: true },
    required: { type: Boolean, default: true },
    completed: { type: Boolean, default: false },
    completedAt: { type: Date },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    completedByName: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    /** Optional link to Document collection */
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null },
    documentKey: { type: String, trim: true, default: '' },
    requiresDocument: { type: Boolean, default: false },
    documentVerified: { type: Boolean, default: false },
    verificationState: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'pending',
    },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    verifiedByName: { type: String, trim: true, default: '' },
    verifiedAt: { type: Date },
  },
  { _id: true }
);

const checklistSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    onboarding: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Onboarding',
      required: true,
      unique: true,
      index: true,
    },
    items: {
      type: [checklistItemSchema],
      default: [],
    },
    completedCount: { type: Number, default: 0 },
    totalCount: { type: Number, default: 0 },
    allRequiredComplete: { type: Boolean, default: false },
  },
  { timestamps: true }
);

checklistSchema.index({ client: 1, onboarding: 1 });

module.exports = mongoose.model('Checklist', checklistSchema);
module.exports.checklistItemSchema = checklistItemSchema;
