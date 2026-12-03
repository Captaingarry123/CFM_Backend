const mongoose = require('mongoose');

const vesselSchema = new mongoose.Schema({
  /** Live reference — VSL-YYYY-NNNN */
  vesselCode: {
    type: String,
    trim: true,
    index: true,
  },

  name: {
    type: String,
    required: true,
    trim: true
  },
  mmsi: {
    type: String,
    trim: true
  },
  imo: {
    type: String,
    trim: true
  },
  callSign: {
    type: String,
    trim: true
  },
  flagState: {
    type: String,
    trim: true
  },
  portOfRegistry: {
    type: String,
    trim: true
  },
  classSociety: {
    type: String,
    trim: true
  },
  yearBuilt: {
    type: Number
  },
  placeBuilt: {
    type: String,
    trim: true
  },
  registeredOwner: {
    type: String,
    trim: true
  },
  /** Optional login identifier (vessel portal); vessel name still works if unset */
  loginUserId: {
    type: String,
    trim: true
  },
  vesselType: {
    type: String,
    trim: true
  },
  fleet: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Fleet',
    required: false
  },
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    required: false
  },
  /** Crewing officer (HR dept) — paired with technicalStaff */
  crewingStaff: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    required: false
  },
  /** Operations / Technical dept — paired with crewingStaff */
  technicalStaff: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff',
    required: false
  },
  status: {
    type: String,
    enum: ['Active', 'In Maintenance', 'Archived'],
    default: 'Active'
  },
  /**
   * STEP 19 — Manning Plan & Pool.
   * Shared manning scale for every connected portal. Current onboard counts
   * are computed from Assignment + CrewMember, not stored as a portal copy.
   */
  manningScale: {
    type: [{
      position: { type: String, trim: true },
      required: { type: Number, default: 0, min: 0 },
      minFlagRequired: { type: Number, default: 0, min: 0 },
      updatedAt: { type: Date },
      updatedByName: { type: String, trim: true, default: '' },
    }],
    default: [],
  },
  manningScaleUpdatedAt: {
    type: Date,
  },
  /**
   * Crewing Manager — Define / Edit Crew Matrix (budget, version, shipowner agreement).
   */
  crewMatrix: {
    vesselType: { type: String, trim: true, default: '' },
    shipowner: { type: String, trim: true, default: '' },
    flagState: { type: String, trim: true, default: '' },
    officersRequired: { type: Number, default: 0, min: 0 },
    ratingsRequired: { type: Number, default: 0, min: 0 },
    monthlyBudget: { type: Number, default: 0, min: 0 },
    matrixVersion: { type: String, trim: true, default: '' },
    positionBreakdown: { type: String, trim: true, default: '' },
    specialRequirements: { type: String, trim: true, default: '' },
    agreementFileName: { type: String, trim: true, default: '' },
    agreedWithShipowner: { type: String, trim: true, default: '' },
    notify: { type: String, trim: true, default: '' },
    status: { type: String, trim: true, default: '' },
    updatedAt: { type: Date },
    updatedByName: { type: String, trim: true, default: '' },
  },
  logConfig: {
    hasGenerator3: { type: Boolean, default: false },
    vlsfoEnabled: { type: Boolean, default: false },
    cylinderOilEnabled: { type: Boolean, default: false },
    sludgeTankCapacityM3: { type: Number, default: 0 }
  },
  /** Vessel portal: extended particulars, documents, certificates, equipment, port calls (JSON) */
  vesselPortalExtras: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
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
vesselSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
vesselSchema.index({ fleet: 1, name: 1 });
vesselSchema.index({ client: 1 });
vesselSchema.index({ status: 1 });
vesselSchema.index({ imo: 1 }, { sparse: true });
vesselSchema.index({ loginUserId: 1 }, { unique: true, sparse: true });
vesselSchema.index({ createdBy: 1 });

module.exports = mongoose.model('Vessel', vesselSchema);

