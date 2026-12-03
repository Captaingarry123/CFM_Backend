const mongoose = require('mongoose');

const clientRequestSchema = new mongoose.Schema({
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true
  },
  crew: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Crew',
    required: true
  },
  requestType: {
    type: String,
    required: true,
    enum: ['Shortlist', 'Booking Request', 'Interview Request', 'Hold Candidate', 'More Information']
  },
  message: {
    type: String,
    maxlength: 1000
  },
  urgency: {
    type: String,
    enum: ['normal', 'urgent', 'asap'],
    default: 'normal'
  },
  status: {
    type: String,
    enum: [
      'pending',           // Initial request (shortlist/booking)
      'approved_to_view',   // Admin approved to view documents
      'hold',              // Client put on hold
      'interview_scheduled', // Interview meeting scheduled
      'hired',             // Client hired the candidate
      'contract_requested', // Admin requested contract upload
      'contract_uploaded',  // Client uploaded contract
      'onboarded',         // Successfully onboarded with flight ticket
      'rejected',          // Request rejected
      'completed'          // Legacy status
    ],
    default: 'pending'
  },
  adminResponse: {
    type: String,
    maxlength: 1000
  },
  requestedAt: {
    type: Date,
    default: Date.now
  },
  respondedAt: {
    type: Date
  },
  followUps: [{
    message: {
      type: String,
      required: true
    },
    sentBy: {
      type: String,
      enum: ['client', 'admin'],
      required: true
    },
    sentAt: {
      type: Date,
      default: Date.now
    }
  }],
  contractDocument: {
    name: { type: String },
    url: { type: String }, // Optional, kept for backward compatibility
    data: { type: Buffer }, // Store file data in database
    mimetype: { type: String }, // Store MIME type
    size: { type: Number }, // Store file size in bytes
    uploadedAt: { type: Date },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client'
    },
    crewId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew'
    }
  },
  contractUploadRequested: {
    type: Boolean,
    default: false
  },
  contractUploadRequestedAt: {
    type: Date
  },
  contractUploadRequestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Admin'
  },
  // Vessel assignment request (admin requests client to assign vessel)
  vesselAssignmentRequested: {
    type: Boolean,
    default: false
  },
  vesselAssignmentRequestedAt: {
    type: Date
  },
  vesselAssignmentRequestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Admin'
  },
  // Interview scheduling
  interviewScheduled: {
    type: Boolean,
    default: false
  },
  interviewDate: {
    type: Date
  },
  meetingLink: {
    type: String,
    maxlength: 500
  },
  meetingPlatform: {
    type: String,
    enum: ['Google Meet', 'Microsoft Teams', 'Zoom', 'Other']
  },
  meetingNotes: {
    type: String,
    maxlength: 1000
  },
  // Flight ticket information
  flightTicket: {
    ticketNumber: { type: String },
    airline: { type: String },
    departureDate: { type: Date },
    departureTime: { type: String },
    arrivalDate: { type: Date },
    arrivalTime: { type: String },
    departureAirport: { type: String },
    arrivalAirport: { type: String },
    documentUrl: { type: String },
    uploadedAt: { type: Date },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin'
    }
  },
  // Onboarding status
  onboardedAt: {
    type: Date
  },
  onboardedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Admin'
  },
  // Vessel assignment (after onboarding)
  vesselAssigned: {
    type: Boolean,
    default: false
  },
  assignedVessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel'
  },
  assignedVesselName: {
    type: String
  },
  assignedAt: {
    type: Date
  },
  assignedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client'
  },
  joiningDate: {
    type: Date
  },
  joiningPort: {
    type: String
  },
  joiningLocation: {
    type: String
  }
});

// Index for better query performance
clientRequestSchema.index({ client: 1, requestedAt: -1 });
clientRequestSchema.index({ crew: 1, requestedAt: -1 });
clientRequestSchema.index({ status: 1, requestedAt: -1 });

module.exports = mongoose.model('ClientRequest', clientRequestSchema);