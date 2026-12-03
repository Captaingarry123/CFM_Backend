const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const clientSchema = new mongoose.Schema({
  companyName: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  contactPerson: { type: String, required: true },
  phone: { type: String, required: true },
  address: { type: String, required: true },
  industry: { type: String, required: true },
  isActive: { type: Boolean, default: true },
  lastLogin: { type: Date },
  shortlistedCrew: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Crew' }],
  // Permissions for clients
  profileImageUrl: { type: String, default: null },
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
    // Payroll Management
    payrollView: { type: Boolean, default: true },
    payrollManage: { type: Boolean, default: true }, // Default to true so all clients can create payroll
    payrollExport: { type: Boolean, default: false },
    payslipView: { type: Boolean, default: true },
    // Maintenance (MOMS & PMS) - Client Portal read-only dashboard and reports
    maintenanceDashboardView: { type: Boolean, default: true },
    downloadReports: { type: Boolean, default: true }
  },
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
  createdAt: { type: Date, default: Date.now }
});

// Hash password before saving
clientSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
clientSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('Client', clientSchema);
