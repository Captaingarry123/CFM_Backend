const mongoose = require('mongoose');

/**
 * STEP 9 — Onboarding & Joining Formalities
 *
 * Domain links:
 *   CrewMember → CrewChange → Required Documents → Checklist
 *
 * Write: Crewing Coordinator, Officer, HR Director
 * Read:  + Crew Superintendent, Master
 *
 * Served by /api/onboarding (single view / base endpoint).
 */

const ONBOARDING_STATUSES = [
  'not_started',
  'pending',
  'in_progress',
  'pending_verification',
  'completed',
  'cancelled',
];

const ONBOARDING_DIRECTIONS = ['JOINING', 'LEAVING'];

const PENDING_ONBOARDING_STATUSES = [
  'not_started',
  'pending',
  'in_progress',
  'pending_verification',
];

const requiredDocumentSchema = new mongoose.Schema(
  {
    key: { type: String, trim: true, required: true },
    label: { type: String, trim: true, required: true },
    required: { type: Boolean, default: true },
    status: {
      type: String,
      enum: ['missing', 'uploaded', 'verified'],
      default: 'missing',
    },
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null },
    fileName: { type: String, trim: true, default: '' },
    fileUrl: { type: String, trim: true, default: '' },
    verifiedAt: { type: Date },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    verifiedByName: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
  },
  { _id: true }
);

const onboardingSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      required: true,
      index: true,
    },
    crewName: { type: String, trim: true, default: '' },
    crewRank: { type: String, trim: true, default: '' },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    vesselName: { type: String, trim: true, default: '' },
    crewChange: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CrewChange',
      default: null,
      index: true,
    },
    direction: {
      type: String,
      enum: ONBOARDING_DIRECTIONS,
      default: 'JOINING',
      index: true,
    },
    joinDate: { type: Date },
    port: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ONBOARDING_STATUSES,
      default: 'not_started',
      index: true,
    },
    officerVerified: { type: Boolean, default: false },
    officerVerifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    officerVerifiedByName: { type: String, trim: true, default: '' },
    officerVerifiedAt: { type: Date },
    arrivalConfirmed: { type: Boolean, default: false },
    arrivalConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'VesselUser', default: null },
    arrivalConfirmedByName: { type: String, trim: true, default: '' },
    arrivalConfirmedAt: { type: Date },
    departureConfirmed: { type: Boolean, default: false },
    departureConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'VesselUser', default: null },
    departureConfirmedByName: { type: String, trim: true, default: '' },
    departureConfirmedAt: { type: Date },
    notes: { type: String, trim: true, default: '' },

    /** Required documents for joining (metadata; may reference Document) */
    documents: {
      type: [requiredDocumentSchema],
      default: [],
    },

    /** Checklist collection ref */
    checklist: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Checklist',
      default: null,
    },

    completedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    createdByName: { type: String, trim: true, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    updatedByName: { type: String, trim: true, default: '' },
    /** Last actor who saved / completed checklist items */
    actedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    actedByName: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

/** One active onboarding per crew member, crew change, and direction */
onboardingSchema.index(
  { client: 1, crew: 1, crewChange: 1, direction: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: PENDING_ONBOARDING_STATUSES },
    },
  }
);

module.exports = mongoose.model('Onboarding', onboardingSchema);
module.exports.ONBOARDING_STATUSES = ONBOARDING_STATUSES;
module.exports.ONBOARDING_DIRECTIONS = ONBOARDING_DIRECTIONS;
module.exports.PENDING_ONBOARDING_STATUSES = PENDING_ONBOARDING_STATUSES;
