const mongoose = require('mongoose');

const signerSchema = new mongoose.Schema(
  {
    crew: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew' },
    name: { type: String, trim: true },
    rank: { type: String, trim: true },
    nationality: { type: String, trim: true },
    notes: { type: String, trim: true },
  },
  { _id: false }
);

const crewChangeSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    referenceCode: {
      type: String,
      trim: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      required: true,
      index: true,
    },
    changeType: {
      type: String,
      enum: [
        'Planned Rotation',
        'Relief Rotation',
        'Emergency Replacement',
        'Contract Completion',
        'Medical Repatriation',
        'Medical',
        'Compassionate',
        'Performance',
        'Dry Dock',
        'Sign On',
        'Sign Off',
        'Transfer',
        'Other',
      ],
      default: 'Planned Rotation',
    },
    port: { type: String, trim: true },
    country: { type: String, trim: true, default: '' },
    agentId: { type: String, trim: true, default: '' },
    targetDate: { type: Date },
    reason: { type: String, trim: true },
    notes: { type: String, trim: true },
    handoverNotes: { type: String, trim: true },
    specialEquipmentTraining: { type: String, trim: true },
    priority: {
      type: String,
      enum: ['low', 'normal', 'high', 'urgent'],
      default: 'normal',
    },
    status: {
      type: String,
      enum: ['draft', 'pending_approval', 'approved', 'completed', 'rejected', 'cancelled'],
      default: 'draft',
      index: true,
    },
    onSigners: [signerSchema],
    offSigners: [signerSchema],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    createdByName: { type: String, trim: true },
    submittedAt: { type: Date },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    approvedAt: { type: Date },
    completedAt: { type: Date },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'VesselUser' },
    completedByName: { type: String, trim: true },
    approval: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
    },
    /**
     * STEP 30 — costs auto-roll into Budget → Crewing (no manual expense).
     */
    actualCostUSD: {
      type: Number,
      default: 0,
      min: 0,
    },
    travelCostUSD: {
      type: Number,
      default: 0,
      min: 0,
    },
    rejectedAt: { type: Date },
    rejectionReason: { type: String, trim: true },
  },
  { timestamps: true }
);

crewChangeSchema.index({ client: 1, status: 1, createdAt: -1 });
crewChangeSchema.index({ vessel: 1, status: 1 });
crewChangeSchema.index({ referenceCode: 1, client: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('CrewChange', crewChangeSchema);
