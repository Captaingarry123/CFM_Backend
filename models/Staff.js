const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const staffSchema = new mongoose.Schema({
  // Client reference
  client: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Client',
    required: true
  },
  // Staff Information
  fullName: {
    type: String,
    required: true
  },
  email: {
    type: String,
    required: true
  },
  password: {
    type: String,
    required: true
  },
  phone: {
    type: String,
    required: true
  },
  designation: {
    type: String,
    required: true
  },
  employeeId: {
    type: String,
    default: ''
  },
  department: {
    type: String
  },
  directSupervisor: {
    type: String,
    default: ''
  },
  supervisorEmail: {
    type: String,
    default: ''
  },
  dateOfRequest: {
    type: Date
  },
  expectedGoLiveDate: {
    type: Date
  },
  /** Requested sign-in name (display / audit; login uses email) */
  requestedUsername: {
    type: String,
    default: ''
  },
  loginType: {
    type: String,
    enum: ['', 'standard', 'sso', '2fa'],
    default: ''
  },
  temporaryPasswordSetBy: {
    type: String,
    default: ''
  },
  passwordCommunicatedVia: {
    type: String,
    default: ''
  },
  /** Onboarding status beyond boolean isActive */
  accountStatusKind: {
    type: String,
    enum: ['', 'active', 'inactive_pending', 'training_demo'],
    default: ''
  },
  loginValidityFrom: {
    type: Date
  },
  loginValidityTo: {
    type: Date
  },
  /** When true, user must set a new password before using the portal */
  mustChangePassword: {
    type: Boolean,
    default: false
  },
  /** Optional vessels this staff member is responsible for (client's fleet) */
  responsibilityVessel: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel'
  }],
  /** Department bucket — HR_Crewing / Technical drive vessel pairing; org-only buckets include Finance/QHSE/Warehouse/Purchasing */
  departmentCategory: {
    type: String,
    enum: ['', 'HR_Crewing', 'Technical', 'Finance', 'Administration', 'Warehouse', 'Purchasing'],
    default: ''
  },
  // Status
  isActive: {
    type: Boolean,
    default: true
  },
  lastLogin: {
    type: Date
  },
  // Permissions for staff (same structure as client permissions)
  permissions: {
    // Crew Management
    crewView: { type: Boolean, default: true },
    crewShortlist: { type: Boolean, default: true },
    crewRequest: { type: Boolean, default: true },
    crewDownloadCV: { type: Boolean, default: true },
    // Fleet Management
    fleetView: { type: Boolean, default: true },
    fleetManage: { type: Boolean, default: false },
    vesselView: { type: Boolean, default: true },
    vesselManage: { type: Boolean, default: false },
    // Crew Assignments
    assignmentView: { type: Boolean, default: true },
    assignmentCreate: { type: Boolean, default: false },
    assignmentEdit: { type: Boolean, default: false },
    assignmentExport: { type: Boolean, default: false },
    // Requests
    requestView: { type: Boolean, default: true },
    requestCreate: { type: Boolean, default: true },
    // Flight Requests
    flightRequestView: { type: Boolean, default: true },
    flightRequestCreate: { type: Boolean, default: true },
    // Payroll
    payrollView: { type: Boolean, default: false },
    payrollManage: { type: Boolean, default: false },
    payrollApprove: { type: Boolean, default: false },
    payrollConfig: { type: Boolean, default: false },
    payrollExport: { type: Boolean, default: false },
    payslipView: { type: Boolean, default: false },
    // Maintenance
    maintenanceDashboardView: { type: Boolean, default: true },
    downloadReports: { type: Boolean, default: true }
  },
  // Timestamps
  createdAt: {
    type: Date,
    default: Date.now
  },
  // Profile Visuals
  profileImageUrl: { type: String, default: null },
  profileImageData: { type: Buffer, select: false },
  profileImageMimeType: { type: String, default: null },
  profileImageUpdatedAt: { type: Date, default: null },
  profileImageS3Key: { type: String, default: null },
  profileBannerUrl: { type: String, default: null },
  profileBannerData: { type: Buffer, select: false },
  profileBannerMimeType: { type: String, default: null },
  profileBannerUpdatedAt: { type: Date, default: null },
  profileBannerS3Key: { type: String, default: null },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Hash password before saving
staffSchema.pre('save', async function(next) {
  if (!this.isModified('password')) {
    this.updatedAt = new Date();
    return next();
  }
  
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    this.updatedAt = new Date();
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
staffSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// Index for better query performance
staffSchema.index({ client: 1 });
staffSchema.index({ email: 1 });

module.exports = mongoose.model('Staff', staffSchema);

