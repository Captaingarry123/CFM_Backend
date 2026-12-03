const mongoose = require('mongoose');

/**
 * STEP 22 — Training & Competency (Phase 1)
 *
 * Single shared Training collection for every connected portal.
 * Register Training, Enrollment, Matrix, Schedule, Records,
 * Familiarization, and Competency all use the same records —
 * portals never get a copy.
 *
 *   GET  /api/training
 *   GET  /api/training?status=pending
 *   GET  /api/training?includeHistory=true
 *   POST /api/training
 */

const TRAINING_KINDS = [
  'record',
  'schedule',
  'enrollment',
  'familiarization',
  'assessment',
  'evaluation',
];

const TRAINING_STATUSES = [
  'pending',
  'scheduled',
  'enrolled',
  'completed',
  'overdue',
  'cancelled',
  'failed',
];

const trainingSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    trainingCode: {
      type: String,
      trim: true,
      index: true,
    },
    scheduleId: {
      type: String,
      trim: true,
      index: true,
      default: '',
    },
    kind: {
      type: String,
      enum: TRAINING_KINDS,
      default: 'record',
      index: true,
    },
    crewMember: {
      type: String,
      required: true,
      trim: true,
    },
    crewRank: {
      type: String,
      trim: true,
      default: '',
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    course: {
      type: String,
      trim: true,
      default: '',
    },
    trainingCategory: {
      type: String,
      trim: true,
      default: '',
    },
    provider: {
      type: String,
      trim: true,
      default: '',
    },
    institute: {
      type: String,
      trim: true,
      default: '',
    },
    location: {
      type: String,
      trim: true,
      default: '',
    },
    startDate: {
      type: Date,
      default: null,
      index: true,
    },
    completionDate: {
      type: Date,
      default: null,
    },
    expiryDate: {
      type: Date,
      default: null,
      index: true,
    },
    duration: {
      type: String,
      trim: true,
      default: '',
    },
    cost: {
      type: Number,
      default: null,
    },
    crewCount: {
      type: Number,
      default: 1,
    },
    certificateNumber: {
      type: String,
      trim: true,
      default: '',
    },
    result: {
      type: String,
      trim: true,
      default: '',
    },
    grade: {
      type: String,
      trim: true,
      default: '',
    },
    assessmentType: {
      type: String,
      trim: true,
      default: '',
    },
    competencyArea: {
      type: String,
      trim: true,
      default: '',
    },
    familiarizationType: {
      type: String,
      trim: true,
      default: '',
    },
    oilMajor: {
      type: String,
      trim: true,
      default: '',
    },
    assessedBy: {
      type: String,
      trim: true,
      default: '',
    },
    joinDate: {
      type: Date,
      default: null,
    },
    approvalRequired: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    sourceChannel: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: TRAINING_STATUSES,
      default: 'pending',
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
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
      index: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    updatedByName: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true, collection: 'trainings' }
);

trainingSchema.index({ client: 1, status: 1, createdAt: -1 });
trainingSchema.index({ client: 1, kind: 1, status: 1 });
trainingSchema.index({ client: 1, trainingCode: 1 });
trainingSchema.index({ client: 1, scheduleId: 1 });

module.exports = mongoose.model('Training', trainingSchema);
module.exports.TRAINING_KINDS = TRAINING_KINDS;
module.exports.TRAINING_STATUSES = TRAINING_STATUSES;
