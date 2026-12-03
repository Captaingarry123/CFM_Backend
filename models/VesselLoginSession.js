const mongoose = require('mongoose');

const vesselLoginSessionSchema = new mongoose.Schema({
  vesselUser: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'VesselUser',
    required: true,
    index: true
  },
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true,
    index: true
  },
  isActive: { type: Boolean, default: true },
  lastLogin: { type: Date, default: Date.now },
  lastActivity: { type: Date, default: Date.now },
  location: {
    latitude: { type: Number },
    longitude: { type: Number },
    place: { type: String, default: null },
    lastUpdated: { type: Date }
  },
  userAgent: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

vesselLoginSessionSchema.index({ isActive: 1, 'location.lastUpdated': 1 });
vesselLoginSessionSchema.index({ vessel: 1, isActive: 1 });

module.exports = mongoose.model('VesselLoginSession', vesselLoginSessionSchema);
