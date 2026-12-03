const mongoose = require('mongoose');

const emissionSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    emissionId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      required: true,
      index: true,
    },
    vesselName: {
      type: String,
      default: '',
      trim: true,
    },
    reportingPeriod: {
      type: String,
      default: '2026-Q1',
      trim: true,
    },
    reportingYear: {
      type: Number,
      default: 2026,
    },
    ciiRating: {
      type: String,
      enum: ['A', 'B', 'C', 'D', 'E'],
      default: 'B',
    },
    ciiScore: {
      type: Number,
      default: 3.42,
    },
    eexiScore: {
      type: Number,
      default: 3.15,
    },
    eexiCompliant: {
      type: Boolean,
      default: true,
    },
    fuelType: {
      type: String,
      default: 'VLSFO 0.5%',
      trim: true,
    },
    fuelConsumedMT: {
      type: Number,
      default: 0,
    },
    co2EmissionsMT: {
      type: Number,
      default: 0,
    },
    distanceTravelledNM: {
      type: Number,
      default: 0,
    },
    soxCompliant: {
      type: Boolean,
      default: true,
    },
    noxTier: {
      type: String,
      default: 'Tier III',
    },
    status: {
      type: String,
      enum: ['active', 'archived', 'submitted'],
      default: 'active',
    },
  },
  {
    timestamps: true,
  }
);

emissionSchema.index({ client: 1, emissionId: 1 }, { unique: true });
emissionSchema.index({ client: 1, vessel: 1 });

module.exports = mongoose.model('Emission', emissionSchema);
