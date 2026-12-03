const mongoose = require('mongoose');

const productPreviewAccessSchema = new mongoose.Schema(
  {
    password: { type: String, required: true, trim: true },
    passwordVersion: { type: Number, default: 1, min: 1 },
    expiresAt: { type: Date, required: true, index: true },
    lastResetAt: { type: Date, default: Date.now },
    lastResetBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    lastResetByName: { type: String, trim: true, default: '' },
    lastEmailedAt: { type: Date, default: null },
    lastEmailedTo: { type: String, trim: true, default: '' },
    lastEmailedByName: { type: String, trim: true, default: '' },
    emailHistory: {
      type: [{
        to: { type: String, trim: true, default: '' },
        sentAt: { type: Date, default: Date.now },
        sentByName: { type: String, trim: true, default: '' },
        note: { type: String, trim: true, default: '' },
      }],
      default: [],
    },
    isWalkthroughVisible: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ProductPreviewAccess', productPreviewAccessSchema);
