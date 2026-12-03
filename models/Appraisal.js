const mongoose = require('mongoose');

/**
 * F35 — Appraisals & Performance
 *
 * Shared Appraisal collection for all connected portals:
 * - Crewing Superintendent: Full access (create, assign, revise, countersign)
 * - Master / HOD: On-board initiator & evaluator (write, sign, submit)
 * - HR Director, MD Director, Crewing Manager, Senior Crewing Officer, Crewing Officer: Read-only strategic oversight
 *
 * All permitted portals read the SAME records. No local copies, no duplicated rows.
 */

const APPRAISAL_STATUSES = [
  'draft',
  'pending_evaluation',
  'submitted',
  'revision_requested',
  'countersigned',
  'cancelled',
];

const APPRAISAL_TYPES = [
  'Mid-Contract',
  'End-of-Contract',
  'Annual',
  'Special',
  'Routine',
  'Probation',
];

const appraisalSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      required: true,
      index: true,
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      required: true,
      index: true,
    },
    crewMemberName: {
      type: String,
      trim: true,
      default: '',
    },
    rank: {
      type: String,
      trim: true,
      default: '',
    },
    appraisalReference: {
      type: String,
      trim: true,
      index: true,
    },
    period: {
      type: String,
      required: true,
      trim: true,
    },
    appraisalType: {
      type: String,
      enum: APPRAISAL_TYPES,
      default: 'Routine',
    },
    status: {
      type: String,
      enum: APPRAISAL_STATUSES,
      default: 'draft',
      index: true,
    },
    // Performance Evaluation Scores (1.0 to 5.0 scale)
    scores: {
      technical: { type: Number, min: 1, max: 5, default: null },
      leadership: { type: Number, min: 1, max: 5, default: null },
      safety: { type: Number, min: 1, max: 5, default: null },
      teamwork: { type: Number, min: 1, max: 5, default: null },
      communication: { type: Number, min: 1, max: 5, default: null },
      overallScore: { type: Number, min: 1, max: 5, default: null },
    },
    // Form narrative
    strengths: {
      type: String,
      trim: true,
      default: '',
    },
    areasForImprovement: {
      type: String,
      trim: true,
      default: '',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    // Promotion & Training Recommendations
    recommendation: {
      recommendedForPromotion: {
        type: Boolean,
        default: false,
      },
      recommendedRank: {
        type: String,
        trim: true,
        default: '',
      },
      trainingRequired: [
        {
          type: String,
          trim: true,
        },
      ],
      reEmployRecommendation: {
        type: String,
        enum: ['Yes', 'No', 'With Reservations', ''],
        default: 'Yes',
      },
    },
    // Assignment details (Superintendent -> Vessel)
    assignedToRole: {
      type: String,
      trim: true,
      default: 'master',
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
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
    dueDate: {
      type: Date,
      default: null,
    },
    // Appraiser / Evaluator details (Master / HOD)
    appraiserRole: {
      type: String,
      trim: true,
      default: 'Master',
    },
    appraiserName: {
      type: String,
      trim: true,
      default: '',
    },
    appraiserSignature: {
      fileName: { type: String, default: '' },
      url: { type: String, default: '' },
      signedAt: { type: Date, default: null },
    },
    // Seafarer Acknowledgement (MLC 2006)
    crewAcknowledgement: {
      acknowledged: { type: Boolean, default: false },
      remarks: { type: String, default: '' },
      signatureUrl: { type: String, default: '' },
      acknowledgedAt: { type: Date, default: null },
    },
    // Submission details
    submittedAt: {
      type: Date,
      default: null,
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VesselUser',
    },
    submittedByName: {
      type: String,
      trim: true,
      default: '',
    },
    // Revision requests (if Superintendent asks vessel to modify)
    revisionRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    revisionRequestedAt: {
      type: Date,
      default: null,
    },
    revisionRequestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    revisionRequestedByName: {
      type: String,
      trim: true,
      default: '',
    },
    // Verification / Countersignature
    countersigned: {
      type: Boolean,
      default: false,
      index: true,
    },
    countersignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
    },
    countersignedByName: {
      type: String,
      trim: true,
      default: '',
    },
    countersignedAt: {
      type: Date,
      default: null,
    },
    countersignerRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    promotionDecision: {
      type: String,
      enum: ['endorsed', 'deferred', 'rejected', 'none'],
      default: 'none',
    },
    // Immutability & Locking
    isLocked: {
      type: Boolean,
      default: false,
      index: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    // Creator audit
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'creatorModel',
    },
    creatorModel: {
      type: String,
      enum: ['Staff', 'VesselUser', 'Client'],
      default: 'Staff',
    },
    createdByName: {
      type: String,
      trim: true,
      default: '',
    },
    createdByRole: {
      type: String,
      trim: true,
      default: '',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
    },
    updatedByName: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true }
);

// Compound indexes for performant querying
appraisalSchema.index({ client: 1, status: 1, createdAt: -1 });
appraisalSchema.index({ vessel: 1, status: 1 });
appraisalSchema.index({ crew: 1, status: 1 });
appraisalSchema.index({ client: 1, crew: 1, period: 1 });
appraisalSchema.index({ appraisalReference: 1, client: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Appraisal', appraisalSchema);
module.exports.APPRAISAL_STATUSES = APPRAISAL_STATUSES;
module.exports.APPRAISAL_TYPES = APPRAISAL_TYPES;
