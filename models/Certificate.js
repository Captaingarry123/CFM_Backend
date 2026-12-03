const mongoose = require('mongoose');

/**
 * STEP 23 — Certificates & Expiry (Phase 1)
 *
 * Single shared Certificate collection for every connected portal.
 * Dashboard, Critical, Expiring, Renewal Progress, crew and vessel
 * certificates all use the same records — portals never get a copy.
 *
 *   GET  /api/certificates
 *   GET  /api/certificates?severity=critical
 *   GET  /api/certificates?expiringDays=90
 *   POST /api/certificates
 *
 * A certificate belongs to either crewMemberId or vesselId — not both.
 */

const CERTIFICATE_CATEGORIES = [
  'stcw',
  'medical',
  'visa',
  'flag',
  'vessel_statutory',
  'vessel_class',
  'training',
  'other',
];

const CERTIFICATE_STATUSES = [
  'Valid',
  'Expiring',
  'Expired',
  'Unknown',
  'Renewal In Progress',
];

const VERIFICATION_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
];

const certificateSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    crewMemberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    vesselId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
      index: true,
    },
    /** Live reference at save time — CRW-YYYY-NNNN */
    crewCode: {
      type: String,
      trim: true,
      default: '',
    },
    /** Live reference at save time — VSL-YYYY-NNNN */
    vesselCode: {
      type: String,
      trim: true,
      default: '',
    },
    crewMember: {
      type: String,
      trim: true,
      default: '',
    },
    rank: {
      type: String,
      trim: true,
      default: '',
    },
    vesselName: {
      type: String,
      trim: true,
      default: '',
    },
    category: {
      type: String,
      enum: CERTIFICATE_CATEGORIES,
      required: true,
      index: true,
    },
    certificateName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    certificateType: {
      type: String,
      trim: true,
      default: '',
    },
    certificateTypeLabel: {
      type: String,
      trim: true,
      default: '',
    },
    certificateNumber: {
      type: String,
      trim: true,
      default: '',
    },
    issuingAuthority: {
      type: String,
      trim: true,
      default: '',
    },
    countryOfIssue: {
      type: String,
      trim: true,
      default: '',
    },
    issueDate: {
      type: Date,
      default: null,
    },
    expiryDate: {
      type: Date,
      default: null,
      index: true,
    },
    stcwRegulation: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    sourceChannel: {
      type: String,
      trim: true,
      default: '',
    },
    status: {
      type: String,
      enum: CERTIFICATE_STATUSES,
      default: 'Unknown',
      index: true,
    },
    autoAlert: {
      type: Boolean,
      default: true,
    },
    scan: {
      fileName: { type: String, default: '' },
      url: { type: String, default: '' },
      s3Key: { type: String, default: '' },
      fileType: { type: String, default: '' },
      fileSize: { type: Number, default: 0 },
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
    verified: {
      type: Boolean,
      default: false,
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: VERIFICATION_STATUSES,
      default: 'draft',
      index: true,
    },
    approvalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Approval',
      default: null,
      index: true,
    },
    documentId: {
      type: String,
      trim: true,
      default: '',
    },
    submittedAt: {
      type: Date,
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    verifiedByName: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { timestamps: true, collection: 'certificates' }
);

certificateSchema.pre('validate', function validateOwner(next) {
  const hasCrew = Boolean(this.crewMemberId);
  const hasVessel = Boolean(this.vesselId);
  if (hasCrew === hasVessel) {
    this.invalidate(
      'crewMemberId',
      'Certificate must belong to either crewMemberId or vesselId, not both'
    );
  }
  next();
});

certificateSchema.index({ client: 1, expiryDate: 1, createdAt: -1 });
certificateSchema.index({ client: 1, category: 1, status: 1 });
certificateSchema.index({ client: 1, crewMemberId: 1, certificateNumber: 1 });
certificateSchema.index({ client: 1, vesselId: 1, certificateNumber: 1 });

module.exports = mongoose.model('Certificate', certificateSchema);
module.exports.CERTIFICATE_CATEGORIES = CERTIFICATE_CATEGORIES;
module.exports.CERTIFICATE_STATUSES = CERTIFICATE_STATUSES;
module.exports.VERIFICATION_STATUSES = VERIFICATION_STATUSES;
