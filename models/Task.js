const mongoose = require('mongoose');

/**
 * STEP 33 — Tasks & Delegation
 *
 * Shared Task collection. Every connected portal (MD, Fleet Director,
 * Crew Manager, Crew Superintendent, Senior Officer, Officer, Coordinator)
 * reads the same records. Create / assign / progress / complete mutate this
 * document — portals never keep a separate copy.
 *
 *   GET  /api/tasks
 *   GET  /api/tasks?status=active
 *   GET  /api/tasks?status=completed&includeHistory=true
 *   POST /api/tasks
 *   PUT  /api/tasks
 */

const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent', 'critical'];
/** open → in_progress → completed, with server-set overdue. `active` remains for older rows. */
const TASK_STATUSES = ['open', 'active', 'in_progress', 'overdue', 'completed'];

const taskSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    taskCode: {
      type: String,
      trim: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    priority: {
      type: String,
      enum: TASK_PRIORITIES,
      default: 'normal',
      index: true,
    },
    category: {
      type: String,
      trim: true,
      default: '',
    },
    assignedToRole: {
      type: String,
      trim: true,
      index: true,
    },
    assignedToName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedToUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
      index: true,
    },
    role: {
      type: String,
      trim: true,
      default: '',
    },
    dueDate: {
      type: Date,
      default: null,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
    },
    relatedCrewMember: {
      type: String,
      trim: true,
      default: '',
    },
    estimatedEffort: {
      type: String,
      trim: true,
      default: '',
    },
    expectedDeliverable: {
      type: String,
      trim: true,
      default: '',
    },
    dependencies: {
      type: String,
      trim: true,
      default: '',
    },
    notifyAssignee: {
      type: String,
      trim: true,
      default: '',
    },
    ccTo: {
      type: String,
      trim: true,
      default: '',
    },
    recurring: {
      type: String,
      trim: true,
      default: '',
    },
    entityType: {
      type: String,
      trim: true,
      default: '',
    },
    entityId: {
      type: String,
      trim: true,
      default: '',
    },
    progress: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    status: {
      type: String,
      enum: TASK_STATUSES,
      default: 'open',
      index: true,
    },
    progressStatus: {
      type: String,
      trim: true,
      default: '',
    },
    progressNotes: {
      type: String,
      trim: true,
      default: '',
    },
    completionNotes: {
      type: String,
      trim: true,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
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
    completedAt: {
      type: Date,
      default: null,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    assignedByName: {
      type: String,
      trim: true,
      default: '',
    },
    assignedByRole: {
      type: String,
      trim: true,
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
    verifiedAt: {
      type: Date,
      default: null,
    },
    escalatedAt: {
      type: Date,
      default: null,
    },
    escalatedToRole: {
      type: String,
      trim: true,
      default: '',
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    submissionFingerprint: {
      type: String,
      trim: true,
      default: undefined,
    },
  },
  { timestamps: true, collection: 'tasks' }
);

taskSchema.index({ client: 1, status: 1, createdAt: -1 });
taskSchema.index({ client: 1, assignedToRole: 1, status: 1 });
taskSchema.index({ client: 1, createdByRole: 1, createdAt: -1 });
taskSchema.index(
  { client: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
taskSchema.index(
  { client: 1, submissionFingerprint: 1 },
  { unique: true, partialFilterExpression: { submissionFingerprint: { $type: 'string' } } }
);

module.exports = mongoose.model('Task', taskSchema);
module.exports.TASK_PRIORITIES = TASK_PRIORITIES;
module.exports.TASK_STATUSES = TASK_STATUSES;
