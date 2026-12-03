const mongoose = require('mongoose');
const { EXPENSE_SCOPES } = require('../config/budget');

/**
 * STEP 30 — Budget, Cost & Expenses
 *
 * Shared Expense collection. Manual requests and auto-rolled crew-change /
 * travel costs live here. Only status=approved rows count toward spentUSD.
 */

const EXPENSE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'cancelled'];
const EXPENSE_SOURCES = ['manual', 'crew_change', 'travel'];

const expenseSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    budget: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Budget',
      default: null,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    expenseCode: {
      type: String,
      trim: true,
      index: true,
    },
    period: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    scope: {
      type: String,
      enum: EXPENSE_SCOPES,
      required: true,
      index: true,
    },
    amountUSD: {
      type: Number,
      required: true,
      min: 0,
    },
    category: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: EXPENSE_STATUSES,
      default: 'pending',
      index: true,
    },
    approval: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
      default: null,
      index: true,
    },
    sourceType: {
      type: String,
      enum: EXPENSE_SOURCES,
      default: 'manual',
      index: true,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    sourceField: {
      type: String,
      trim: true,
      default: '',
    },
    /**
     * Dedup key for auto-rolled costs (crew change actual / travel).
     * Same key is reused so the cost is never counted twice.
     */
    sourceKey: {
      type: String,
      trim: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
    },
    autoRolled: {
      type: Boolean,
      default: false,
      index: true,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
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
  },
  { timestamps: true, collection: 'expenses' }
);

expenseSchema.index({ client: 1, status: 1, period: 1, createdAt: -1 });
expenseSchema.index({ client: 1, scope: 1, status: 1 });
expenseSchema.index({ client: 1, vessel: 1, status: 1 });
expenseSchema.index({ client: 1, expenseCode: 1 });
expenseSchema.index({ sourceKey: 1 }, { unique: true, sparse: true });
expenseSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Expense', expenseSchema);
module.exports.EXPENSE_STATUSES = EXPENSE_STATUSES;
module.exports.EXPENSE_SOURCES = EXPENSE_SOURCES;
module.exports.EXPENSE_SCOPES = EXPENSE_SCOPES;
