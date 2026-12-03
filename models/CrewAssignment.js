const mongoose = require('mongoose');

/**
 * Assignment collection (CrewAssignment).
 * STEP 21 — Contracts, Rotation & Planner share these records across portals.
 * Do not copy into portal-specific collections.
 */

const ASSIGNMENT_TYPES = ['joining', 'swap', 'contract', 'rotation'];
const ASSIGNMENT_STATUSES = ['Active', 'On Leave', 'Swapped', 'Pending Joining', 'Completed'];

const crewAssignmentSchema = new mongoose.Schema({
  crew: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Crew',
    required: false,
    default: null,
  },
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: false,
    default: null,
  },
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true
  },
  assignmentType: {
    type: String,
    enum: ASSIGNMENT_TYPES,
    required: true,
    default: 'joining',
  },
  // For joining assignments
  joiningDate: {
    type: Date,
    required: true
  },
  joiningPort: {
    type: String,
    trim: true
  },
  joiningLocation: {
    type: String,
    trim: true
  },
  joiningTime: {
    type: String,
    trim: true
  },
  joiningNotes: {
    type: String,
    trim: true
  },
  // For swap assignments
  previousVessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel'
  },
  swapReason: {
    type: String,
    trim: true
  },
  effectiveDate: {
    type: Date
  },
  // Status tracking
  status: {
    type: String,
    enum: ASSIGNMENT_STATUSES,
    default: 'Active'
  },
  // Reliever and work management
  relieverName: {
    type: String,
    trim: true
  },
  relieverCrew: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Crew'
  },
  workExtended: {
    type: Boolean,
    default: false
  },
  workExtendedDate: {
    type: Date
  },
  actualSignOn: {
    type: Date,
    default: null,
  },
  actualSignOff: {
    type: Date,
    default: null,
  },
  signOffDate: {
    type: Date
  },
  signOffReason: {
    type: String,
    enum: ['Leave', 'Vacation', 'Contract Completed', 'Terminated from Work', 'Medical Leave', 'Others'],
    trim: true
  },
  signOffNote: {
    type: String,
    trim: true
  },
  // Promotion fields
  promotionDate: {
    type: Date
  },
  promotionExtraSalary: {
    type: Number,
    default: 0,
    min: 0
  },
  promotedRank: {
    type: String,
    trim: true
  },
  // Reference to previous assignment (for swaps)
  previousAssignment: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'CrewAssignment'
  },
  seaContract: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SeaContract'
  },

  /**
   * STEP 21 — denormalized planner / contract fields.
   * Employment Contracts, Rotation Overview, and Gantt Planner all read these.
   */
  rank: { type: String, trim: true, default: '' },
  crewMember: { type: String, trim: true, default: '' },
  vesselName: { type: String, trim: true, default: '' },
  expectedSignOffDate: { type: Date, default: null, index: true },
  contractReference: { type: String, trim: true, default: '', index: true },
  contractType: { type: String, trim: true, default: '' },
  durationLabel: { type: String, trim: true, default: '' },
  durationFull: { type: String, trim: true, default: '' },
  crewingOfficer: { type: String, trim: true, default: '' },
  crewingOfficerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    default: null,
  },
  accommodation: { type: String, trim: true, default: '' },
  isTemplate: { type: Boolean, default: false, index: true },
  templateName: { type: String, trim: true, default: '' },
  notes: { type: String, trim: true, default: '' },
  interventionType: { type: String, trim: true, default: '' },
  interventionLog: { type: String, trim: true, default: '' },
  gapType: { type: String, trim: true, default: '' },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    default: null,
  },
  createdByName: { type: String, trim: true, default: '' },
  createdByRole: { type: String, trim: true, default: '' },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    default: null,
  },
  updatedByName: { type: String, trim: true, default: '' },

  /** F06 — contract / rotation workflow */
  verificationStatus: {
    type: String,
    enum: ['draft', 'proposed', 'pending_approval', 'approved', 'rejected', 'completed'],
    default: 'proposed',
    index: true,
  },
  approvalId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Approval',
    default: null,
  },
  verified: { type: Boolean, default: false },
  submittedAt: { type: Date, default: null },
  verifiedAt: { type: Date, default: null },
  verifiedByName: { type: String, trim: true, default: '' },
  wageUSD: { type: Number, default: null, min: 0 },
  contractMonths: { type: Number, default: null, min: 0 },
  signOnPort: { type: String, trim: true, default: '' },

  // Timestamps
  assignedAt: {
    type: Date,
    default: Date.now
  },
  completedAt: {
    type: Date
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Update updatedAt on save
crewAssignmentSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
crewAssignmentSchema.index({ crew: 1, status: 1 });
crewAssignmentSchema.index({ vessel: 1, status: 1 });
crewAssignmentSchema.index({ client: 1, status: 1 });
crewAssignmentSchema.index({ assignmentType: 1 });
crewAssignmentSchema.index({ joiningDate: 1 });
crewAssignmentSchema.index({ createdAt: -1 });
crewAssignmentSchema.index({ client: 1, expectedSignOffDate: 1 });

module.exports = mongoose.model('CrewAssignment', crewAssignmentSchema);
module.exports.ASSIGNMENT_TYPES = ASSIGNMENT_TYPES;
module.exports.ASSIGNMENT_STATUSES = ASSIGNMENT_STATUSES;
