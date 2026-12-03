const mongoose = require('mongoose');

const fleetSchema = new mongoose.Schema({
  country: { 
    type: String, 
    required: true,
    trim: true
  },
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Update updatedAt on save
fleetSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
fleetSchema.index({ client: 1, country: 1 });
fleetSchema.index({ isActive: 1 });

module.exports = mongoose.model('Fleet', fleetSchema);

