const mongoose = require('mongoose');

const crewReportSchema = new mongoose.Schema({
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  reportType: {
    type: String,
    enum: ['Appraisal', 'Incident', 'Accident'],
    required: true
  },
  // Appraisal Report fields
  appraisal: {
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew'
    },
    appraisalDate: { type: Date },
    reportFile: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    remarks: { type: String, trim: true },
    appraiserSignature: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    crewAcknowledgementSignature: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    mlcComplianceSignature: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    detailedAppraisalForm: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  // Incident Report fields
  incident: {
    incidentDate: { type: Date },
    crewInvolved: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew'
    }],
    reportFile: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    supportingDocuments: [{
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    }],
    detailedIncidentForm: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  // Accident Report fields
  accident: {
    accidentDate: { type: Date },
    affectedCrew: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew'
    }],
    reportFile: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    },
    evidence: [{
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number },
      uploadedAt: { type: Date, default: Date.now }
    }],
    detailedIncidentForm: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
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
crewReportSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
crewReportSchema.index({ vessel: 1, reportType: 1 });
crewReportSchema.index({ isLocked: 1 });
crewReportSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CrewReport', crewReportSchema);
