const mongoose = require('mongoose');

const LEAVE_TYPES = [
  'Annual Leave',
  'Vacation',
  'Compassionate',
  'Shore Leave',
  'Sick Leave',
  'Medical Leave',
  'Training Leave',
  'Study Leave',
  'Maternity',
  'Special Leave',
];

const LEAVE_STATUSES = ['pending', 'pending_approval', 'approved', 'rejected'];

const leaveRequestSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    referenceCode: { type: String, trim: true, index: true },
    crewMemberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      required: true,
      index: true,
    },
    crewName: { type: String, trim: true, default: '' },
    rank: { type: String, trim: true, default: '' },
    vessel: { type: mongoose.Schema.Types.ObjectId, ref: 'Vessel' },
    vesselName: { type: String, trim: true, default: '' },
    leaveType: { type: String, enum: LEAVE_TYPES, required: true },
    fromDate: { type: Date, required: true },
    toDate: { type: Date, required: true },
    days: { type: Number, default: 0 },
    reason: { type: String, trim: true, default: '' },
    businessKey: { type: String, trim: true, index: true },
    idempotencyKey: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: LEAVE_STATUSES,
      default: 'pending',
      index: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    createdByName: { type: String, trim: true, default: '' },
    verified: { type: Boolean, default: false },
    approval: { type: mongoose.Schema.Types.ObjectId, ref: 'Approval' },
    submittedAt: { type: Date },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    approvedByName: { type: String, trim: true, default: '' },
    approvedAt: { type: Date },
    rejectedAt: { type: Date },
    rejectionReason: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

leaveRequestSchema.index({ client: 1, status: 1, createdAt: -1 });
leaveRequestSchema.index({ client: 1, businessKey: 1, status: 1 });
leaveRequestSchema.index({ client: 1, idempotencyKey: 1 }, { sparse: true });

module.exports = mongoose.model('LeaveRequest', leaveRequestSchema);
module.exports.LEAVE_TYPES = LEAVE_TYPES;
module.exports.LEAVE_STATUSES = LEAVE_STATUSES;
