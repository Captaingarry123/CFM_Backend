const mongoose = require('mongoose');

/**
 * STEP 20 — Travel, Visa & Logistics (Phase 1)
 *
 * Single shared Travel collection for every connected portal.
 * Bookings, visas, SkyNav flights, and itineraries are the same records —
 * portals never get a copy.
 *
 *   GET  /api/travel
 *   GET  /api/travel?status=active
 *   GET  /api/travel?status=pending
 *   GET  /api/travel?page=&limit=
 *   GET  /api/travel?includeHistory=true
 *   POST /api/travel
 */

const TRAVEL_KINDS = ['booking', 'visa', 'itinerary'];
const TRAVEL_STATUSES = [
  'draft',
  'pending',
  'pending_approval',
  'approved',
  'booked',
  'active',
  'completed',
  'cancelled',
  'rejected',
];
const TRAVEL_DIRECTIONS = ['joining', 'repatriation', 'transfer', 'shore'];
const VISA_STATUSES = ['', 'not_required', 'pending', 'submitted', 'approved', 'issued', 'rejected'];
const VISA_TYPES = ['otb_letter', 'transit_visa', 'entry_permit', 'application', ''];

const travelSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    travelCode: {
      type: String,
      trim: true,
      index: true,
    },
    kind: {
      type: String,
      enum: TRAVEL_KINDS,
      default: 'booking',
      index: true,
    },
    visaType: {
      type: String,
      enum: VISA_TYPES,
      default: '',
      index: true,
    },
    crewMember: {
      type: String,
      required: true,
      trim: true,
    },
    crewRank: {
      type: String,
      trim: true,
      default: '',
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    travelDate: {
      type: Date,
      default: null,
      index: true,
    },
    from: {
      type: String,
      trim: true,
      default: '',
    },
    to: {
      type: String,
      trim: true,
      default: '',
    },
    bookingDetails: {
      type: String,
      trim: true,
      default: '',
    },
    travelType: {
      type: String,
      trim: true,
      default: '',
    },
    travelPurpose: {
      type: String,
      trim: true,
      default: '',
    },
    class: {
      type: String,
      trim: true,
      default: '',
    },
    airline: {
      type: String,
      trim: true,
      default: '',
    },
    pnr: {
      type: String,
      trim: true,
      default: '',
    },
    preferredAirline: {
      type: String,
      trim: true,
      default: '',
    },
    tripType: {
      type: String,
      trim: true,
      default: '',
    },
    hotelRequired: {
      type: String,
      trim: true,
      default: '',
    },
    hotelName: {
      type: String,
      trim: true,
      default: '',
    },
    hotelCost: {
      type: Number,
      default: null,
    },
    transfer: {
      type: String,
      trim: true,
      default: '',
    },
    estimatedCost: {
      type: Number,
      default: null,
    },
    ticketCost: {
      type: Number,
      default: null,
    },
    /**
     * STEP 30 — travel costUSD auto-rolls into Budget → Crewing when set.
     * Linked crewChange shares the same sourceKey so the cost is not double-counted.
     */
    costUSD: {
      type: Number,
      default: null,
    },
    crewChange: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CrewChange',
      default: null,
      index: true,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    destinationCountry: {
      type: String,
      trim: true,
      default: '',
    },
    visaTypeLabel: {
      type: String,
      trim: true,
      default: '',
    },
    passportNumber: {
      type: String,
      trim: true,
      default: '',
    },
    entryDate: {
      type: Date,
      default: null,
    },
    durationOfStay: {
      type: String,
      trim: true,
      default: '',
    },
    itineraryType: {
      type: String,
      trim: true,
      default: '',
    },
    itineraryNo: {
      type: String,
      trim: true,
      default: '',
    },
    itineraryIssued: {
      type: Boolean,
      default: false,
      index: true,
    },
    sourceChannel: {
      type: String,
      trim: true,
      default: '',
    },
    direction: {
      type: String,
      enum: [...TRAVEL_DIRECTIONS, ''],
      default: '',
      index: true,
    },
    visaStatus: {
      type: String,
      enum: VISA_STATUSES,
      default: '',
    },
    approvalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
      default: null,
    },
    approvalStatus: {
      type: String,
      trim: true,
      default: '',
    },
    externalRef: {
      type: String,
      trim: true,
      default: '',
    },
    checkIn: {
      type: Date,
      default: null,
    },
    checkOut: {
      type: Date,
      default: null,
    },
    hotelLocation: {
      type: String,
      trim: true,
      default: '',
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    status: {
      type: String,
      enum: TRAVEL_STATUSES,
      default: 'active',
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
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
  },
  { timestamps: true, collection: 'travels' }
);

travelSchema.index({ client: 1, status: 1, createdAt: -1 });
travelSchema.index({ client: 1, kind: 1, status: 1 });
travelSchema.index({ client: 1, travelCode: 1 });

module.exports = mongoose.model('Travel', travelSchema);
module.exports.TRAVEL_KINDS = TRAVEL_KINDS;
module.exports.TRAVEL_STATUSES = TRAVEL_STATUSES;
module.exports.TRAVEL_DIRECTIONS = TRAVEL_DIRECTIONS;
module.exports.VISA_STATUSES = VISA_STATUSES;
module.exports.VISA_TYPES = VISA_TYPES;
