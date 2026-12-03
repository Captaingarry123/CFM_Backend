const mongoose = require('mongoose');

const provisionsListSchema = new mongoose.Schema({
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  month: {
    type: Number,
    required: true,
    min: 1,
    max: 12
  },
  year: {
    type: Number,
    required: true
  },
  items: [{
    item: { type: String, required: true, trim: true },
    openingQuantity: { type: Number, required: true, min: 0 },
    usedQuantity: { type: Number, required: true, min: 0 },
    balance: { type: Number, required: true }, // Auto-calculated: openingQuantity - usedQuantity (can be negative indicating shortage)
    orderedQuantity: { type: Number, default: 0, min: 0 },
    remarks: { type: String, trim: true }
  }],
  isLocked: { type: Boolean, default: false },
  lockedAt: { type: Date },
  submissionPeriod: {
    startDate: { type: Date },
    endDate: { type: Date }
  },
  submittedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'VesselUser',
    required: true
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Auto-calculate balance before saving
provisionsListSchema.pre('save', function(next) {
  if (this.items && this.items.length > 0) {
    this.items.forEach(item => {
      item.balance = item.openingQuantity - item.usedQuantity;
    });
  }
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
provisionsListSchema.index({ vessel: 1, month: 1, year: 1 });
provisionsListSchema.index({ isLocked: 1 });

module.exports = mongoose.model('ProvisionsList', provisionsListSchema);
