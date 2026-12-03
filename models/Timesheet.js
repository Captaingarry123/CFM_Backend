const mongoose = require('mongoose');

const timesheetSchema = new mongoose.Schema({
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  crew: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Crew',
    required: true
  },
  dateRange: {
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true }
  },
  periodType: {
    type: String,
    enum: ['daily', 'weekly', 'monthly'],
    required: true
  },
  file: {
    fileName: { type: String },
    url: { type: String }, // S3 URL or file URL
    fileType: { type: String }, // MIME type
    fileSize: { type: Number }, // File size in bytes
    uploadedAt: { type: Date, default: Date.now }
  },
  isLocked: { type: Boolean, default: false },
  lockedAt: { type: Date },
  submittedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'VesselUser',
    required: true
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Update updatedAt on save
timesheetSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
timesheetSchema.index({ vessel: 1, crew: 1 });
timesheetSchema.index({ 'dateRange.startDate': 1, 'dateRange.endDate': 1 });
timesheetSchema.index({ isLocked: 1 });

module.exports = mongoose.model('Timesheet', timesheetSchema);
