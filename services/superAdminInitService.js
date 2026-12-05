const bcrypt = require('bcryptjs');
const Admin = require('../models/Admin');
const PortalConfig = require('../models/PortalConfig');
const SystemSetting = require('../models/SystemSetting');
const {
  crewSuptSections,
  crewingOfficerSections,
  crewingAssistantSections,
  crewingManagerSections,
  mdDirectorSections,
  hrDirectorSections,
  fleetDirectorSections,
} = require('./hrPortalSections');

const REMOVED_ADMIN_SECTION_IDS = new Set([
  'crew',
  'fleet-vessel',
  'assignments',
  'requests',
  'documents',
  'reports',
  'team-management',
]);

const DEFAULT_PORTALS = [
  {
    portalId: 'admin',
    name: 'Admin Portal',
    category: 'Core',
    description: 'Central operational administration portal with fleet oversight, clients, crew and financials.',
    path: '/admin',
    icon: 'ShieldCheck',
    isEnabled: true,
    isProtected: true,
    allowedRoles: ['super_admin', 'admin', 'moderator'],
    sections: [
      { sectionId: 'dashboard', name: 'Dashboard', path: '/admin/dashboard', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'clients', name: 'Client Management', path: '/admin/clients', icon: 'Building', order: 2, isEnabled: true },
      { sectionId: 'vessel-locations', name: 'Vessel Locations', path: '/admin/vessel-locations', icon: 'MapPin', order: 3, isEnabled: true },
      { sectionId: 'unlock-requests', name: 'Unlock Requests', path: '/admin/unlock-requests', icon: 'Unlock', order: 4, isEnabled: true },
      { sectionId: 'flight-requests', name: 'Flight Requests', path: '/admin/flight-requests', icon: 'Plane', order: 5, isEnabled: true },
      { sectionId: 'payroll', name: 'Payroll Management', path: '/admin/payroll', icon: 'DollarSign', order: 6, isEnabled: true },
      { sectionId: 'reminders', name: 'Reminders & Alerts', path: '/admin/reminders', icon: 'Bell', order: 7, isEnabled: true },
      { sectionId: 'compliance', name: 'Compliance Center', path: '/admin/compliance', icon: 'ShieldCheck', order: 8, isEnabled: true },
      { sectionId: 'maintenance', name: 'Maintenance Overview', path: '/admin/maintenance', icon: 'Activity', order: 9, isEnabled: true },
      { sectionId: 'admin-management', name: 'Admin Management', path: '/admin/admin-management', icon: 'User', order: 10, isEnabled: true },
      { sectionId: 'settings', name: 'Settings', path: '/admin/settings', icon: 'Settings', order: 11, isEnabled: true },
      { sectionId: 'profile', name: 'Admin Profile', path: '/admin/profile', icon: 'User', order: 12, isEnabled: true },
    ],
  },
  {
    portalId: 'client',
    name: 'Client Portal',
    category: 'Core',
    description: 'Corporate client portal for vessel superintendents, crew managers, and maritime operations.',
    path: '/client',
    icon: 'Building',
    isEnabled: true,
    isProtected: true,
    allowedRoles: ['client', 'staff'],
    sections: [
      { sectionId: 'dashboard', name: 'Dashboard', path: '/client/dashboard', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'portal', name: 'Portal Hub', path: '/client/portal', icon: 'LayoutDashboard', order: 2, isEnabled: true },
      { sectionId: 'staff-monitor', name: 'Staff Monitor', path: '/client/staff-monitor', icon: 'Monitor', order: 3, isEnabled: true },
      { sectionId: 'vessel-locations', name: 'Vessel Locations', path: '/client/vessel-locations', icon: 'MapPin', order: 4, isEnabled: true },
      { sectionId: 'my-fleet', name: 'My Fleet', path: '/client/my-fleet', icon: 'Ship', order: 5, isEnabled: true },
      { sectionId: 'planner', name: 'Crew Visual Planner', path: '/client/my-fleet/planner', icon: 'Calendar', order: 6, isEnabled: true },
      { sectionId: 'crew-schedule', name: 'Crew Schedule', path: '/client/crew/schedule', icon: 'Calendar', order: 7, isEnabled: true },
      { sectionId: 'rest-hours', name: 'Rest Hours & MLC', path: '/client/crew/rest-hours', icon: 'Activity', order: 8, isEnabled: true },
      { sectionId: 'crew-profile', name: 'Crew Directory', path: '/client/crew/profile', icon: 'Users', order: 9, isEnabled: true },
      { sectionId: 'crew-register', name: 'Register Seafarer', path: '/client/crew/register', icon: 'User', order: 10, isEnabled: true },
      { sectionId: 'crewing', name: 'Crewing Hub', path: '/client/crew/crewing', icon: 'Users', order: 11, isEnabled: true },
      { sectionId: 'requests', name: 'Service Requests', path: '/client/requests', icon: 'MessageSquare', order: 12, isEnabled: true },
      { sectionId: 'flight-requests', name: 'Flight Requests', path: '/client/flight-requests', icon: 'Plane', order: 13, isEnabled: true },
      { sectionId: 'notifications', name: 'Notifications', path: '/client/notifications', icon: 'Bell', order: 14, isEnabled: true },
      { sectionId: 'maintenance', name: 'Maintenance Dashboard', path: '/client/maintenance', icon: 'Activity', order: 15, isEnabled: true },
      { sectionId: 'work-orders', name: 'Work Orders', path: '/client/maintenance/work-orders', icon: 'ClipboardList', order: 16, isEnabled: true },
      { sectionId: 'engine-logs', name: 'Engine & Deck Logs', path: '/client/maintenance/engine-logs', icon: 'Activity', order: 17, isEnabled: true },
      { sectionId: 'incidents', name: 'Incident Reports', path: '/client/maintenance/incidents', icon: 'AlertTriangle', order: 18, isEnabled: true },
      { sectionId: 'equipment', name: 'Equipment Tree', path: '/client/maintenance/equipment', icon: 'Package', order: 19, isEnabled: true },
      { sectionId: 'scheduler', name: 'Maintenance Scheduler', path: '/client/maintenance/scheduler', icon: 'Calendar', order: 20, isEnabled: true },
      { sectionId: 'inventory', name: 'Spare Parts Inventory', path: '/client/maintenance/inventory', icon: 'Package', order: 21, isEnabled: true },
      { sectionId: 'compliance', name: 'Compliance Tracker', path: '/client/maintenance/compliance', icon: 'ShieldCheck', order: 22, isEnabled: true },
      { sectionId: 'payroll', name: 'Payroll & Wages', path: '/client/payroll', icon: 'DollarSign', order: 23, isEnabled: true },
      { sectionId: 'profile', name: 'Company Profile', path: '/client/profile', icon: 'User', order: 24, isEnabled: true },
    ],
  },
  {
    portalId: 'operation',
    name: 'Operations Portal',
    category: 'Core',
    description: 'Fleet operational management portal with real-time tracking, schedules, and maintenance.',
    path: '/operation',
    icon: 'Activity',
    isEnabled: true,
    isProtected: true,
    allowedRoles: ['operation', 'staff'],
    sections: [
      { sectionId: 'dashboard', name: 'Operations Dashboard', path: '/operation/dashboard', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'portal', name: 'Operations Hub', path: '/operation/portal', icon: 'LayoutDashboard', order: 2, isEnabled: true },
      { sectionId: 'vessel-locations', name: 'Vessel Locations', path: '/operation/vessel-locations', icon: 'MapPin', order: 3, isEnabled: true },
      { sectionId: 'my-fleet', name: 'My Fleet', path: '/operation/my-fleet', icon: 'Ship', order: 4, isEnabled: true },
      { sectionId: 'planner', name: 'Crew Planner', path: '/operation/my-fleet/planner', icon: 'Calendar', order: 5, isEnabled: true },
      { sectionId: 'schedule', name: 'Crew Schedule', path: '/operation/crew/schedule', icon: 'Calendar', order: 6, isEnabled: true },
      { sectionId: 'profile-list', name: 'Browse Crew', path: '/operation/crew/profile', icon: 'Users', order: 7, isEnabled: true },
      { sectionId: 'requests', name: 'Requests', path: '/operation/requests', icon: 'MessageSquare', order: 8, isEnabled: true },
      { sectionId: 'flight-requests', name: 'Flight Requests', path: '/operation/flight-requests', icon: 'Plane', order: 9, isEnabled: true },
      { sectionId: 'maintenance', name: 'Maintenance', path: '/operation/maintenance', icon: 'Activity', order: 10, isEnabled: true },
      { sectionId: 'work-orders', name: 'Work Orders', path: '/operation/maintenance/work-orders', icon: 'ClipboardList', order: 11, isEnabled: true },
      { sectionId: 'engine-logs', name: 'Engine Logs', path: '/operation/maintenance/engine-logs', icon: 'Activity', order: 12, isEnabled: true },
      { sectionId: 'ops-portal', name: 'Operations Manager Portal', path: '/operation/ops-manager-portal', icon: 'LayoutDashboard', order: 13, isEnabled: true },
      { sectionId: 'profile', name: 'Profile', path: '/operation/profile', icon: 'User', order: 14, isEnabled: true },
    ],
  },
  {
    portalId: 'vessel',
    name: 'Vessel Portal',
    category: 'Vessel',
    description: 'Onboard vessel terminal for Captain, Chief Engineer, Daily Crew Lists and Timesheets.',
    path: '/vessel',
    icon: 'Ship',
    isEnabled: true,
    isProtected: true,
    allowedRoles: ['vessel'],
    sections: [
      { sectionId: 'dashboard', name: 'Vessel Dashboard', path: '/vessel/dashboard', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'techdex-pms', name: 'TechDex PMS', path: '/vessel/techdex-pms', icon: 'Activity', order: 2, isEnabled: true },
      { sectionId: 'equipment-tree', name: 'Equipment Tree Standalone', path: '/vessel/pms/equipment-tree/standalone', icon: 'Package', order: 3, isEnabled: true },
      { sectionId: 'equipment-tree-view', name: 'Equipment Tree Embedded', path: '/vessel/pms/equipment-tree', icon: 'Package', order: 4, isEnabled: true },
      { sectionId: 'daily-crew-list', name: 'Daily Crew List', path: '/vessel/dashboard/daily-crew-list', icon: 'Users', order: 5, isEnabled: true },
      { sectionId: 'timesheet', name: 'Timesheets & Overtime', path: '/vessel/dashboard/timesheet', icon: 'Calendar', order: 6, isEnabled: true },
      { sectionId: 'crew-reports', name: 'Crew Reports', path: '/vessel/dashboard/crew-reports', icon: 'FileText', order: 7, isEnabled: true },
      { sectionId: 'crew-list', name: 'Inbound Crew List', path: '/vessel/dashboard/crew-list', icon: 'Users', order: 8, isEnabled: true },
      { sectionId: 'onboard-profile', name: 'Onboard Crew Profile', path: '/vessel/dashboard/onboard-profile', icon: 'UserCheck', order: 9, isEnabled: true },
      { sectionId: 'relievers', name: 'Relievers Update', path: '/vessel/dashboard/relievers', icon: 'UserPlus', order: 10, isEnabled: true },
      { sectionId: 'reliever-profile', name: 'Reliever Crew Profile', path: '/vessel/dashboard/reliever-profile', icon: 'Users', order: 11, isEnabled: true },
      { sectionId: 'accommodations', name: 'Vessel Accommodations', path: '/vessel/dashboard/accommodations', icon: 'Home', order: 12, isEnabled: true },
      { sectionId: 'provisions', name: 'Provisions List', path: '/vessel/dashboard/provisions', icon: 'ClipboardList', order: 13, isEnabled: true },
      { sectionId: 'payslips', name: 'Vessel Payslips', path: '/vessel/dashboard/payslips', icon: 'FileText', order: 14, isEnabled: true },
      { sectionId: 'my-fleet', name: 'My Fleet', path: '/vessel/dashboard/my-fleet', icon: 'Ship', order: 15, isEnabled: true },
      { sectionId: 'vessel-particulars', name: 'Vessel Particulars', path: '/vessel/dashboard/vessel-particulars', icon: 'Anchor', order: 16, isEnabled: true },
      { sectionId: 'profile', name: 'Vessel Profile', path: '/vessel/dashboard/profile', icon: 'User', order: 17, isEnabled: true },
      { sectionId: 'work-orders', name: 'MOMS Work Orders', path: '/vessel/moms/work-orders', icon: 'ClipboardList', order: 18, isEnabled: true },
      { sectionId: 'engine-logs', name: 'MOMS Engine Logs', path: '/vessel/moms/engine-logs', icon: 'Activity', order: 19, isEnabled: true },
      { sectionId: 'incident-reports', name: 'MOMS Incident Reports', path: '/vessel/moms/incident-reports', icon: 'AlertTriangle', order: 20, isEnabled: true },
      { sectionId: 'job-management', name: 'PMS Job Management', path: '/vessel/pms/job-management', icon: 'Wrench', order: 21, isEnabled: true },
      { sectionId: 'maintenance-scheduler', name: 'PMS Maintenance Scheduler', path: '/vessel/pms/maintenance-scheduler', icon: 'Calendar', order: 22, isEnabled: true },
      { sectionId: 'spare-parts', name: 'PMS Spare Parts Inventory', path: '/vessel/pms/spare-parts', icon: 'Package', order: 23, isEnabled: true },
      { sectionId: 'compliance-tracker', name: 'PMS Compliance Tracker', path: '/vessel/pms/compliance-tracker', icon: 'CheckCircle', order: 24, isEnabled: true },
      { sectionId: 'rest-hours', name: 'Rest Hours Recording (MLC)', path: '/vessel/rest-hours', icon: 'Clock', order: 25, isEnabled: true },
      { sectionId: 'marpol', name: 'MARPOL Oil & Garbage Log', path: '/vessel/marpol', icon: 'FileCheck', order: 26, isEnabled: true },
      { sectionId: 'incidents', name: 'Near-Miss & Incident Log', path: '/vessel/incidents', icon: 'AlertTriangle', order: 27, isEnabled: true },
      { sectionId: 'watch-schedule', name: 'Watch Schedule', path: '/vessel/crew-portal/watch-schedule', icon: 'Clock', order: 28, isEnabled: true },
      { sectionId: 'muster-list', name: 'Muster List', path: '/vessel/crew-portal/muster-list', icon: 'Users', order: 29, isEnabled: true },
      { sectionId: 'cabins', name: 'Cabin Assignment', path: '/vessel/crew-portal/cabins', icon: 'Home', order: 30, isEnabled: true },
      { sectionId: 'emergency', name: 'Emergency Plan & Drills', path: '/vessel/crew-portal/emergency', icon: 'Shield', order: 31, isEnabled: true },
      { sectionId: 'ptw', name: 'Permit to Work (PTW / LOTO)', path: '/vessel/crew-portal/ptw', icon: 'FileText', order: 32, isEnabled: true },
      { sectionId: 'risk', name: 'Risk Assessment', path: '/vessel/crew-portal/risk', icon: 'AlertTriangle', order: 33, isEnabled: true },
      { sectionId: 'voyage', name: 'Voyage Planning', path: '/vessel/crew-portal/voyage', icon: 'Compass', order: 34, isEnabled: true },
      { sectionId: 'portops', name: 'Port Operations', path: '/vessel/crew-portal/portops', icon: 'Anchor', order: 35, isEnabled: true },
      { sectionId: 'noon', name: 'Noon Reports', path: '/vessel/crew-portal/noon', icon: 'FileText', order: 36, isEnabled: true },
      { sectionId: 'shipcerts', name: 'Ship Certificates', path: '/vessel/crew-portal/shipcerts', icon: 'Award', order: 37, isEnabled: true },
      { sectionId: 'officiallog', name: 'Official Log Book', path: '/vessel/crew-portal/officiallog', icon: 'BookOpen', order: 38, isEnabled: true },
      { sectionId: 'stores', name: 'Stores & Provisions', path: '/vessel/crew-portal/stores', icon: 'Boxes', order: 39, isEnabled: true },
      { sectionId: 'medical', name: 'Medical Log', path: '/vessel/crew-portal/medical', icon: 'Activity', order: 40, isEnabled: true },
      { sectionId: 'welfare', name: 'Crew Welfare & Grievance', path: '/vessel/crew-portal/welfare', icon: 'Heart', order: 41, isEnabled: true },
      { sectionId: 'shorecomm', name: 'Shore Communication Hub', path: '/vessel/crew-portal/shorecomm', icon: 'Radio', order: 42, isEnabled: true },
      { sectionId: 'pmsloginhistory', name: 'PMS Login History', path: '/vessel/crew-portal/pmsloginhistory', icon: 'History', order: 43, isEnabled: true },
      { sectionId: 'aialerts', name: 'AI Smart Alerts & Copilot', path: '/vessel/crew-portal/aialerts', icon: 'Sparkles', order: 44, isEnabled: true },
      { sectionId: 'auditlog', name: 'Vessel Audit Trail Log', path: '/vessel/crew-portal/auditlog', icon: 'Shield', order: 45, isEnabled: true },
      { sectionId: 'settings', name: 'Vessel Settings', path: '/vessel/crew-portal/settings', icon: 'Settings', order: 46, isEnabled: true },
      { sectionId: 'master-portal', name: 'Master / Captain Portal', path: '/vessel/crew-portal/1', icon: 'Crown', order: 47, isEnabled: true },
      { sectionId: 'chief-engineer-portal', name: 'Chief Engineer Portal', path: '/vessel/crew-portal/1', icon: 'Wrench', order: 48, isEnabled: true },
      { sectionId: 'chief-officer-portal', name: 'Chief Officer Portal', path: '/vessel/crew-portal/2', icon: 'Shield', order: 49, isEnabled: true },
      { sectionId: 'second-engineer-portal', name: 'Second Engineer Portal', path: '/vessel/crew-portal/2', icon: 'Wrench', order: 50, isEnabled: true },
      { sectionId: 'third-engineer-portal', name: 'Third Engineer Portal', path: '/vessel/crew-portal/3', icon: 'Wrench', order: 51, isEnabled: true },
      { sectionId: 'second-officer-portal', name: 'Second Officer Portal', path: '/vessel/crew-portal/3', icon: 'Compass', order: 52, isEnabled: true },
      { sectionId: 'third-officer-portal', name: 'Third Officer Portal', path: '/vessel/crew-portal/3', icon: 'Compass', order: 53, isEnabled: true },
      { sectionId: 'eto-portal', name: 'Electro-Technical Officer (ETO) Portal', path: '/vessel/crew-portal/3', icon: 'Zap', order: 54, isEnabled: true },
      { sectionId: 'bosun-portal', name: 'Bosun Portal', path: '/vessel/crew-portal/4', icon: 'Anchor', order: 55, isEnabled: true },
      { sectionId: 'ab-os-portal', name: 'Able / Ordinary Seaman (AB/OS) Portal', path: '/vessel/crew-portal/4', icon: 'Users', order: 56, isEnabled: true },
      { sectionId: 'cook-steward-portal', name: 'Chief Cook & Steward Portal', path: '/vessel/crew-portal/4', icon: 'Coffee', order: 57, isEnabled: true },
      { sectionId: 'oiler-wiper-portal', name: 'Oiler & Wiper Portal', path: '/vessel/crew-portal/4', icon: 'Wrench', order: 58, isEnabled: true },
    ],
  },
  {
    portalId: 'technical-hub',
    name: 'Technical Hub Dashboard',
    category: 'Technical',
    description: 'Technical Department Hub for vessel health scores, criticality analysis, and machinery oversight.',
    path: '/technical/hub',
    icon: 'Activity',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['client', 'staff', 'admin'],
    sections: [
      { sectionId: 'hub-dashboard', name: 'Hub Dashboard', path: '/technical/hub', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'vessel-health', name: 'Vessel Health Matrix', path: '/technical/hub#vessels', icon: 'Ship', order: 2, isEnabled: true },
      { sectionId: 'equipment-criticality', name: 'Equipment Criticality', path: '/technical/hub#criticality', icon: 'Package', order: 3, isEnabled: true },
      { sectionId: 'work-orders', name: 'Work Order Flow', path: '/technical/hub#work-orders', icon: 'ClipboardList', order: 4, isEnabled: true },
    ],
  },
  {
    portalId: 'hr-director',
    name: 'HR Director Portal',
    category: 'HR & Crewing',
    description: 'Human Resources executive oversight portal for maritime staffing and policy management.',
    path: '/client/hr-director',
    icon: 'Users',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['hr-director'],
    sections: hrDirectorSections,
  },
  {
    portalId: 'fleet-director',
    name: 'Fleet Director Portal',
    category: 'HR & Crewing',
    description: 'Fleet Director workstation for fleet-wide operational efficiency, schedules, and fleet readiness.',
    path: '/client/fleet-director',
    icon: 'Ship',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['fleet-director'],
    sections: fleetDirectorSections,
  },
  {
    portalId: 'md-director',
    name: 'MD Director Portal',
    category: 'HR & Crewing',
    description: 'Managing Director executive portal for corporate maritime governance and strategic approvals.',
    path: '/client/md-director',
    icon: 'Building',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['md-director'],
    sections: mdDirectorSections,
  },
  {
    portalId: 'crewing-manager',
    name: 'Crewing Manager Portal',
    category: 'HR & Crewing',
    description: 'Crewing Manager workstation for officer rotations, appraisals, and crewing authorizations.',
    path: '/client/crewing-manager',
    icon: 'Users',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['crewing-manager'],
    sections: crewingManagerSections,
  },
  {
    portalId: 'crew-supt',
    name: 'Crew Superintendent Portal',
    category: 'HR & Crewing',
    description: 'Superintendent desk for vessel-specific crew changes, flights, and port logistics.',
    path: '/client/crew-supt',
    icon: 'Users',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['crew-supt'],
    sections: crewSuptSections,
  },
  {
    portalId: 'crewing-officer',
    name: 'Crewing Officer Portal',
    category: 'HR & Crewing',
    description: 'Officer desk for day-to-day seafarer assignments, certificates, and flag endorsements.',
    path: '/client/crewing-officer',
    icon: 'User',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['crewing-officer'],
    sections: crewingOfficerSections,
  },
  {
    portalId: 'crewing-asst',
    name: 'Crewing Assistant Portal',
    category: 'HR & Crewing',
    description: 'Assistant portal for document verification, seafarer onboarding, and application tracking.',
    path: '/client/crewing-asst',
    icon: 'User',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['crewing-asst'],
    sections: crewingAssistantSections,
  },
  {
    portalId: 'tech-director',
    name: 'Technical Director Portal',
    category: 'Technical',
    description: 'Technical Director workstation for drydocking, major refits, and machinery compliance.',
    path: '/client/tech-director',
    icon: 'Activity',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['tech-director'],
    sections: [
      { sectionId: 'td-portal', name: 'Technical Director Desk', path: '/client/tech-director/td-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'drydock', name: 'Drydock Planning', path: '/client/tech-director/drydock', icon: 'Ship', order: 2, isEnabled: true },
      { sectionId: 'budgets', name: 'Technical Budgets', path: '/client/tech-director/budgets', icon: 'DollarSign', order: 3, isEnabled: true },
    ],
  },
  {
    portalId: 'tech-superintendent',
    name: 'Tech Superintendent Portal',
    category: 'Technical',
    description: 'Technical Superintendent desk for vessel maintenance, Class surveys, and defects.',
    path: '/client/tech-superintendent',
    icon: 'Activity',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['tech-superintendent'],
    sections: [
      { sectionId: 'ts-portal', name: 'Superintendent Station', path: '/client/tech-superintendent/ts-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'defects', name: 'Defect Tracking', path: '/client/tech-superintendent/defects', icon: 'AlertTriangle', order: 2, isEnabled: true },
      { sectionId: 'spares', name: 'Spares Requisition', path: '/client/tech-superintendent/spares', icon: 'Package', order: 3, isEnabled: true },
    ],
  },
  {
    portalId: 'port-captain',
    name: 'Port Captain Portal',
    category: 'Technical',
    description: 'Port Captain desk for cargo operations, port clearance, and navigation auditing.',
    path: '/client/port-captain',
    icon: 'Ship',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['port-captain'],
    sections: [
      { sectionId: 'pc-portal', name: 'Port Captain Desk', path: '/client/port-captain/pc-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'port-calls', name: 'Port Operations', path: '/client/port-captain/port-calls', icon: 'MapPin', order: 2, isEnabled: true },
      { sectionId: 'cargo', name: 'Cargo & Bunkering', path: '/client/port-captain/cargo', icon: 'Package', order: 3, isEnabled: true },
    ],
  },
  {
    portalId: 'port-engineer',
    name: 'Port Engineer Portal',
    category: 'Technical',
    description: 'Port Engineer workstation for machinery overhauls, lube oil analysis, and shipyard work.',
    path: '/client/port-engineer',
    icon: 'Activity',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['port-engineer'],
    sections: [
      { sectionId: 'to-portal', name: 'Port Engineer Station', path: '/client/port-engineer/to-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'machinery', name: 'Machinery Overhauls', path: '/client/port-engineer/machinery', icon: 'Activity', order: 2, isEnabled: true },
      { sectionId: 'work-orders', name: 'Technical Work Orders', path: '/client/port-engineer/work-orders', icon: 'ClipboardList', order: 3, isEnabled: true },
    ],
  },
  {
    portalId: 'marine-superintendent',
    name: 'Marine Superintendent Portal',
    category: 'Technical',
    description: 'Marine Superintendent desk for bridge team management, navigation audits, and nautical compliance.',
    path: '/client/marine-superintendent',
    icon: 'Ship',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['marine-superintendent'],
    sections: [
      { sectionId: 'ms-portal', name: 'Marine Superintendent Desk', path: '/client/marine-superintendent/ms-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'nav-audits', name: 'Navigation Audits', path: '/client/marine-superintendent/nav-audits', icon: 'ShieldCheck', order: 2, isEnabled: true },
    ],
  },
  {
    portalId: 'ops-manager',
    name: 'Operations Manager Portal',
    category: 'Technical',
    description: 'Operations Manager terminal for voyage planning, weather monitoring, and charterer communications.',
    path: '/client/ops-manager',
    icon: 'Activity',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['ops-manager'],
    sections: [
      { sectionId: 'ops-portal', name: 'Operations Cockpit', path: '/client/ops-manager/ops-portal', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'voyages', name: 'Voyage Tracking', path: '/client/ops-manager/voyages', icon: 'MapPin', order: 2, isEnabled: true },
    ],
  },
  {
    portalId: 'dpa',
    name: 'DPA Portal',
    category: 'QHSE',
    description: 'Designated Person Ashore workstation for direct vessel-to-management safety links and ISM.',
    path: '/client/dpa',
    icon: 'ShieldAlert',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['dpa'],
    sections: [
      { sectionId: 'dash', name: 'DPA Executive Hub', path: '/client/dpa/dash', category: 'Core', icon: 'LayoutDashboard', order: 1, isEnabled: true },
      { sectionId: 'inbox', name: 'Live Inbox', path: '/client/dpa/inbox', category: 'Core', icon: 'Mail', order: 2, isEnabled: true },
      { sectionId: 'tasks', name: 'Tasks to Managers', path: '/client/dpa/tasks', category: 'Core', icon: 'ListChecks', order: 3, isEnabled: true },
      { sectionId: 'create', name: 'Create Record', path: '/client/dpa/create', category: 'Core', icon: 'PlusSquare', order: 4, isEnabled: true },
      { sectionId: 'ism', name: 'ISM Code Compliance', path: '/client/dpa/ism', category: 'Core', icon: 'ShieldCheck', order: 5, isEnabled: true },
      { sectionId: 'sms', name: 'SMS Management', path: '/client/dpa/sms', category: 'Core', icon: 'BookOpen', order: 6, isEnabled: true },
      { sectionId: 'doc-control', name: 'Document Control', path: '/client/dpa/doc-control', category: 'Core', icon: 'FileText', order: 7, isEnabled: true },
      { sectionId: 'profile', name: 'DPA Profile', path: '/client/dpa/profile', category: 'Core', icon: 'User', order: 8, isEnabled: true },
      { sectionId: 'incidents', name: 'Incident Reports', path: '/client/dpa/incidents', category: 'Safety', icon: 'AlertTriangle', order: 9, isEnabled: true },
      { sectionId: 'near-miss', name: 'Near-Miss Reviews', path: '/client/dpa/near-miss', category: 'Safety', icon: 'Eye', order: 10, isEnabled: true },
      { sectionId: 'safety-obs', name: 'Safety Observations', path: '/client/dpa/safety-obs', category: 'Safety', icon: 'ClipboardCheck', order: 11, isEnabled: true },
      { sectionId: 'risk', name: 'Risk Assessment', path: '/client/dpa/risk', category: 'Safety', icon: 'Scale', order: 12, isEnabled: true },
      { sectionId: 'drills', name: 'Drill Management', path: '/client/dpa/drills', category: 'Safety', icon: 'Activity', order: 13, isEnabled: true },
      { sectionId: 'emergency', name: 'Emergency Response', path: '/client/dpa/emergency', category: 'Safety', icon: 'LifeBuoy', order: 14, isEnabled: true },
      { sectionId: 'ncr', name: 'NCR Register', path: '/client/dpa/ncr', category: 'Audit & Compliance', icon: 'AlertCircle', order: 15, isEnabled: true },
      { sectionId: 'int-audit', name: 'Internal Audits', path: '/client/dpa/int-audit', category: 'Audit & Compliance', icon: 'Search', order: 16, isEnabled: true },
      { sectionId: 'ext-audit', name: 'External Audits', path: '/client/dpa/ext-audit', category: 'Audit & Compliance', icon: 'Building', order: 17, isEnabled: true },
      { sectionId: 'capa', name: 'CAPA Tracker', path: '/client/dpa/capa', category: 'Audit & Compliance', icon: 'Wrench', order: 18, isEnabled: true },
      { sectionId: 'psc', name: 'Port State Control (PSC)', path: '/client/dpa/psc', category: 'Audit & Compliance', icon: 'Anchor', order: 19, isEnabled: true },
      { sectionId: 'flag', name: 'Flag State Inspections', path: '/client/dpa/flag', category: 'Audit & Compliance', icon: 'Flag', order: 20, isEnabled: true },
      { sectionId: 'compliance', name: 'STCW / MLC / Flag / PSC Compliance', path: '/client/dpa/compliance', category: 'Audit & Compliance', icon: 'CheckCircle', order: 21, isEnabled: true },
      { sectionId: 'manning', name: 'Manning Status', path: '/client/dpa/manning', category: 'Audit & Compliance', icon: 'Users', order: 22, isEnabled: true },
      { sectionId: 'class', name: 'Class Society', path: '/client/dpa/class', category: 'Audit & Compliance', icon: 'Building2', order: 23, isEnabled: true },
      { sectionId: 'fleet-vessels', name: 'Fleet Vessels Database', path: '/client/dpa/fleet-vessels', category: 'Vessel', icon: 'Ship', order: 24, isEnabled: true },
      { sectionId: 'vessel-board', name: 'Vessel Status Board', path: '/client/dpa/vessel-board', category: 'Vessel', icon: 'Ship', order: 25, isEnabled: true },
      { sectionId: 'inspections', name: 'Vessel Inspections', path: '/client/dpa/inspections', category: 'Vessel', icon: 'Search', order: 26, isEnabled: true },
      { sectionId: 'vessel-certs', name: 'Vessel Certificates', path: '/client/dpa/vessel-certs', category: 'Vessel', icon: 'FileCheck', order: 27, isEnabled: true },
      { sectionId: 'safety-equip', name: 'Safety Equipment', path: '/client/dpa/safety-equip', category: 'Vessel', icon: 'Shield', order: 28, isEnabled: true },
      { sectionId: 'environmental', name: 'Environmental & MARPOL', path: '/client/dpa/environmental', category: 'Vessel', icon: 'Leaf', order: 29, isEnabled: true },
      { sectionId: 'crew-comp', name: 'Crew Competency & Training', path: '/client/dpa/crew-comp', category: 'Management', icon: 'Award', order: 30, isEnabled: true },
      { sectionId: 'mgmt-review', name: 'Management Review (SMS Annual Review)', path: '/client/dpa/mgmt-review', category: 'Management', icon: 'Users2', order: 31, isEnabled: true },
      { sectionId: 'kpi-analytics', name: 'Safety KPI & Analytics', path: '/client/dpa/kpi-analytics', category: 'Management', icon: 'BarChart3', order: 32, isEnabled: true },
      { sectionId: 'reports', name: 'Reports Center', path: '/client/dpa/reports', category: 'Management', icon: 'FileText', order: 33, isEnabled: true },
      { sectionId: 'budget', name: 'Budget & Costs', path: '/client/dpa/budget', category: 'Management', icon: 'DollarSign', order: 34, isEnabled: true },
      { sectionId: 'approvals', name: 'Approvals Hub', path: '/client/dpa/approvals', category: 'Management', icon: 'Stamp', order: 35, isEnabled: true },
      { sectionId: 'grievance-mlc', name: 'MLC Grievances', path: '/client/dpa/grievance-mlc', category: 'Management', icon: 'Scale', order: 36, isEnabled: true },
      { sectionId: 'escalation', name: 'Escalation Hub', path: '/client/dpa/escalation', category: 'Management', icon: 'ArrowUpRight', order: 37, isEnabled: true },
      { sectionId: 'workflows', name: 'Workflows & Automation', path: '/client/dpa/workflows', category: 'Management', icon: 'GitBranch', order: 38, isEnabled: true },
      { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/dpa/escmatrix', category: 'Management', icon: 'Grid', order: 39, isEnabled: true },
      { sectionId: 'audit-log', name: 'Audit Log & History', path: '/client/dpa/audit-log', category: 'Management', icon: 'History', order: 40, isEnabled: true },
      { sectionId: 'settings', name: 'Portal Settings', path: '/client/dpa/settings', category: 'Management', icon: 'Settings', order: 41, isEnabled: true },
      { sectionId: 'allocations', name: 'Budget Allocations', path: '/client/dpa/allocations', category: 'Budget & Funds', icon: 'Coins', order: 42, isEnabled: true },
      { sectionId: 'topups', name: 'Top-ups & Transfers', path: '/client/dpa/topups', category: 'Budget & Funds', icon: 'ArrowLeftRight', order: 43, isEnabled: true },
      { sectionId: 'spend', name: 'Spend Approvals', path: '/client/dpa/spend', category: 'Budget & Funds', icon: 'CreditCard', order: 44, isEnabled: true },
      { sectionId: 'releases', name: 'Fund Releases', path: '/client/dpa/releases', category: 'Budget & Funds', icon: 'Banknote', order: 45, isEnabled: true },
      { sectionId: 'ledger', name: 'Budget Ledger', path: '/client/dpa/ledger', category: 'Budget & Funds', icon: 'BookOpen', order: 46, isEnabled: true },
    ],
  },
  {
    portalId: 'safety-manager',
    name: 'Safety Manager Portal',
    category: 'QHSE',
    description: 'Safety Manager desk for risk assessments, emergency drills, and safety inspections.',
    path: '/client/safety-manager',
    icon: 'ShieldCheck',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['safety-manager'],
    sections: [
      { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-manager/dash', category: 'Core', icon: 'LayoutDashboard', order: 1, isEnabled: true },
      { sectionId: 'approvals', name: 'Approvals', path: '/client/safety-manager/approvals', category: 'Core', icon: 'Stamp', order: 2, isEnabled: true },
      { sectionId: 'escalation', name: 'Escalation Hub', path: '/client/safety-manager/escalation', category: 'Core', icon: 'ArrowUpRight', order: 3, isEnabled: true },
      { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-manager/inbox', category: 'Core', icon: 'Mail', order: 4, isEnabled: true },
      { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-manager/workflows', category: 'Core', icon: 'GitBranch', order: 5, isEnabled: true },
      { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-manager/escmatrix', category: 'Core', icon: 'Grid', order: 6, isEnabled: true },
      { sectionId: 'incidents', name: 'Incidents & Investigations', path: '/client/safety-manager/incidents', category: 'Safety Operations', icon: 'AlertTriangle', order: 7, isEnabled: true },
      { sectionId: 'near-miss', name: 'Near Misses', path: '/client/safety-manager/near-miss', category: 'Safety Operations', icon: 'Eye', order: 8, isEnabled: true },
      { sectionId: 'observations', name: 'Safety Observations', path: '/client/safety-manager/observations', category: 'Safety Operations', icon: 'ClipboardCheck', order: 9, isEnabled: true },
      { sectionId: 'risk', name: 'Risk Assessments', path: '/client/safety-manager/risk', category: 'Safety Operations', icon: 'Scale', order: 10, isEnabled: true },
      { sectionId: 'ptw', name: 'Permit to Work', path: '/client/safety-manager/ptw', category: 'Safety Operations', icon: 'FileText', order: 11, isEnabled: true },
      { sectionId: 'drills', name: 'Drill Compliance', path: '/client/safety-manager/drills', category: 'Safety Operations', icon: 'Activity', order: 12, isEnabled: true },
      { sectionId: 'emergency', name: 'Emergency Response', path: '/client/safety-manager/emergency', category: 'Safety Operations', icon: 'LifeBuoy', order: 13, isEnabled: true },
      { sectionId: 'inspections', name: 'Vessel Safety Inspections', path: '/client/safety-manager/inspections', category: 'Inspections & Findings', icon: 'Search', order: 14, isEnabled: true },
      { sectionId: 'psc-ready', name: 'PSC Readiness (Safety)', path: '/client/safety-manager/psc-ready', category: 'Inspections & Findings', icon: 'Anchor', order: 15, isEnabled: true },
      { sectionId: 'ncr-capa', name: 'Safety NCRs & CAPA', path: '/client/safety-manager/ncr-capa', category: 'Inspections & Findings', icon: 'Wrench', order: 16, isEnabled: true },
      { sectionId: 'equipment', name: 'LSA / FFA Equipment', path: '/client/safety-manager/equipment', category: 'Equipment & Training', icon: 'Shield', order: 17, isEnabled: true },
      { sectionId: 'training', name: 'Safety Training', path: '/client/safety-manager/training', category: 'Equipment & Training', icon: 'Award', order: 18, isEnabled: true },
      { sectionId: 'bulletins', name: 'Bulletins & Campaigns', path: '/client/safety-manager/bulletins', category: 'Equipment & Training', icon: 'Bell', order: 19, isEnabled: true },
      { sectionId: 'team', name: 'My Team & Tasks', path: '/client/safety-manager/team', category: 'Management', icon: 'Users', order: 20, isEnabled: true },
      { sectionId: 'kpi', name: 'Safety KPIs', path: '/client/safety-manager/kpi', category: 'Management', icon: 'BarChart3', order: 21, isEnabled: true },
      { sectionId: 'reports', name: 'Reports', path: '/client/safety-manager/reports', category: 'Management', icon: 'FileText', order: 22, isEnabled: true },
      { sectionId: 'budget', name: 'Safety Budget', path: '/client/safety-manager/budget', category: 'Management', icon: 'DollarSign', order: 23, isEnabled: true },
      { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-manager/settings', category: 'Management', icon: 'Settings', order: 24, isEnabled: true },
      { sectionId: 'profile', name: 'My Profile', path: '/client/safety-manager/profile', category: 'Management', icon: 'User', order: 25, isEnabled: true },
    ],
  },
  {
    portalId: 'safety-supt',
    name: 'Safety Superintendent Portal',
    category: 'QHSE',
    description: 'Safety Superintendent workstation for onboard inspections and PPE oversight.',
    path: '/client/safety-supt',
    icon: 'Compass',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['safety-supt'],
    sections: [
      { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-supt/dash', category: 'Core', icon: 'LayoutDashboard', order: 1, isEnabled: true },
      { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-supt/inbox', category: 'Core', icon: 'Mail', order: 2, isEnabled: true },
      { sectionId: 'create', name: 'Create Record', path: '/client/safety-supt/create', category: 'Core', icon: 'PlusSquare', order: 3, isEnabled: true },
      { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-supt/workflows', category: 'Core', icon: 'GitBranch', order: 4, isEnabled: true },
      { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-supt/escmatrix', category: 'Core', icon: 'Grid', order: 5, isEnabled: true },
      { sectionId: 'investigations', name: 'Investigations', path: '/client/safety-supt/investigations', category: 'My Work', icon: 'FileCheck', order: 6, isEnabled: true },
      { sectionId: 'inspections', name: 'Vessel Inspections', path: '/client/safety-supt/inspections', category: 'My Work', icon: 'Search', order: 7, isEnabled: true },
      { sectionId: 'activities', name: 'Drills & Toolbox Talks', path: '/client/safety-supt/activities', category: 'My Work', icon: 'Activity', order: 8, isEnabled: true },
      { sectionId: 'risk', name: 'RA Technical Review', path: '/client/safety-supt/risk', category: 'My Work', icon: 'Scale', order: 9, isEnabled: true },
      { sectionId: 'spend', name: 'Spend Approvals ≤ $5K', path: '/client/safety-supt/spend', category: 'My Work', icon: 'DollarSign', order: 10, isEnabled: true },
      { sectionId: 'psc', name: 'Pre-PSC Readiness', path: '/client/safety-supt/psc', category: 'My Work', icon: 'Anchor', order: 11, isEnabled: true },
      { sectionId: 'team', name: 'Tasks', path: '/client/safety-supt/team', category: 'Oversight', icon: 'ListChecks', order: 12, isEnabled: true },
      { sectionId: 'incidents', name: 'Incidents', path: '/client/safety-supt/incidents', category: 'Oversight', icon: 'AlertTriangle', order: 13, isEnabled: true },
      { sectionId: 'capa', name: 'CAPA Status', path: '/client/safety-supt/capa', category: 'Oversight', icon: 'Wrench', order: 14, isEnabled: true },
      { sectionId: 'equipment', name: 'LSA / FFA Defects', path: '/client/safety-supt/equipment', category: 'Oversight', icon: 'Shield', order: 15, isEnabled: true },
      { sectionId: 'escalation', name: 'Escalations', path: '/client/safety-supt/escalation', category: 'Oversight', icon: 'ArrowUpRight', order: 16, isEnabled: true },
      { sectionId: 'reports', name: 'Reports', path: '/client/safety-supt/reports', category: 'Oversight', icon: 'BarChart3', order: 17, isEnabled: true },
      { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-supt/settings', category: 'Oversight', icon: 'Settings', order: 18, isEnabled: true },
      { sectionId: 'profile', name: 'My Profile', path: '/client/safety-supt/profile', category: 'Extra', icon: 'User', order: 19, isEnabled: true },
    ],
  },
  {
    portalId: 'fleet-safety-officer',
    name: 'Fleet Safety Officer Portal',
    category: 'QHSE',
    description: 'Safety Officer workstation for safety reporting and crew safety committee records.',
    path: '/client/fleet-safety-officer',
    icon: 'AlertTriangle',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['fleet-safety-officer'],
    sections: [
      { sectionId: 'dash', name: 'Dashboard', path: '/client/fleet-safety-officer/dash', category: 'Core', icon: 'LayoutDashboard', order: 1, isEnabled: true },
      { sectionId: 'inbox', name: 'Live Inbox', path: '/client/fleet-safety-officer/inbox', category: 'Core', icon: 'Mail', order: 2, isEnabled: true },
      { sectionId: 'tasks', name: 'Tasks', path: '/client/fleet-safety-officer/tasks', category: 'Core', icon: 'ListChecks', order: 3, isEnabled: true },
      { sectionId: 'create', name: 'Create Record', path: '/client/fleet-safety-officer/create', category: 'Core', icon: 'PlusSquare', order: 4, isEnabled: true },
      { sectionId: 'myrec', name: 'My Records', path: '/client/fleet-safety-officer/myrec', category: 'Core', icon: 'Folder', order: 5, isEnabled: true },
      { sectionId: 'workflows', name: 'Workflows', path: '/client/fleet-safety-officer/workflows', category: 'Core', icon: 'GitBranch', order: 6, isEnabled: true },
      { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/fleet-safety-officer/escmatrix', category: 'Core', icon: 'Grid', order: 7, isEnabled: true },
      { sectionId: 'incidents', name: 'Incidents', path: '/client/fleet-safety-officer/incidents', category: 'My Action Queue', icon: 'AlertTriangle', order: 8, isEnabled: true },
      { sectionId: 'near-miss', name: 'Near Misses', path: '/client/fleet-safety-officer/near-miss', category: 'My Action Queue', icon: 'Eye', order: 9, isEnabled: true },
      { sectionId: 'risk', name: 'Risk Assessments', path: '/client/fleet-safety-officer/risk', category: 'My Action Queue', icon: 'Scale', order: 10, isEnabled: true },
      { sectionId: 'ptw', name: 'Permit to Work Audits', path: '/client/fleet-safety-officer/ptw', category: 'My Action Queue', icon: 'FileText', order: 11, isEnabled: true },
      { sectionId: 'drills', name: 'Drill Records', path: '/client/fleet-safety-officer/drills', category: 'My Action Queue', icon: 'Activity', order: 12, isEnabled: true },
      { sectionId: 'capa', name: 'CAPA Verification', path: '/client/fleet-safety-officer/capa', category: 'My Action Queue', icon: 'CheckSquare', order: 13, isEnabled: true },
      { sectionId: 'inspections', name: 'Safety Inspections', path: '/client/fleet-safety-officer/inspections', category: 'Records & Registers', icon: 'Search', order: 14, isEnabled: true },
      { sectionId: 'investigations', name: 'Investigation Reports', path: '/client/fleet-safety-officer/investigations', category: 'Records & Registers', icon: 'FileCheck', order: 15, isEnabled: true },
      { sectionId: 'observations', name: 'Safety Observations', path: '/client/fleet-safety-officer/observations', category: 'Records & Registers', icon: 'ClipboardCheck', order: 16, isEnabled: true },
      { sectionId: 'equipment', name: 'LSA / FFA Equipment', path: '/client/fleet-safety-officer/equipment', category: 'Records & Registers', icon: 'Shield', order: 17, isEnabled: true },
      { sectionId: 'training', name: 'Toolbox Talks & Training', path: '/client/fleet-safety-officer/training', category: 'Records & Registers', icon: 'Award', order: 18, isEnabled: true },
      { sectionId: 'meetings', name: 'Safety Meetings', path: '/client/fleet-safety-officer/meetings', category: 'Records & Registers', icon: 'Users', order: 19, isEnabled: true },
      { sectionId: 'ppe', name: 'PPE Register', path: '/client/fleet-safety-officer/ppe', category: 'Records & Registers', icon: 'Shield', order: 20, isEnabled: true },
      { sectionId: 'bulletins', name: 'Bulletin Drafts', path: '/client/fleet-safety-officer/bulletins', category: 'Requests & Communication', icon: 'Bell', order: 21, isEnabled: true },
      { sectionId: 'ncr', name: 'NCR Requests', path: '/client/fleet-safety-officer/ncr', category: 'Requests & Communication', icon: 'AlertCircle', order: 22, isEnabled: true },
      { sectionId: 'spend', name: 'Spend Requests', path: '/client/fleet-safety-officer/spend', category: 'Requests & Communication', icon: 'DollarSign', order: 23, isEnabled: true },
      { sectionId: 'escalation', name: 'Escalations', path: '/client/fleet-safety-officer/escalation', category: 'Requests & Communication', icon: 'ArrowUpRight', order: 24, isEnabled: true },
      { sectionId: 'reports', name: 'Reports', path: '/client/fleet-safety-officer/reports', category: 'Requests & Communication', icon: 'BarChart3', order: 25, isEnabled: true },
      { sectionId: 'settings', name: 'Settings & Access', path: '/client/fleet-safety-officer/settings', category: 'Requests & Communication', icon: 'Settings', order: 26, isEnabled: true },
      { sectionId: 'profile', name: 'My Profile', path: '/client/fleet-safety-officer/profile', category: 'Management', icon: 'User', order: 27, isEnabled: true },
    ],
  },
  {
    portalId: 'safety-assistant',
    name: 'Safety Assistant Portal',
    category: 'QHSE',
    description: 'Assistant desk for filing safety certificates, drill logs, and audit records.',
    path: '/client/safety-assistant',
    icon: 'ClipboardList',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['safety-asst'],
    sections: [
      { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-assistant/dash', category: 'Core', icon: 'LayoutDashboard', order: 1, isEnabled: true },
      { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-assistant/inbox', category: 'Core', icon: 'Mail', order: 2, isEnabled: true },
      { sectionId: 'create', name: 'Data Entry', path: '/client/safety-assistant/create', category: 'Core', icon: 'PlusSquare', order: 3, isEnabled: true },
      { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-assistant/workflows', category: 'Core', icon: 'GitBranch', order: 4, isEnabled: true },
      { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-assistant/escmatrix', category: 'Core', icon: 'Grid', order: 5, isEnabled: true },
      { sectionId: 'acks', name: 'Bulletin Acknowledgements', path: '/client/safety-assistant/acks', category: 'My Tasks', icon: 'CheckCircle', order: 6, isEnabled: true },
      { sectionId: 'dreg', name: 'Drill Register', path: '/client/safety-assistant/dreg', category: 'My Tasks', icon: 'BookOpen', order: 7, isEnabled: true },
      { sectionId: 'certs', name: 'Certificate Tracker', path: '/client/safety-assistant/certs', category: 'My Tasks', icon: 'Award', order: 8, isEnabled: true },
      { sectionId: 'escalations', name: 'Escalations', path: '/client/safety-assistant/escalations', category: 'My Tasks', icon: 'ArrowUpRight', order: 9, isEnabled: true },
      { sectionId: 'tasks', name: 'My Tasks', path: '/client/safety-assistant/tasks', category: 'My Tasks', icon: 'ListChecks', order: 10, isEnabled: true },
      { sectionId: 'training', name: 'Training Records', path: '/client/safety-assistant/training', category: 'Registers', icon: 'Award', order: 11, isEnabled: true },
      { sectionId: 'ppe', name: 'PPE Register', path: '/client/safety-assistant/ppe', category: 'Registers', icon: 'Shield', order: 12, isEnabled: true },
      { sectionId: 'budget', name: 'Safety Budget (view)', path: '/client/safety-assistant/budget', category: 'Registers', icon: 'DollarSign', order: 13, isEnabled: true },
      { sectionId: 'reports', name: 'Reports', path: '/client/safety-assistant/reports', category: 'Registers', icon: 'BarChart3', order: 14, isEnabled: true },
      { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-assistant/settings', category: 'Registers', icon: 'Settings', order: 15, isEnabled: true },
      { sectionId: 'profile', name: 'My Profile', path: '/client/safety-assistant/profile', category: 'Extra', icon: 'User', order: 16, isEnabled: true },
    ],
  },
  {
    portalId: 'qhse-manager',
    name: 'QHSE Manager Portal',
    category: 'QHSE',
    description: 'Comprehensive Quality, Health, Safety, and Environment management cockpit.',
    path: '/client/qhse-manager',
    icon: 'Award',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['qhse-manager'],
    sections: [
      { sectionId: 'qm-overview', name: 'IMS Executive Overview', path: '/client/qhse-manager/qm-overview', category: 'Overview', icon: 'Award', order: 1, isEnabled: true },
      { sectionId: 'qm-audits', name: 'Internal & External Audits', path: '/client/qhse-manager/qm-audits', category: 'Compliance', icon: 'CheckSquare', order: 2, isEnabled: true },
      { sectionId: 'qm-ncr', name: 'Non-Conformity (NCR) & CAPA', path: '/client/qhse-manager/qm-ncr', category: 'Compliance', icon: 'AlertOctagon', order: 3, isEnabled: true },
      { sectionId: 'my-profile', name: 'My Profile', path: '/client/qhse-manager/my-profile', category: 'Administration', icon: 'User', order: 4, isEnabled: true },
    ],
  },
  {
    portalId: 'vetting-coordinator',
    name: 'Vetting Coordinator Portal',
    category: 'QHSE',
    description: 'Workstation for Oil Major Vetting (SIRE 2.0, CDI) and charterer approvals.',
    path: '/client/vetting-coordinator',
    icon: 'FileCheck',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['vetting-coordinator'],
    sections: [
      { sectionId: 'vc-overview', name: 'Vetting Operations Center', path: '/client/vetting-coordinator/vc-overview', category: 'Overview', icon: 'FileCheck', order: 1, isEnabled: true },
      { sectionId: 'vc-oilmajors', name: 'Oil Major Clearance Matrix', path: '/client/vetting-coordinator/vc-oilmajors', category: 'Vetting', icon: 'Award', order: 2, isEnabled: true },
      { sectionId: 'vc-capa', name: 'Vetting Responses & Observations', path: '/client/vetting-coordinator/vc-capa', category: 'Vetting', icon: 'CheckSquare', order: 3, isEnabled: true },
      { sectionId: 'my-profile', name: 'My Profile', path: '/client/vetting-coordinator/my-profile', category: 'Administration', icon: 'User', order: 4, isEnabled: true },
    ],
  },
  {
    portalId: 'psc-coordinator',
    name: 'PSC Coordinator Portal',
    category: 'QHSE',
    description: 'Port State Control readiness, deficiency prevention, and Paris/Tokyo MoU tracking.',
    path: '/client/psc-coordinator',
    icon: 'Anchor',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['psc-coordinator'],
    sections: [
      { sectionId: 'psc-overview', name: 'Global PSC Operations Hub', path: '/client/psc-coordinator/psc-overview', category: 'Overview', icon: 'Anchor', order: 1, isEnabled: true },
      { sectionId: 'psc-prearrival', name: 'Pre-Arrival PSC Checklists', path: '/client/psc-coordinator/psc-prearrival', category: 'Operations', icon: 'CheckSquare', order: 2, isEnabled: true },
      { sectionId: 'psc-analytics', name: 'Deficiency Trends & Coding', path: '/client/psc-coordinator/psc-analytics', category: 'Analytics', icon: 'BarChart2', order: 3, isEnabled: true },
      { sectionId: 'my-profile', name: 'My Profile', path: '/client/psc-coordinator/my-profile', category: 'Administration', icon: 'User', order: 4, isEnabled: true },
    ],
  },
  {
    portalId: 'env-compliance-officer',
    name: 'Env Compliance Officer Portal',
    category: 'QHSE',
    description: 'Environmental Compliance Officer workstation for MARPOL, CII, EEXI, and Ballast Water.',
    path: '/client/env-compliance-officer',
    icon: 'Leaf',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['env-compliance-officer'],
    sections: [
      { sectionId: 'eco-overview', name: 'Environmental Operations Hub', path: '/client/env-compliance-officer/eco-overview', category: 'Overview', icon: 'Leaf', order: 1, isEnabled: true },
      { sectionId: 'eco-marpol', name: 'MARPOL Annex I - VI Tracker', path: '/client/env-compliance-officer/eco-marpol', category: 'Compliance', icon: 'Shield', order: 2, isEnabled: true },
      { sectionId: 'eco-ets', name: 'EU ETS & FuelEU Maritime', path: '/client/env-compliance-officer/eco-ets', category: 'Compliance', icon: 'BarChart2', order: 3, isEnabled: true },
      { sectionId: 'eco-bwm', name: 'Ballast Water Management (BWM)', path: '/client/env-compliance-officer/eco-bwm', category: 'Operations', icon: 'Layers', order: 4, isEnabled: true },
      { sectionId: 'my-profile', name: 'My Profile', path: '/client/env-compliance-officer/my-profile', category: 'Administration', icon: 'User', order: 5, isEnabled: true },
    ],
  },
  {
    portalId: 'partner',
    name: 'External Partner Portal',
    category: 'Partner',
    description: 'Third-party agency and vendor portal for manning agents, medical clinics, and travel agencies.',
    path: '/partner',
    icon: 'Users',
    isEnabled: true,
    isProtected: false,
    allowedRoles: ['partner'],
    sections: [
      { sectionId: 'dashboard', name: 'Partner Dashboard', path: '/partner/dashboard', icon: 'Home', order: 1, isEnabled: true },
      { sectionId: 'candidates', name: 'Candidate Submission', path: '/partner/candidates', icon: 'Users', order: 2, isEnabled: true },
      { sectionId: 'documents', name: 'Shared Documents', path: '/partner/documents', icon: 'FileCheck', order: 3, isEnabled: true },
    ],
  },
];

async function ensureSuperAdminExists() {
  try {
    let admin = await Admin.findOne({ email: 'superadmin@gmail.com' });
    if (!admin) {
      // SECURITY: the initial password used to be hard-coded here, so it is public.
      // The first super admin is created only when SUPERADMIN_INITIAL_PASSWORD is
      // set in the environment. Change it after first login.
      const initialPassword = process.env.SUPERADMIN_INITIAL_PASSWORD;
      if (!initialPassword || initialPassword.length < 12) {
        console.warn('[INIT] No Super Admin exists and SUPERADMIN_INITIAL_PASSWORD (min 12 chars) is not set; skipping creation.');
        return;
      }
      admin = new Admin({
        username: 'superadmin',
        email: 'superadmin@gmail.com',
        password: initialPassword,
        fullName: 'Super Administrator',
        role: 'super_admin',
        isActive: true,
        permissions: {
          crewView: true, crewCreate: true, crewEdit: true, crewDelete: true,
          clientView: true, clientCreate: true, clientEdit: true, clientDelete: true,
          fleetVesselView: true, fleetVesselCreate: true, fleetVesselEdit: true, fleetVesselDelete: true,
          assignmentView: true, assignmentManage: true, assignmentExport: true,
          requestView: true, requestRespond: true,
          flightView: true, flightManage: true, flightApprove: true, flightDelete: true,
          reportView: true, reportExport: true,
          adminView: true, settingsView: true, settingsEdit: true,
          payrollView: true, payrollManage: true, payrollApprove: true, payrollConfig: true,
          payrollExport: true, payslipView: true,
        },
      });
      await admin.save();
      console.log('✅ [INIT] Super Admin account initialized: superadmin@gmail.com');
    } else {
      let needsSave = false;
      if (admin.role !== 'super_admin') {
        admin.role = 'super_admin';
        needsSave = true;
      }
      if (!admin.isActive) {
        admin.isActive = true;
        needsSave = true;
      }
      if (needsSave) {
        await admin.save();
        console.log('✅ [INIT] Super Admin role/status refreshed');
      }
    }
  } catch (error) {
    console.error('❌ [INIT] Failed to ensure Super Admin exists:', error.message);
  }
}

async function ensurePortalsAndSectionsSeeded() {
  try {
    const count = await PortalConfig.countDocuments();
    if (count === 0) {
      console.log('🌱 [INIT] Seeding default portals and sections...');
      for (const p of DEFAULT_PORTALS) {
        await PortalConfig.create(p);
      }
      console.log(`✅ [INIT] Seeded ${DEFAULT_PORTALS.length} default portals.`);
    } else {
      // Sync any missing portal definitions without overwriting existing changes
      for (const p of DEFAULT_PORTALS) {
        const existing = await PortalConfig.findOne({ portalId: p.portalId });
        if (!existing) {
          await PortalConfig.create(p);
          console.log(`🌱 [INIT] Added missing portal: ${p.name}`);
        } else {
          // Sync any missing sections while preserving existing ones and their status
          let modified = false;
          if (p.portalId === 'admin' && Array.isArray(existing.sections)) {
            const filtered = existing.sections.filter(
              (s) => !REMOVED_ADMIN_SECTION_IDS.has(String(s.sectionId || '').toLowerCase())
            );
            if (filtered.length !== existing.sections.length) {
              existing.sections = filtered;
              modified = true;
            }
          }
          const currentSectionIds = new Set((existing.sections || []).map((s) => s.sectionId));
          for (const s of (p.sections || [])) {
            if (!currentSectionIds.has(s.sectionId)) {
              existing.sections.push(s);
              currentSectionIds.add(s.sectionId);
              modified = true;
            }
          }
          if (modified) {
            await existing.save();
            console.log(`🌱 [INIT] Synced missing sections into ${existing.name}`);
          }
        }
      }
    }

    // Ensure system setting exists
    const settings = await SystemSetting.findOne({ key: 'global_settings' });
    if (!settings) {
      await SystemSetting.create({
        key: 'global_settings',
        maintenanceMode: false,
        allowUserRegistration: true,
        demoLoginEnabled: true,
      });
      console.log('✅ [INIT] Initialized default global system settings.');
    }
  } catch (error) {
    console.error('❌ [INIT] Failed to seed portals/sections:', error.message);
  }
}

module.exports = {
  DEFAULT_PORTALS,
  ensureSuperAdminExists,
  ensurePortalsAndSectionsSeeded,
};

