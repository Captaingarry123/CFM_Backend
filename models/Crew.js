const mongoose = require('mongoose');

const documentSchema = new mongoose.Schema({
  // Support both 'name' (old) and 'fileName' (new) for backward compatibility
  name: { type: String }, // Legacy field, kept for backward compatibility
  fileName: { type: String }, // New field name
  url: { type: String }, // S3 URL or file URL
  data: { type: Buffer }, // Store file data in database (legacy, will be phased out for S3)
  mimetype: { type: String }, // Legacy field
  fileType: { type: String }, // New field name (MIME type)
  size: { type: Number }, // Legacy field
  fileSize: { type: Number }, // New field name (file size in bytes)
  status: {
    type: String,
    enum: ['available', 'pending', 'optional', 'missing'],
    default: 'available'
  }, // Document status
  uploadedAt: { type: Date, default: Date.now }
});

const crewSchema = new mongoose.Schema({
  /** Live record ID — CDX-nnnnnn (legacy CRW-YYYY-NNNN still accepted) */
  crewCode: {
    type: String,
    trim: true,
    index: true,
  },

  // Personal Information
  firstName: { type: String, trim: true },
  lastName: { type: String, trim: true },
  fullName: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  phone: { type: String, required: true },
  passportNo: { type: String, trim: true },
  manningAgentId: { type: mongoose.Schema.Types.Mixed },
  createdBy: { type: mongoose.Schema.Types.ObjectId },
  verified: { type: Boolean, default: false },
  phoneCountryCode: { type: String },
  rank: {
    type: String,
    required: true
  },
  employeePosition: {
    type: String
  },
  nationality: { type: String, required: true },
  vesselType: { type: String },
  dateOfBirth: { type: Date, required: true },
  bloodType: { type: String },
  religion: { type: String },
  availabilityDate: { type: Date, required: true },

  // Optional Information
  seaTimeSummary: { type: String },
  seaServiceRecords: [{
    imoNumber: { type: String },
    vesselName: { type: String },
    rank: { type: String },
    vesselType: { type: String },
    flag: { type: String },
    company: { type: String },
    fromDate: { type: Date },
    toDate: { type: Date },
    totalDays: { type: String },
    tradingArea: { type: String },
    reasonSignOff: { type: String },
    grt: { type: String },
    dwt: { type: String },
    engineType: { type: String },
    enginePower: { type: String },
    dpClass: { type: String },
    status: { type: String }
  }],
  trainingRecords: [{
    trainingType: { type: String },
    courseName: { type: String },
    providerInstitute: { type: String },
    startDate: { type: Date },
    endDate: { type: Date },
    certificateNumber: { type: String },
    certificateExpiry: { type: Date },
    result: { type: String },
    documentUrl: { type: String }
  }],
  medicalRecords: [{
    dateTime: { type: Date },
    category: { type: String },
    complaint: { type: String },
    diagnosis: { type: String },
    treatmentGiven: { type: String },
    fitnessForDuty: { type: String },
    treatedBy: { type: String }
  }],
  travelHistory: [{
    travelDate: { type: Date },
    origin: { type: String },
    destination: { type: String },
    purpose: { type: String },
    visaType: { type: String },
    carrierFlight: { type: String },
    costUsd: { type: String },
    paidBy: { type: String },
    status: { type: String }
  }],
  certificateRecords: [{
    certificateFor: { type: String, enum: ['Crew Member', 'Vessel'], default: 'Crew Member' },
    crewMemberOrVessel: { type: String },
    certificateType: { type: String },
    certificateTypeLabel: { type: String },
    vessel: { type: String },
    certificateNumber: { type: String },
    issuingAuthority: { type: String },
    countryOfIssue: { type: String },
    issueDate: { type: Date },
    expiryDate: { type: Date },
    stcwRegulation: { type: String, default: 'N/A' },
    autoAlert: { type: Boolean, default: true },
    aiVerify: { type: Boolean, default: false },
    aiVerified: { type: Boolean, default: false },
    scan: {
      fileName: { type: String },
      url: { type: String },
      fileType: { type: String },
      fileSize: { type: Number }
    },
    createdAt: { type: Date, default: Date.now }
  }],
  preferredVesselType: {
    type: String,
    enum: {
      values: ['Tanker', 'AHTS', 'Yacht', 'Barge', 'Container', 'Bulk Carrier', 'Offshore', 'Other'],
      message: 'Invalid vessel type'
    },
    default: undefined
  },
  // Detailed Vessel Types
  tankersEnergyVessels: { type: String },
  cargoContainerBulkVessels: { type: String },
  specialPurposeResearchVessels: { type: String },
  passengerServiceVessels: { type: String },
  additionalNotes: { type: String },

  // Certification Details
  certifications: {
    // All certifications are optional
    cdc: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    huet: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    h2s: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    stcw: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    medicalCertificate: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    // Optional certifications
    coc: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    gmdss: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    },
    // Passport expiry (special logic: red if < 6 months, yellow if < 45 days, red if < 10 days) - Optional
    passport: {
      issueDate: { type: Date },
      expiryDate: { type: Date }
    }
  },

  // Next of Kin Details
  nextOfKin: {
    fullName: { type: String },
    relationship: { type: String },
    phone: { type: String },
    phoneCountryCode: { type: String },
    email: { type: String },
    bloodType: { type: String },
    religion: { type: String },
    address: { type: String },
    emergencyPriority: { type: String },
    allotmentBeneficiary: { type: String }
  },

  // Uniform Details
  uniformDetails: {
    coverallSize: { type: String },
    shoeSize: { type: String }
  },

  // Bank Account Details (for International/Local crew)
  // Optional - only required when creating new crew from client portal
  bankAccount: {
    holderName: { type: String },
    accountNumber: { type: String },
    swiftCode: { type: String }, // Optional
    bankName: { type: String },
    bankAddress: { type: String }
  },

  // Documents
  documents: {
    cv: { type: documentSchema, required: true },
    passport: { type: documentSchema, required: true },
    stcw: { type: documentSchema }, // STCW is now optional
    coc: { type: documentSchema }, // COC is now optional
    seamanBook: { type: documentSchema }, // Seaman Book is now optional
    visa: { type: documentSchema }, // Visa is now optional
    photo: { type: documentSchema }, // Photo is optional
    // Additional optional documents (shown for specific ranks)
    aramcoApproveLetter: { type: documentSchema },
    lastAppraisals: { type: documentSchema },
    additionalVisas: { type: documentSchema },
    adnocApproveLetter: { type: documentSchema },
    marlinsScoreCard: { type: documentSchema },
    // Safety Officer additional documents
    nebosh: { type: documentSchema },
    poshSafety: { type: documentSchema },
    // Contract document (uploaded by client)
    contract: { type: documentSchema }
  },

  // Admin Management
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'missing_docs'],
    default: 'pending'
  },
  priority: { type: Boolean, default: false },
  tags: [{ type: String }],
  internalComments: { type: String },
  adminNotes: { type: String },

  // Client Access
  approvedForClients: { type: Boolean, default: false },
  clientShortlists: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Client', index: true }],
  clientCreated: { type: Boolean, default: false }, // True if crew was created by client (not from home page)
  crewType: {
    type: String,
    enum: ['onboard', 'reliever'],
    default: 'onboard' // Default to onboard crew
  },

  // General Crew flag - if true, crew only appears in Total Crew list
  isGeneralCrew: {
    type: Boolean,
    default: false
  },

  // Vessel Assignment
  currentVessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel'
  },
  currentAssignment: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'CrewAssignment'
  },
  assignmentStatus: {
    type: String,
    enum: ['Unassigned', 'Assigned', 'On Leave', 'Swapped', 'Pending Joining'],
    default: 'Unassigned'
  },

  /**
   * Operational board status for shared Crew Database views
   * (All Crew / On Board / On Leave / Available).
   * Kept in sync with assignmentStatus on crew-change complete + portal writes.
   */
  operationalStatus: {
    type: String,
    enum: ['onboard', 'on_leave', 'available'],
    default: 'available',
    index: true,
  },

  // Timestamps
  submittedAt: { type: Date, default: Date.now, index: true },
  lastUpdated: { type: Date, default: Date.now }
});

// Update lastUpdated on save
crewSchema.pre('save', function (next) {
  this.lastUpdated = new Date();
  next();
});

module.exports = mongoose.model('Crew', crewSchema);
