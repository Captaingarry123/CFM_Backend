const mongoose = require('mongoose');

const defectSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    defectId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      required: true,
      index: true,
    },
    vesselName: {
      type: String,
      default: '',
      trim: true,
    },
    title: {
      type: String,
      default: '',
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    equipment: {
      type: String,
      default: '',
      trim: true,
    },
    equipmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Equipment',
      default: null,
    },
    severity: {
      type: String,
      enum: ['Low', 'Medium', 'High', 'Critical'],
      default: 'Medium',
    },
    category: {
      type: String,
      default: 'Dry Dock',
      trim: true,
    },
    status: {
      type: String,
      enum: ['open', 'pending', 'in_progress', 'completed', 'closed', 'verified'],
      default: 'open',
      index: true,
    },
    crewImpact: {
      type: Boolean,
      default: true,
    },
    dryDockRelated: {
      type: Boolean,
      default: true,
    },
    targetCompletionDate: {
      type: Date,
      default: null,
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    assignedToName: {
      type: String,
      default: '',
    },
    assignedRole: {
      type: String,
      default: 'tech_officer',
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    assignedByName: {
      type: String,
      default: '',
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    verifiedByName: {
      type: String,
      default: '',
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    verificationNotes: {
      type: String,
      default: '',
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    closedByName: {
      type: String,
      default: '',
    },
    closedAt: {
      type: Date,
      default: null,
    },
    closedNotes: {
      type: String,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    createdByName: {
      type: String,
      default: '',
    },
    createdByRole: {
      type: String,
      default: '',
    },
    idempotencyKey: {
      type: String,
      default: '',
      index: true,
    },
    notes: [
      {
        author: String,
        authorRole: String,
        text: String,
        date: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
  }
);

defectSchema.index({ client: 1, defectId: 1 }, { unique: true });
defectSchema.index({ client: 1, vessel: 1, status: 1 });

module.exports = mongoose.model('Defect', defectSchema);
