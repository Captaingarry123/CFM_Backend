const mongoose = require('mongoose');

const productPreviewDemoRequestSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    jobTitle: { type: String, required: true, trim: true },
    company: { type: String, required: true, trim: true },
    fleetSize: { type: String, trim: true, default: '' },
    workEmail: { type: String, required: true, trim: true, lowercase: true },
    departments: { type: [String], default: [] },
    notes: { type: String, trim: true, default: '', maxlength: 2000 },
    status: {
      type: String,
      enum: ['pending', 'contacted', 'scheduled', 'declined'],
      default: 'pending',
      index: true,
    },
    adminNotes: { type: String, trim: true, default: '', maxlength: 2000 },
    lastEmailedAt: { type: Date, default: null },
    lastEmailedByName: { type: String, trim: true, default: '' },
    emailCount: { type: Number, default: 0, min: 0 },
    ipAddress: { type: String, trim: true, default: '' },
    userAgent: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

productPreviewDemoRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ProductPreviewDemoRequest', productPreviewDemoRequestSchema);
