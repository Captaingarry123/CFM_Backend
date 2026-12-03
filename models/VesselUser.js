const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const vesselUserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  fullName: { type: String, required: true },
  role: {
    type: String,
    enum: ['Vessel Master', 'Vessel Admin', 'Crew'],
    required: true
  },
  crewRef: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew' },
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  isActive: { type: Boolean, default: true },
  lastLogin: { type: Date },
  profileImageUrl: { type: String, default: null },
  profileImageData: { type: Buffer, select: false },
  profileImageMimeType: { type: String, default: null },
  profileImageS3Key: { type: String, default: null },
  profileBannerUrl: { type: String, default: null },
  profileBannerData: { type: Buffer, select: false },
  profileBannerMimeType: { type: String, default: null },
  profileBannerS3Key: { type: String, default: null },
  location: {
    latitude: { type: Number },
    longitude: { type: Number },
    place: { type: String, default: null },
    lastUpdated: { type: Date }
  },
  createdAt: { type: Date, default: Date.now }
});

// Hash password before saving
vesselUserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();

  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
vesselUserSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('VesselUser', vesselUserSchema);
