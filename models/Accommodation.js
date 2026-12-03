const mongoose = require('mongoose');

/**
 * F25 — Accommodation & Cabins / Shore Accommodation
 * Collection: Accommodation
 * Record ID: accommodationId
 */

const ACCOMMODATION_KINDS = ['hotel', 'shore_accommodation', 'transit', 'vessel'];
const ACCOMMODATION_STATUSES = ['pending', 'active', 'completed'];

const occupantSchema = new mongoose.Schema(
  {
    crew: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew', default: null },
    name: { type: String, trim: true, default: '' },
    rank: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const accommodationSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    accommodationId: {
      type: String,
      trim: true,
      index: true,
    },
    kind: {
      type: String,
      enum: ACCOMMODATION_KINDS,
      required: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    vesselName: { type: String, trim: true, default: '' },
    hotelName: { type: String, trim: true, default: '' },
    deck: { type: String, trim: true, default: '' },
    cabinNo: { type: String, trim: true, default: '' },
    berths: { type: Number, min: 0, default: 0 },
    occupants: { type: [occupantSchema], default: [] },
    costPerNightUSD: { type: Number, min: 0, default: 0 },
    status: {
      type: String,
      enum: ACCOMMODATION_STATUSES,
      default: 'pending',
      index: true,
    },
    occupied: { type: Boolean, default: false, index: true },
    verified: { type: Boolean, default: false },
    verifiedAt: { type: Date, default: null },
    verifiedByStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    verifiedByName: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null },
    reviewedByStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    reviewedByName: { type: String, trim: true, default: '' },
    completedAt: { type: Date, default: null },
    idempotencyKey: { type: String, trim: true, default: '', index: true },
    createdByStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    createdByName: { type: String, trim: true, default: '' },
    updatedByStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff', default: null },
    updatedByName: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

accommodationSchema.index({ client: 1, accommodationId: 1 }, { unique: true });
accommodationSchema.index({ client: 1, idempotencyKey: 1 });

module.exports = mongoose.model('Accommodation', accommodationSchema);
module.exports.ACCOMMODATION_KINDS = ACCOMMODATION_KINDS;
module.exports.ACCOMMODATION_STATUSES = ACCOMMODATION_STATUSES;
