const mongoose = require('mongoose');
const {
  GRIEVANCE_STATUSES,
  GRIEVANCE_STAGES,
  RECORD_TYPES,
  SEVERITIES,
  CATEGORIES,
} = require('../config/grievance');

const historyEntrySchema = new mongoose.Schema(
  {
    action: { type: String, required: true, trim: true },
    notes: { type: String, trim: true, default: '' },
    actedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    actedByName: { type: String, trim: true, default: '' },
    actedByRole: { type: String, trim: true, default: '' },
    meta: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false, timestamps: { createdAt: true, updatedAt: false } }
);

const disciplinarySchema = new mongoose.Schema(
  {
    offence: { type: String, trim: true, default: '' },
    proposedAction: { type: String, trim: true, default: '' },
    cmDecision: { type: String, trim: true, default: '' },
    warningType: { type: String, trim: true, default: '' },
    blacklistPermanent: { type: Boolean, default: false },
    appealOutcome: { type: String, trim: true, default: '' },
    pendingCmDecision: { type: Boolean, default: false },
  },
  { _id: false }
);

const grievanceSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    grievanceCode: { type: String, trim: true, index: true },
    recordType: {
      type: String,
      enum: RECORD_TYPES,
      default: 'grievance',
      index: true,
    },
    status: {
      type: String,
      enum: GRIEVANCE_STATUSES,
      default: 'open',
      index: true,
    },
    stage: {
      type: String,
      enum: GRIEVANCE_STAGES,
      default: 'filed',
      index: true,
    },
    category: {
      type: String,
      enum: CATEGORIES,
      required: true,
      index: true,
    },
    mlcCategory: { type: Boolean, default: false, index: true },
    severity: {
      type: String,
      enum: SEVERITIES,
      default: 'medium',
      index: true,
    },
    description: { type: String, required: true, trim: true },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    crewName: { type: String, trim: true, default: '' },
    anonymous: { type: Boolean, default: false, index: true },
    reporterStaffId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reporterName: { type: String, trim: true, default: '' },
    incidentDate: { type: Date, default: null },
    receivedDate: { type: Date, default: () => new Date() },
    initialResponse: { type: String, trim: true, default: '' },
    escalationTargetRole: { type: String, trim: true, default: '' },
    targetResolutionDate: { type: Date, default: null },
    assignedInvestigatorName: { type: String, trim: true, default: '' },
    assignedInvestigatorStaffId: { type: mongoose.Schema.Types.ObjectId, default: null },
    coPriority: { type: String, trim: true, default: '' },
    coAction: { type: String, trim: true, default: '' },
    coReviewNotes: { type: String, trim: true, default: '' },
    resolutionNotes: { type: String, trim: true, default: '' },
    closureNotes: { type: String, trim: true, default: '' },
    dpaVerified: { type: Boolean, default: false },
    dpaVerifiedAt: { type: Date, default: null },
    dpaVerifiedByName: { type: String, trim: true, default: '' },
    disciplinary: { type: disciplinarySchema, default: () => ({}) },
    evidenceRefs: [{ type: String, trim: true }],
    idempotencyKey: { type: String, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    createdByName: { type: String, trim: true, default: '' },
    createdByRole: { type: String, trim: true, default: '' },
    history: { type: [historyEntrySchema], default: [] },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'grievances' }
);

grievanceSchema.index({ client: 1, status: 1, createdAt: -1 });
grievanceSchema.index({ client: 1, recordType: 1, status: 1 });
grievanceSchema.index({ client: 1, vessel: 1, status: 1 });
grievanceSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Grievance', grievanceSchema);
module.exports.GRIEVANCE_STATUSES = GRIEVANCE_STATUSES;
