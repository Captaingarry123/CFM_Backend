const mongoose = require('mongoose');

/**
 * Phase 2 — Recruitment & Talent
 * Candidate pipeline stages (spec):
 *   applied → screening → interview → offer → accepted
 *   + rejected, pooled
 *
 * On accept: candidate is archived and a CrewMember (Crew) is created.
 * Do not keep the same person active in both collections.
 */

const CANDIDATE_STAGES = [
  'applied',
  'screening',
  'interview',
  'offer',
  'accepted',
  'rejected',
  'pooled',
];

const INTERVIEW_MODES = ['online', 'in_person', 'phone', 'other'];
const INTERVIEW_OUTCOMES = ['pass', 'fail', 'hold', 'accepted', 'rejected'];

const interviewSchema = new mongoose.Schema(
  {
    scheduledAt: { type: Date },
    interviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    interviewerName: { type: String, trim: true, default: '' },
    mode: {
      type: String,
      enum: INTERVIEW_MODES,
      default: 'online',
    },
    outcome: {
      type: String,
      enum: INTERVIEW_OUTCOMES,
      default: undefined,
    },
    notes: { type: String, trim: true, default: '' },
    /** Staff who recorded the outcome — must be the assigned interviewer */
    actedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    actedByName: { type: String, trim: true, default: '' },
    outcomeAt: { type: Date },
  },
  { _id: false }
);

const candidateSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    candidateId: {
      type: String,
      trim: true,
      index: true,
    },
    firstName: { type: String, trim: true, default: '' },
    lastName: { type: String, trim: true, default: '' },
    fullName: { type: String, trim: true, required: true },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
      index: true,
    },
    phone: { type: String, trim: true, default: '' },
    phoneCountryCode: { type: String, trim: true, default: '' },
    rank: { type: String, trim: true, default: '' },
    nationality: { type: String, trim: true, default: '' },
    dateOfBirth: { type: Date },
    availabilityDate: { type: Date },
    source: { type: String, trim: true, default: '' },
    cvDocumentId: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      index: true,
    },
    vesselType: { type: String, trim: true, default: '' },
    passportNo: { type: String, trim: true, default: '' },
    seamanBookNo: { type: String, trim: true, default: '' },

    status: {
      type: String,
      trim: true,
      default: 'applied',
    },
    verified: {
      type: Boolean,
      default: false,
    },

    stage: {
      type: String,
      enum: CANDIDATE_STAGES,
      default: 'applied',
      index: true,
    },

    /**
     * true after acceptance — candidate no longer active in recruitment pipeline.
     * Spec: do not keep active in Candidate + CrewMember simultaneously.
     */
    archived: {
      type: Boolean,
      default: false,
      index: true,
    },
    archivedAt: { type: Date },
    crewMemberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
    },

    rejectionReason: { type: String, trim: true, default: '' },
    rejectedAt: { type: Date },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    rejectedByName: { type: String, trim: true, default: '' },
    rejectedAtStage: { type: String, trim: true, default: '' },

    interview: {
      type: interviewSchema,
      default: () => ({}),
    },

    screeningNotes: { type: String, trim: true, default: '' },
    screenedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    screenedAt: { type: Date },

    /** Full Candidate Screening Evaluation Form (Officer portal) */
    screening: {
      positionApplied: { type: String, trim: true, default: '' },
      cocValid: { type: String, trim: true, default: '' },
      stcwCertificates: { type: String, trim: true, default: '' },
      medicalCertificate: { type: String, trim: true, default: '' },
      flagStateEndorsement: { type: String, trim: true, default: '' },
      passportValidity: { type: String, trim: true, default: '' },
      seaExperienceYears: { type: Number, default: null },
      vesselTypeMatch: { type: String, trim: true, default: '' },
      rankExperience: { type: String, trim: true, default: '' },
      oilMajorEligibility: { type: String, trim: true, default: '' },
      englishProficiency: { type: String, trim: true, default: '' },
      overallRating: { type: String, trim: true, default: '' },
      screeningDecision: { type: String, trim: true, default: '' },
      coRemarks: { type: String, trim: true, default: '' },
      savedAt: { type: Date },
      savedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
      savedByName: { type: String, trim: true, default: '' },
    },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
  },
  { timestamps: true }
);

candidateSchema.index({ client: 1, stage: 1, archived: 1, createdAt: -1 });
candidateSchema.index({ client: 1, email: 1 });
candidateSchema.index({ client: 1, archived: 1, stage: 1 });
candidateSchema.index({ client: 1, 'interview.scheduledAt': 1 });

module.exports = mongoose.model('Candidate', candidateSchema);
module.exports.CANDIDATE_STAGES = CANDIDATE_STAGES;
module.exports.INTERVIEW_MODES = INTERVIEW_MODES;
module.exports.INTERVIEW_OUTCOMES = INTERVIEW_OUTCOMES;
