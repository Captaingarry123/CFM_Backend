const BASE_PERMISSIONS = {
  // Crew Management
  crewView: false,
  crewShortlist: false,
  crewRequest: false,
  crewDownloadCV: false,
  // Fleet Management
  fleetView: false,
  fleetManage: false,
  vesselView: false,
  vesselManage: false,
  // Crew Assignments
  assignmentView: false,
  assignmentCreate: false,
  assignmentEdit: false,
  assignmentExport: false,
  // Requests
  requestView: false,
  requestCreate: false,
  // Flight Requests
  flightRequestView: false,
  flightRequestCreate: false,
  // Payroll
  payrollView: false,
  payrollManage: false,
  payrollApprove: false,
  payrollConfig: false,
  payrollExport: false,
  payslipView: false,
  // Maintenance
  maintenanceDashboardView: false,
  downloadReports: false
};

function withPerms(enabled = []) {
  const perms = { ...BASE_PERMISSIONS };
  enabled.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(perms, key)) {
      perms[key] = true;
    }
  });
  return perms;
}

const READ_ONLY_PROFILE = withPerms([
  'crewView',
  'fleetView',
  'vesselView',
  'assignmentView',
  'requestView',
  'flightRequestView',
  'payrollView',
  'payslipView',
  'maintenanceDashboardView',
  'downloadReports'
]);

const SUPERVISOR_PROFILE = withPerms([
  ...Object.keys(READ_ONLY_PROFILE).filter((key) => READ_ONLY_PROFILE[key]),
  'assignmentEdit',
  'requestCreate'
]);

const STANDARD_CREWING_PROFILE = withPerms([
  'crewView',
  'crewShortlist',
  'crewRequest',
  'crewDownloadCV',
  'fleetView',
  'vesselView',
  'assignmentView',
  'assignmentCreate',
  'assignmentEdit',
  'requestView',
  'requestCreate',
  'flightRequestView',
  'flightRequestCreate',
  'maintenanceDashboardView',
  'downloadReports'
]);

const PAYROLL_STANDARD_PROFILE = withPerms([
  'payrollView',
  'payrollManage',
  'payslipView',
  'downloadReports'
]);

const TECHNICAL_STANDARD_PROFILE = withPerms([
  'fleetView',
  'vesselView',
  'assignmentView',
  'assignmentCreate',
  'assignmentEdit',
  'requestView',
  'requestCreate',
  'maintenanceDashboardView',
  'downloadReports'
]);

const ADMIN_PROFILE = withPerms(Object.keys(BASE_PERMISSIONS));

function normalize(text) {
  return String(text || '').toLowerCase().trim();
}

const HR_OFFICER_PROFILE = withPerms([
  // HR/Crewing workflows (no payroll)
  'crewView',
  'crewShortlist',
  'crewRequest',
  'crewDownloadCV',
  'fleetView',
  'vesselView',
  'assignmentView',
  'assignmentCreate',
  'assignmentEdit',
  'requestView',
  'requestCreate',
  'flightRequestView',
  'flightRequestCreate',
  'downloadReports'
]);

const PAYROLL_OFFICER_LIMITED_PROFILE = withPerms([
  // Payroll & allotments + reports; no approve/config
  'payrollView',
  'payrollManage',
  'payrollExport',
  'payslipView',
  'downloadReports',
  // Read-only access to support ops tabs requested
  'fleetView',
  'vesselView',
  'assignmentView',
  'requestView'
]);

function pickByDesignation(designation) {
  const d = normalize(designation);
  if (!d) return null;

  // Manager / Superintendent / Lead Auditor -> admin profile
  if (
    d.includes('manager') ||
    d.includes('superintendent') ||
    d.includes('marine superintendent') ||
    d.includes('lead auditor')
  ) {
    return ADMIN_PROFILE;
  }

  // Explicit HR/Crewing Officer profiles (more specific than generic "officer")
  // Examples: "Crewing HR Officer", "HR Officer (Crewing)", "HR (Crewing)"
  if (
    (d.includes('hr') && d.includes('officer')) ||
    d.includes('hr (crewing)') ||
    d.includes('hr crewing') ||
    d.includes('crewing hr officer')
  ) {
    return HR_OFFICER_PROFILE;
  }

  // Viewer
  if (d.includes('read-only') || d.includes('readonly') || d.includes('viewer')) {
    return READ_ONLY_PROFILE;
  }

  // Supervisory roles
  if (
    d.includes('supervisor') ||
    d.includes('agent') ||
    d.includes('inspector') ||
    d.includes('compliance officer') ||
    d.includes('auditor')
  ) {
    return SUPERVISOR_PROFILE;
  }

  // Payroll focused roles
  // "Payroll Officer" specifically should NOT have approve.
  if (d.includes('payroll officer')) {
    return PAYROLL_OFFICER_LIMITED_PROFILE;
  }
  if (d.includes('payroll')) {
    return PAYROLL_STANDARD_PROFILE;
  }

  // Technical operational roles
  if (
    d.includes('engineer') ||
    d.includes('captain') ||
    d.includes('technical') ||
    d.includes('marine')
  ) {
    return TECHNICAL_STANDARD_PROFILE;
  }

  // Officer roles (non-payroll)
  if (d.includes('officer')) {
    return STANDARD_CREWING_PROFILE;
  }

  // Default non-viewer staff -> standard user profile
  return STANDARD_CREWING_PROFILE;
}

function pickByDepartmentCategory(category) {
  const c = normalize(category);
  if (!c) return null;
  if (c === 'finance') return PAYROLL_STANDARD_PROFILE;
  if (c === 'technical') return TECHNICAL_STANDARD_PROFILE;
  // HR_Crewing / Warehouse / Purchasing / Administration
  return STANDARD_CREWING_PROFILE;
}

function deriveStaffPermissions({ designation, departmentCategory }) {
  const byDesignation = pickByDesignation(designation);
  const byDepartment = pickByDepartmentCategory(departmentCategory);
  // Designation is more specific than department bucket.
  return { ...(byDepartment || READ_ONLY_PROFILE), ...(byDesignation || {}) };
}

module.exports = {
  BASE_PERMISSIONS,
  deriveStaffPermissions
};
