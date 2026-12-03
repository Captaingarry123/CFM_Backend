const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const adminSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  fullName: { type: String, required: true },
  role: { 
    type: String, 
    enum: ['super_admin', 'admin', 'moderator'],
    default: 'admin'
  },
  //////////////
  isActive: { type: Boolean, default: true },
  // Permissions for sub-admins (Super Admin has all permissions by default)
  permissions: {
    // Crew Management
    crewView: { type: Boolean, default: true },
    crewCreate: { type: Boolean, default: false },
    crewEdit: { type: Boolean, default: false },
    crewDelete: { type: Boolean, default: false },
    // Client Management
    clientView: { type: Boolean, default: true },
    clientCreate: { type: Boolean, default: false },
    clientEdit: { type: Boolean, default: false },
    clientDelete: { type: Boolean, default: false },
    // Fleet & Vessel Management
    fleetVesselView: { type: Boolean, default: true },
    fleetVesselCreate: { type: Boolean, default: false },
    fleetVesselEdit: { type: Boolean, default: false },
    fleetVesselDelete: { type: Boolean, default: false },
    // Crew Assignments
    assignmentView: { type: Boolean, default: true },
    assignmentManage: { type: Boolean, default: false },
    assignmentExport: { type: Boolean, default: false },
    // Client Requests
    requestView: { type: Boolean, default: true },
    requestRespond: { type: Boolean, default: false },
    // Flight Requests
    flightView: { type: Boolean, default: true },
    flightManage: { type: Boolean, default: false },
    flightApprove: { type: Boolean, default: false },
    flightDelete: { type: Boolean, default: false },
    // Reports
    reportView: { type: Boolean, default: true },
    reportExport: { type: Boolean, default: false },
    // Admin Management (view only for sub-admins)
    adminView: { type: Boolean, default: false },
    // Settings
    settingsView: { type: Boolean, default: true },
    settingsEdit: { type: Boolean, default: false },
    // Payroll Management (default to true for admins)
    payrollView: { type: Boolean, default: true },
    payrollManage: { type: Boolean, default: true },
    payrollApprove: { type: Boolean, default: true },
    payrollConfig: { type: Boolean, default: true },
    payrollExport: { type: Boolean, default: true },
    payslipView: { type: Boolean, default: true }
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
  lastLogin: { type: Date },
  createdAt: { type: Date, default: Date.now }
});

// Hash password before saving
adminSchema.pre('save', async function(next) {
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
adminSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('Admin', adminSchema);
