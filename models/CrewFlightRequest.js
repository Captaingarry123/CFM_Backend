const mongoose = require('mongoose');

const crewFlightRequestSchema = new mongoose.Schema({
  // Request Information
  crewName: { type: String, required: true },
  passportNumber: { type: String, required: true },
  passportExpiryDate: { type: Date, required: true },
  
  // Flight Details
  departureFrom: { type: String, required: true },
  destinationTo: { type: String, required: true },
  departureDate: { type: Date, required: true },
  fareType: { 
    type: String, 
    required: true,
    enum: ['seafarer', 'standard']
  },
  additionalNotes: { type: String },
  
  // Request Metadata
  requestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    refPath: 'requestedByModel',
    required: true
  },
  requestedByModel: {
    type: String,
    required: true,
    enum: ['Admin', 'Client']
  },
  requestedByName: { type: String }, // Store name for easier display
  
  // Status Tracking
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'booking_under_processing', 'booked', 'completed'],
    default: 'pending'
  },
  
  // Link to crew assignment (for sign-off crew)
  crewAssignment: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'CrewAssignment'
  },
  crewId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Crew'
  },
  
  // Ticket Information
  ticket: {
    name: { type: String },
    data: { type: Buffer, select: false }, // Store file data in database, not selected by default
    mimetype: { type: String },
    size: { type: Number },
    url: { type: String }, // Keep for backward compatibility with old records
    uploadedAt: { type: Date },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin'
    }
  },
  
  // Admin Actions
  adminNotes: { type: String },
  approvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Admin'
  },
  approvedAt: { type: Date },
  
  // Timestamps
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Update updatedAt on save
crewFlightRequestSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('CrewFlightRequest', crewFlightRequestSchema);

