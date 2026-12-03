const mongoose = require('mongoose');

/**
 * Lightweight crew contract used by the Crewing Officer portal's
 * "Crew Contracts" screen. The string-based `contractId` (e.g.
 * "SEA-2026-0451") is also the login credential a crew member enters
 * on the vessel-side "Login as Crew" modal.
 *
 * This intentionally uses string fields for `crewMember`, `vessel`, and
 * `rank` (unlike the heavier SeaContract model) so the frontend can
 * generate contracts without first resolving Crew/Vessel ObjectIds.
 */
const crewContractSchema = new mongoose.Schema({
  contractId: {
    type: String,
    required: true,
    trim: true,
    uppercase: true,
    index: true,
    unique: true,
  },
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true,
    index: true,
  },
  crewMember: { type: String, trim: true, default: '' },
  crewMemberFull: { type: String, trim: true, default: '' },
  rank: { type: String, trim: true, default: '' },
  vessel: { type: String, trim: true, default: '' },
  startDate: { type: Date, required: true },
  endDate: { type: Date, required: true },
  durationLabel: { type: String, trim: true, default: '' },
  durationFull: { type: String, trim: true, default: '' },
  contractType: { type: String, trim: true, default: 'SEA Contract (MLC 2006)' },
  status: {
    type: String,
    enum: ['Active', 'Upcoming', 'Pending Signature', 'Expiring', 'Expired'],
    default: 'Active',
    index: true,
  },
  basicWage: { type: Number, default: 0 },
  leavePay: { type: Number, default: 0 },
  fixedOvertime: { type: Number, default: 0 },
  cba: { type: String, trim: true, default: '' },
  allotment: { type: Number, default: 0 },
  insurance: { type: String, trim: true, default: '' },
  specialConditions: { type: String, trim: true, default: '' },
  sentForSignature: { type: Boolean, default: false },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    required: false,
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

crewContractSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

crewContractSchema.index({ client: 1, createdAt: -1 });

module.exports = mongoose.model('CrewContract', crewContractSchema);
