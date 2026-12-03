const mongoose = require('mongoose');

/**
 * FLOW F39 — MEDICAL, PROVISIONS & PHARMACY
 *
 * Endpoint     : /api/medical
 * Collection   : MedicalRecord
 * Phase        : 4
 * Record ID    : medicalId
 * Initiator    : Master (onboard) or Crewing Officer (pre-employment) / HR Director
 * Assigner     : Crewing Officer
 * Executor     : Master / clinic
 * Verifier     : HR Director
 * Approval     : None — confidential
 * Sees PENDING : Crewing Officer (expiry only)
 * Sees DONE    : HR Director, DPA, Master
 * Final State  : closed
 */

const MEDICAL_STATUSES = [
  'draft',
  'open',
  'pending',
  'approved',
  'completed',
  'closed',
  'cancelled',
];

const medicalHistorySchema = new mongoose.Schema(
  {
    action: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    actor: { type: String, default: '' },
    role: { type: String, default: '' },
    remarks: { type: String, default: '' },
  },
  { _id: false }
);

const pharmacyItemSchema = new mongoose.Schema(
  {
    medicineName: { type: String, trim: true, default: '' },
    dosage: { type: String, trim: true, default: '' },
    quantity: { type: Number, default: 1 },
    prescribedBy: { type: String, trim: true, default: '' },
    dispensedAt: { type: Date, default: Date.now },
    notes: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const provisionItemSchema = new mongoose.Schema(
  {
    itemName: { type: String, trim: true, default: '' },
    quantity: { type: Number, default: 1 },
    category: { type: String, trim: true, default: 'medical_supplies' },
    notes: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const signerRefSchema = new mongoose.Schema(
  {
    crew: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew', default: null },
    crewMemberId: { type: String, trim: true, default: '' },
    name: { type: String, trim: true, default: '' },
    rank: { type: String, trim: true, default: '' },
    assignment: { type: mongoose.Schema.Types.ObjectId, ref: 'CrewAssignment', default: null },
  },
  { _id: false }
);

const medicalRecordSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    medicalId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    crewMember: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    crewMemberId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    crewMemberName: {
      type: String,
      trim: true,
      default: '',
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    date: {
      type: Date,
      required: true,
    },
    complaint: {
      type: String,
      trim: true,
      default: '',
    },
    treatment: {
      type: String,
      trim: true,
      default: '',
    },
    fitForDuty: {
      type: mongoose.Schema.Types.Mixed,
      default: true,
    },
    restrictions: {
      type: String,
      trim: true,
      default: '',
    },
    examinationType: {
      type: String,
      trim: true,
      default: 'routine',
    },
    category: {
      type: String,
      trim: true,
      default: 'medical',
    },
    pharmacyItems: {
      type: [pharmacyItemSchema],
      default: [],
    },
    provisions: {
      type: [provisionItemSchema],
      default: [],
    },
    onSigners: {
      type: [signerRefSchema],
      default: [],
    },
    offSigners: {
      type: [signerRefSchema],
      default: [],
    },
    status: {
      type: String,
      enum: MEDICAL_STATUSES,
      default: 'open',
      index: true,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    verifiedByName: {
      type: String,
      trim: true,
      default: '',
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    completedByName: {
      type: String,
      trim: true,
      default: '',
    },
    completedAt: {
      type: Date,
      default: null,
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    closedByName: {
      type: String,
      trim: true,
      default: '',
    },
    closedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    createdByRole: {
      type: String,
      trim: true,
      default: '',
    },
    createdByName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    assignedToRole: {
      type: String,
      trim: true,
      default: '',
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    assignedByName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    submissionHash: {
      type: String,
      trim: true,
      index: true,
      default: '',
    },
    history: {
      type: [medicalHistorySchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

medicalRecordSchema.index({ client: 1, medicalId: 1 }, { unique: true });
medicalRecordSchema.index({ client: 1, crewMemberId: 1 });
medicalRecordSchema.index({ client: 1, status: 1 });
medicalRecordSchema.index({ client: 1, vessel: 1 });

module.exports = mongoose.model('MedicalRecord', medicalRecordSchema);

