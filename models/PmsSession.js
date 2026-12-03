const mongoose = require('mongoose');

const pmsSessionSchema = new mongoose.Schema({
  sessionToken: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  contractId: { type: String, trim: true, uppercase: true, index: true },
  crewMember: { type: String, trim: true, default: '' },
  crewMemberFull: { type: String, trim: true, default: '' },
  rank: { type: String, trim: true, default: '', index: true },
  vessel: { type: String, trim: true, default: '', index: true },
  vesselId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    index: true,
  },
  loginType: {
    type: String,
    enum: ['pms_launch', 'crew_portal'],
    default: 'pms_launch',
  },
  status: {
    type: String,
    enum: ['online', 'offline'],
    default: 'online',
    index: true,
  },
  loginSuccess: { type: Boolean, default: true },
  failureReason: { type: String, default: null },
  loginAt: { type: Date, default: Date.now, index: true },
  logoutAt: { type: Date, default: null },
  lastActivityAt: { type: Date, default: Date.now, index: true },
  ipAddress: { type: String, default: null },
  userAgent: { type: String, default: null },
  contractStatus: { type: String, default: '' },
  contractStartDate: { type: Date, default: null },
  contractEndDate: { type: Date, default: null },
  activities: [
    {
      action: { type: String, trim: true, default: '' },
      label: { type: String, trim: true, default: '' },
      details: { type: String, trim: true, default: '' },
      at: { type: Date, default: Date.now },
    },
  ],
});

pmsSessionSchema.index({ vessel: 1, loginAt: -1 });
pmsSessionSchema.index({ vesselId: 1, status: 1, lastActivityAt: -1 });

module.exports = mongoose.model('PmsSession', pmsSessionSchema);
