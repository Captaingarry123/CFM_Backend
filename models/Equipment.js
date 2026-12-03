const mongoose = require('mongoose');

const equipmentSchema = new mongoose.Schema(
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
    name: {
      type: String,
      required: true,
      trim: true,
    },
    equipmentCode: {
      type: String,
      trim: true,
      default: '',
    },
    category: {
      type: String,
      trim: true,
      default: 'Machinery',
    },
    maker: {
      type: String,
      default: '',
    },
    model: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: ['Operational', 'Maintenance Due', 'Defective', 'Under Overhaul'],
      default: 'Operational',
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('Equipment', equipmentSchema);
