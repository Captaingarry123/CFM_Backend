const mongoose = require('mongoose');

const OBJECTIVE_STATUSES = [
  'On Track',
  'Achieved',
  'Exceeding',
  'In Progress',
  'Early Stage',
  'Planned',
  'Not Started',
];

const objectiveSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    boardReport: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BoardReport',
      default: null,
    },
    planId: {
      type: String,
      trim: true,
      index: true,
      default: '',
    },
    title: {
      type: String,
      trim: true,
      required: true,
    },
    target: {
      type: String,
      trim: true,
      default: '',
    },
    progress: {
      type: mongoose.Schema.Types.Mixed,
      default: 0,
    },
    due: {
      type: String,
      trim: true,
      default: '',
    },
    owner: {
      type: String,
      trim: true,
      default: 'MD Director',
    },
    status: {
      type: String,
      enum: OBJECTIVE_STATUSES,
      default: 'On Track',
    },
  },
  { timestamps: true }
);

objectiveSchema.index({ client: 1, planId: 1 });

const Objective = mongoose.model('Objective', objectiveSchema);

module.exports = Objective;
module.exports.OBJECTIVE_STATUSES = OBJECTIVE_STATUSES;
