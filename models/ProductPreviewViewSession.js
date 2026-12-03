const mongoose = require('mongoose');

const productPreviewViewSessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, unique: true, index: true, trim: true },
    rank: { type: String, required: true, trim: true, index: true },
    viewerName: { type: String, trim: true, default: 'Guest' },
    ipAddress: { type: String, trim: true, default: '' },
    userAgent: { type: String, trim: true, default: '' },
    startedAt: { type: Date, default: Date.now, index: true },
    lastSeenAt: { type: Date, default: Date.now, index: true },
    active: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ProductPreviewViewSession', productPreviewViewSessionSchema);
