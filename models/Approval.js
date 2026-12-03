const mongoose = require('mongoose');

const approvalStepSchema = new mongoose.Schema(
  {
    stepNumber: { type: Number, required: true },
    roleKey: {
      type: String,
      enum: [
        'crewing_superintendent',
        'crewing_manager',
        'crewing_coordinator',
        'crewing_officer',
        'senior_crewing_officer',
        'fleet_director',
        'hr_director',
        'md_director',
        'dpa',
        'other',
      ],
      required: true,
    },
    roleLabel: { type: String, trim: true },
    alternateRoleKeys: {
      type: [
        {
          type: String,
          enum: [
            'crewing_superintendent',
            'crewing_manager',
            'crewing_coordinator',
            'crewing_officer',
            'senior_crewing_officer',
            'fleet_director',
            'hr_director',
            'md_director',
            'dpa',
            'other',
          ],
        },
      ],
      default: undefined,
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'skipped'],
      default: 'pending',
    },
    actedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    actedByName: { type: String, trim: true },
    actedAt: { type: Date },
    comments: { type: String, trim: true },
  },
  { _id: false }
);

const approvalSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    referenceCode: {
      type: String,
      trim: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['crew_change', 'travel', 'contract', 'budget', 'document_verification', 'leave_request', 'payroll', 'other'],
      default: 'crew_change',
      index: true,
    },
    relatedType: {
      type: String,
      enum: ['crew_change', 'budget_expense', 'document_verification', 'travel', 'leave_request', 'payroll', 'other'],
      default: 'crew_change',
    },
    relatedModel: {
      type: String,
      enum: ['CrewChange', 'Expense', 'Certificate', 'CrewAssignment', 'Document', 'Travel', 'LeaveRequest', 'Payroll'],
      default: 'CrewChange',
    },
    relatedId: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'relatedModel',
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
    },
    title: { type: String, trim: true },
    description: { type: String, trim: true },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    requestedByName: { type: String, trim: true },
    priority: {
      type: String,
      enum: ['normal', 'high', 'urgent'],
      default: 'normal',
    },
    recommendedAction: {
      type: String,
      enum: ['approved', 'rejected', ''],
      default: '',
    },
    submittedAt: { type: Date },
    status: {
      type: String,
      enum: ['draft', 'pending', 'approved', 'rejected', 'cancelled'],
      default: 'draft',
      index: true,
    },
    currentStep: { type: Number, default: 1 },
    steps: [approvalStepSchema],
    completedAt: { type: Date },
  },
  { timestamps: true }
);

approvalSchema.index({ client: 1, status: 1, type: 1, createdAt: -1 });
approvalSchema.index({ client: 1, 'steps.roleKey': 1, status: 1 });

module.exports = mongoose.model('Approval', approvalSchema);
