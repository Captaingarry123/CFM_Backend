const mongoose = require('mongoose');
const { EXPENSE_SCOPES } = require('../config/budget');

/**
 * STEP 30 — Budget, Cost & Expenses
 *
 * Shared Budget collection. Overview / Pending Invoices / Tracking / Variance
 * all read the same document. spentUSD is derived from approved Expense rows.
 */

const scopeAllocationSchema = new mongoose.Schema(
  {
    scope: {
      type: String,
      enum: EXPENSE_SCOPES,
      required: true,
    },
    allocatedUSD: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { _id: false }
);

const budgetSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    period: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    allocatedUSD: {
      type: Number,
      default: 0,
      min: 0,
    },
    /**
     * Per-client MD approval threshold. When unset, config/budget.js
     * (BUDGET_MD_THRESHOLD_USD) is used. Never hard-coded in routes.
     */
    mdApprovalThresholdUSD: {
      type: Number,
      default: null,
      min: 0,
    },
    scopes: {
      type: [scopeAllocationSchema],
      default: [],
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
  { timestamps: true, collection: 'budgets' }
);

budgetSchema.index({ client: 1, period: 1 }, { unique: true });

module.exports = mongoose.model('Budget', budgetSchema);
module.exports.EXPENSE_SCOPES = EXPENSE_SCOPES;
