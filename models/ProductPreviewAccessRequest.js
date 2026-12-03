const mongoose = require('mongoose');

const productPreviewAccessRequestSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    positionRank: { type: String, required: true, trim: true },
    company: { type: String, required: true, trim: true },
    country: { type: String, required: true, trim: true },
    workEmail: { type: String, required: true, trim: true, lowercase: true },
    requestedRank: { type: String, required: true, trim: true },
    note: { type: String, trim: true, default: '', maxlength: 1000 },
    status: {
      type: String,
      enum: ['pending', 'contacted', 'granted', 'declined'],
      default: 'pending',
      index: true,
    },
    adminNotes: { type: String, trim: true, default: '' },
    lastEmailedAt: { type: Date, default: null },
    lastEmailedByName: { type: String, trim: true, default: '' },
    emailCount: { type: Number, default: 0, min: 0 },
    /** Rank-scoped preview code — only opens requestedRank, not all restricted previews. */
    accessCode: { type: String, trim: true, default: '', select: false },
    accessCodeExpiresAt: { type: Date, default: null },
    ipAddress: { type: String, trim: true, default: '' },
    userAgent: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

productPreviewAccessRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ProductPreviewAccessRequest', productPreviewAccessRequestSchema);
