const mongoose = require('mongoose');

const unlockRequestSchema = new mongoose.Schema({
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  documentType: {
    type: String,
    enum: ['DailyCrewList', 'Timesheet', 'CrewReport', 'ProvisionsList', 'EngineLog'],
    required: true
  },
  documentId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true
  },
  reason: {
    type: String,
    required: true,
    trim: true
  },
  requestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'VesselUser',
    required: true
  },
  status: {
    type: String,
    enum: ['Pending', 'ClientApproved', 'AdminApproved', 'Rejected'],
    default: 'Pending'
  },
  clientReviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client'
  },
  clientReviewedAt: { type: Date },
  clientReviewComments: { type: String, trim: true },
  reviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    refPath: 'reviewedByModel'
  },
  reviewedByModel: {
    type: String,
    enum: ['Admin', 'Client'],
    default: 'Admin'
  },
  reviewedAt: { type: Date },
  reviewComments: { type: String, trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Update updatedAt on save
unlockRequestSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
unlockRequestSchema.index({ vessel: 1, status: 1 });
unlockRequestSchema.index({ requestedBy: 1 });
unlockRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model('UnlockRequest', unlockRequestSchema);
