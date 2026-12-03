const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const PortalConfig = require('../models/PortalConfig');

const QHSE_PORTAL_SECTIONS = {
  'dpa': [
    // 1. Core
    { sectionId: 'dash', name: 'DPA Executive Hub', path: '/client/dpa/dash', category: 'Core', icon: 'LayoutDashboard', order: 1 },
    { sectionId: 'inbox', name: 'Live Inbox', path: '/client/dpa/inbox', category: 'Core', icon: 'Mail', order: 2 },
    { sectionId: 'tasks', name: 'Tasks to Managers', path: '/client/dpa/tasks', category: 'Core', icon: 'ListChecks', order: 3 },
    { sectionId: 'create', name: 'Create Record', path: '/client/dpa/create', category: 'Core', icon: 'PlusSquare', order: 4 },
    { sectionId: 'ism', name: 'ISM Code Compliance', path: '/client/dpa/ism', category: 'Core', icon: 'ShieldCheck', order: 5 },
    { sectionId: 'sms', name: 'SMS Management', path: '/client/dpa/sms', category: 'Core', icon: 'BookOpen', order: 6 },
    { sectionId: 'doc-control', name: 'Document Control', path: '/client/dpa/doc-control', category: 'Core', icon: 'FileText', order: 7 },
    { sectionId: 'profile', name: 'DPA Profile', path: '/client/dpa/profile', category: 'Core', icon: 'User', order: 8 },

    // 2. Safety
    { sectionId: 'incidents', name: 'Incident Reports', path: '/client/dpa/incidents', category: 'Safety', icon: 'AlertTriangle', order: 9 },
    { sectionId: 'near-miss', name: 'Near-Miss Reviews', path: '/client/dpa/near-miss', category: 'Safety', icon: 'Eye', order: 10 },
    { sectionId: 'safety-obs', name: 'Safety Observations', path: '/client/dpa/safety-obs', category: 'Safety', icon: 'ClipboardCheck', order: 11 },
    { sectionId: 'risk', name: 'Risk Assessment', path: '/client/dpa/risk', category: 'Safety', icon: 'Scale', order: 12 },
    { sectionId: 'drills', name: 'Drill Management', path: '/client/dpa/drills', category: 'Safety', icon: 'Activity', order: 13 },
    { sectionId: 'emergency', name: 'Emergency Response', path: '/client/dpa/emergency', category: 'Safety', icon: 'LifeBuoy', order: 14 },

    // 3. Audit & Compliance
    { sectionId: 'ncr', name: 'NCR Register', path: '/client/dpa/ncr', category: 'Audit & Compliance', icon: 'AlertCircle', order: 15 },
    { sectionId: 'int-audit', name: 'Internal Audits', path: '/client/dpa/int-audit', category: 'Audit & Compliance', icon: 'Search', order: 16 },
    { sectionId: 'ext-audit', name: 'External Audits', path: '/client/dpa/ext-audit', category: 'Audit & Compliance', icon: 'Building', order: 17 },
    { sectionId: 'capa', name: 'CAPA Tracker', path: '/client/dpa/capa', category: 'Audit & Compliance', icon: 'Wrench', order: 18 },
    { sectionId: 'psc', name: 'Port State Control (PSC)', path: '/client/dpa/psc', category: 'Audit & Compliance', icon: 'Anchor', order: 19 },
    { sectionId: 'flag', name: 'Flag State Inspections', path: '/client/dpa/flag', category: 'Audit & Compliance', icon: 'Flag', order: 20 },
    { sectionId: 'compliance', name: 'STCW / MLC / Flag / PSC Compliance', path: '/client/dpa/compliance', category: 'Audit & Compliance', icon: 'CheckCircle', order: 21 },
    { sectionId: 'manning', name: 'Manning Status', path: '/client/dpa/manning', category: 'Audit & Compliance', icon: 'Users', order: 22 },
    { sectionId: 'class', name: 'Class Society', path: '/client/dpa/class', category: 'Audit & Compliance', icon: 'Building2', order: 23 },

    // 4. Vessel
    { sectionId: 'fleet-vessels', name: 'Fleet Vessels Database', path: '/client/dpa/fleet-vessels', category: 'Vessel', icon: 'Ship', order: 24 },
    { sectionId: 'vessel-board', name: 'Vessel Status Board', path: '/client/dpa/vessel-board', category: 'Vessel', icon: 'Ship', order: 25 },
    { sectionId: 'inspections', name: 'Vessel Inspections', path: '/client/dpa/inspections', category: 'Vessel', icon: 'Search', order: 26 },
    { sectionId: 'vessel-certs', name: 'Vessel Certificates', path: '/client/dpa/vessel-certs', category: 'Vessel', icon: 'FileCheck', order: 27 },
    { sectionId: 'safety-equip', name: 'Safety Equipment', path: '/client/dpa/safety-equip', category: 'Vessel', icon: 'Shield', order: 28 },
    { sectionId: 'environmental', name: 'Environmental & MARPOL', path: '/client/dpa/environmental', category: 'Vessel', icon: 'Leaf', order: 29 },

    // 5. Management
    { sectionId: 'crew-comp', name: 'Crew Competency & Training', path: '/client/dpa/crew-comp', category: 'Management', icon: 'Award', order: 30 },
    { sectionId: 'mgmt-review', name: 'Management Review (SMS Annual Review)', path: '/client/dpa/mgmt-review', category: 'Management', icon: 'Users2', order: 31 },
    { sectionId: 'kpi-analytics', name: 'Safety KPI & Analytics', path: '/client/dpa/kpi-analytics', category: 'Management', icon: 'BarChart3', order: 32 },
    { sectionId: 'reports', name: 'Reports Center', path: '/client/dpa/reports', category: 'Management', icon: 'FileText', order: 33 },
    { sectionId: 'budget', name: 'Budget & Costs', path: '/client/dpa/budget', category: 'Management', icon: 'DollarSign', order: 34 },
    { sectionId: 'approvals', name: 'Approvals Hub', path: '/client/dpa/approvals', category: 'Management', icon: 'Stamp', order: 35 },
    { sectionId: 'grievance-mlc', name: 'MLC Grievances', path: '/client/dpa/grievance-mlc', category: 'Management', icon: 'Scale', order: 36 },
    { sectionId: 'escalation', name: 'Escalation Hub', path: '/client/dpa/escalation', category: 'Management', icon: 'ArrowUpRight', order: 37 },
    { sectionId: 'workflows', name: 'Workflows & Automation', path: '/client/dpa/workflows', category: 'Management', icon: 'GitBranch', order: 38 },
    { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/dpa/escmatrix', category: 'Management', icon: 'Grid', order: 39 },
    { sectionId: 'audit-log', name: 'Audit Log & History', path: '/client/dpa/audit-log', category: 'Management', icon: 'History', order: 40 },
    { sectionId: 'settings', name: 'Portal Settings', path: '/client/dpa/settings', category: 'Management', icon: 'Settings', order: 41 },

    // 6. Budget & Funds
    { sectionId: 'allocations', name: 'Budget Allocations', path: '/client/dpa/allocations', category: 'Budget & Funds', icon: 'Coins', order: 42 },
    { sectionId: 'topups', name: 'Top-ups & Transfers', path: '/client/dpa/topups', category: 'Budget & Funds', icon: 'ArrowLeftRight', order: 43 },
    { sectionId: 'spend', name: 'Spend Approvals', path: '/client/dpa/spend', category: 'Budget & Funds', icon: 'CreditCard', order: 44 },
    { sectionId: 'releases', name: 'Fund Releases', path: '/client/dpa/releases', category: 'Budget & Funds', icon: 'Banknote', order: 45 },
    { sectionId: 'ledger', name: 'Budget Ledger', path: '/client/dpa/ledger', category: 'Budget & Funds', icon: 'BookOpen', order: 46 },
  ],

  'fleet-safety-officer': [
    // Core
    { sectionId: 'dash', name: 'Dashboard', path: '/client/fleet-safety-officer/dash', category: 'Core', icon: 'LayoutDashboard', order: 1 },
    { sectionId: 'inbox', name: 'Live Inbox', path: '/client/fleet-safety-officer/inbox', category: 'Core', icon: 'Mail', order: 2 },
    { sectionId: 'tasks', name: 'Tasks', path: '/client/fleet-safety-officer/tasks', category: 'Core', icon: 'ListChecks', order: 3 },
    { sectionId: 'create', name: 'Create Record', path: '/client/fleet-safety-officer/create', category: 'Core', icon: 'PlusSquare', order: 4 },
    { sectionId: 'myrec', name: 'My Records', path: '/client/fleet-safety-officer/myrec', category: 'Core', icon: 'Folder', order: 5 },
    { sectionId: 'workflows', name: 'Workflows', path: '/client/fleet-safety-officer/workflows', category: 'Core', icon: 'GitBranch', order: 6 },
    { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/fleet-safety-officer/escmatrix', category: 'Core', icon: 'Grid', order: 7 },

    // My Action Queue
    { sectionId: 'incidents', name: 'Incidents', path: '/client/fleet-safety-officer/incidents', category: 'My Action Queue', icon: 'AlertTriangle', order: 8 },
    { sectionId: 'near-miss', name: 'Near Misses', path: '/client/fleet-safety-officer/near-miss', category: 'My Action Queue', icon: 'Eye', order: 9 },
    { sectionId: 'risk', name: 'Risk Assessments', path: '/client/fleet-safety-officer/risk', category: 'My Action Queue', icon: 'Scale', order: 10 },
    { sectionId: 'ptw', name: 'Permit to Work Audits', path: '/client/fleet-safety-officer/ptw', category: 'My Action Queue', icon: 'FileText', order: 11 },
    { sectionId: 'drills', name: 'Drill Records', path: '/client/fleet-safety-officer/drills', category: 'My Action Queue', icon: 'Activity', order: 12 },
    { sectionId: 'capa', name: 'CAPA Verification', path: '/client/fleet-safety-officer/capa', category: 'My Action Queue', icon: 'CheckSquare', order: 13 },

    // Records & Registers
    { sectionId: 'inspections', name: 'Safety Inspections', path: '/client/fleet-safety-officer/inspections', category: 'Records & Registers', icon: 'Search', order: 14 },
    { sectionId: 'investigations', name: 'Investigation Reports', path: '/client/fleet-safety-officer/investigations', category: 'Records & Registers', icon: 'FileCheck', order: 15 },
    { sectionId: 'observations', name: 'Safety Observations', path: '/client/fleet-safety-officer/observations', category: 'Records & Registers', icon: 'ClipboardCheck', order: 16 },
    { sectionId: 'equipment', name: 'LSA / FFA Equipment', path: '/client/fleet-safety-officer/equipment', category: 'Records & Registers', icon: 'Shield', order: 17 },
    { sectionId: 'training', name: 'Toolbox Talks & Training', path: '/client/fleet-safety-officer/training', category: 'Records & Registers', icon: 'Award', order: 18 },
    { sectionId: 'meetings', name: 'Safety Meetings', path: '/client/fleet-safety-officer/meetings', category: 'Records & Registers', icon: 'Users', order: 19 },
    { sectionId: 'ppe', name: 'PPE Register', path: '/client/fleet-safety-officer/ppe', category: 'Records & Registers', icon: 'Shield', order: 20 },

    // Requests & Communication
    { sectionId: 'bulletins', name: 'Bulletin Drafts', path: '/client/fleet-safety-officer/bulletins', category: 'Requests & Communication', icon: 'Bell', order: 21 },
    { sectionId: 'ncr', name: 'NCR Requests', path: '/client/fleet-safety-officer/ncr', category: 'Requests & Communication', icon: 'AlertCircle', order: 22 },
    { sectionId: 'spend', name: 'Spend Requests', path: '/client/fleet-safety-officer/spend', category: 'Requests & Communication', icon: 'DollarSign', order: 23 },
    { sectionId: 'escalation', name: 'Escalations', path: '/client/fleet-safety-officer/escalation', category: 'Requests & Communication', icon: 'ArrowUpRight', order: 24 },
    { sectionId: 'reports', name: 'Reports', path: '/client/fleet-safety-officer/reports', category: 'Requests & Communication', icon: 'BarChart3', order: 25 },
    { sectionId: 'settings', name: 'Settings & Access', path: '/client/fleet-safety-officer/settings', category: 'Requests & Communication', icon: 'Settings', order: 26 },
    { sectionId: 'profile', name: 'My Profile', path: '/client/fleet-safety-officer/profile', category: 'Management', icon: 'User', order: 27 },
  ],

  'safety-manager': [
    // Core
    { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-manager/dash', category: 'Core', icon: 'LayoutDashboard', order: 1 },
    { sectionId: 'approvals', name: 'Approvals', path: '/client/safety-manager/approvals', category: 'Core', icon: 'Stamp', order: 2 },
    { sectionId: 'escalation', name: 'Escalation Hub', path: '/client/safety-manager/escalation', category: 'Core', icon: 'ArrowUpRight', order: 3 },
    { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-manager/inbox', category: 'Core', icon: 'Mail', order: 4 },
    { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-manager/workflows', category: 'Core', icon: 'GitBranch', order: 5 },
    { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-manager/escmatrix', category: 'Core', icon: 'Grid', order: 6 },

    // Safety Operations
    { sectionId: 'incidents', name: 'Incidents & Investigations', path: '/client/safety-manager/incidents', category: 'Safety Operations', icon: 'AlertTriangle', order: 7 },
    { sectionId: 'near-miss', name: 'Near Misses', path: '/client/safety-manager/near-miss', category: 'Safety Operations', icon: 'Eye', order: 8 },
    { sectionId: 'observations', name: 'Safety Observations', path: '/client/safety-manager/observations', category: 'Safety Operations', icon: 'ClipboardCheck', order: 9 },
    { sectionId: 'risk', name: 'Risk Assessments', path: '/client/safety-manager/risk', category: 'Safety Operations', icon: 'Scale', order: 10 },
    { sectionId: 'ptw', name: 'Permit to Work', path: '/client/safety-manager/ptw', category: 'Safety Operations', icon: 'FileText', order: 11 },
    { sectionId: 'drills', name: 'Drill Compliance', path: '/client/safety-manager/drills', category: 'Safety Operations', icon: 'Activity', order: 12 },
    { sectionId: 'emergency', name: 'Emergency Response', path: '/client/safety-manager/emergency', category: 'Safety Operations', icon: 'LifeBuoy', order: 13 },

    // Inspections & Findings
    { sectionId: 'inspections', name: 'Vessel Safety Inspections', path: '/client/safety-manager/inspections', category: 'Inspections & Findings', icon: 'Search', order: 14 },
    { sectionId: 'psc-ready', name: 'PSC Readiness (Safety)', path: '/client/safety-manager/psc-ready', category: 'Inspections & Findings', icon: 'Anchor', order: 15 },
    { sectionId: 'ncr-capa', name: 'Safety NCRs & CAPA', path: '/client/safety-manager/ncr-capa', category: 'Inspections & Findings', icon: 'Wrench', order: 16 },

    // Equipment & Training
    { sectionId: 'equipment', name: 'LSA / FFA Equipment', path: '/client/safety-manager/equipment', category: 'Equipment & Training', icon: 'Shield', order: 17 },
    { sectionId: 'training', name: 'Safety Training', path: '/client/safety-manager/training', category: 'Equipment & Training', icon: 'Award', order: 18 },
    { sectionId: 'bulletins', name: 'Bulletins & Campaigns', path: '/client/safety-manager/bulletins', category: 'Equipment & Training', icon: 'Bell', order: 19 },

    // Management
    { sectionId: 'team', name: 'My Team & Tasks', path: '/client/safety-manager/team', category: 'Management', icon: 'Users', order: 20 },
    { sectionId: 'kpi', name: 'Safety KPIs', path: '/client/safety-manager/kpi', category: 'Management', icon: 'BarChart3', order: 21 },
    { sectionId: 'reports', name: 'Reports', path: '/client/safety-manager/reports', category: 'Management', icon: 'FileText', order: 22 },
    { sectionId: 'budget', name: 'Safety Budget', path: '/client/safety-manager/budget', category: 'Management', icon: 'DollarSign', order: 23 },
    { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-manager/settings', category: 'Management', icon: 'Settings', order: 24 },
    { sectionId: 'profile', name: 'My Profile', path: '/client/safety-manager/profile', category: 'Management', icon: 'User', order: 25 },
  ],

  'safety-supt': [
    // Core
    { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-supt/dash', category: 'Core', icon: 'LayoutDashboard', order: 1 },
    { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-supt/inbox', category: 'Core', icon: 'Mail', order: 2 },
    { sectionId: 'create', name: 'Create Record', path: '/client/safety-supt/create', category: 'Core', icon: 'PlusSquare', order: 3 },
    { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-supt/workflows', category: 'Core', icon: 'GitBranch', order: 4 },
    { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-supt/escmatrix', category: 'Core', icon: 'Grid', order: 5 },

    // My Work
    { sectionId: 'investigations', name: 'Investigations', path: '/client/safety-supt/investigations', category: 'My Work', icon: 'FileCheck', order: 6 },
    { sectionId: 'inspections', name: 'Vessel Inspections', path: '/client/safety-supt/inspections', category: 'My Work', icon: 'Search', order: 7 },
    { sectionId: 'activities', name: 'Drills & Toolbox Talks', path: '/client/safety-supt/activities', category: 'My Work', icon: 'Activity', order: 8 },
    { sectionId: 'risk', name: 'RA Technical Review', path: '/client/safety-supt/risk', category: 'My Work', icon: 'Scale', order: 9 },
    { sectionId: 'spend', name: 'Spend Approvals ≤ $5K', path: '/client/safety-supt/spend', category: 'My Work', icon: 'DollarSign', order: 10 },
    { sectionId: 'psc', name: 'Pre-PSC Readiness', path: '/client/safety-supt/psc', category: 'My Work', icon: 'Anchor', order: 11 },

    // Oversight
    { sectionId: 'team', name: 'Tasks', path: '/client/safety-supt/team', category: 'Oversight', icon: 'ListChecks', order: 12 },
    { sectionId: 'incidents', name: 'Incidents', path: '/client/safety-supt/incidents', category: 'Oversight', icon: 'AlertTriangle', order: 13 },
    { sectionId: 'capa', name: 'CAPA Status', path: '/client/safety-supt/capa', category: 'Oversight', icon: 'Wrench', order: 14 },
    { sectionId: 'equipment', name: 'LSA / FFA Defects', path: '/client/safety-supt/equipment', category: 'Oversight', icon: 'Shield', order: 15 },
    { sectionId: 'escalation', name: 'Escalations', path: '/client/safety-supt/escalation', category: 'Oversight', icon: 'ArrowUpRight', order: 16 },
    { sectionId: 'reports', name: 'Reports', path: '/client/safety-supt/reports', category: 'Oversight', icon: 'BarChart3', order: 17 },
    { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-supt/settings', category: 'Oversight', icon: 'Settings', order: 18 },
    { sectionId: 'profile', name: 'My Profile', path: '/client/safety-supt/profile', category: 'Extra', icon: 'User', order: 19 },
  ],

  'safety-assistant': [
    // Core
    { sectionId: 'dash', name: 'Dashboard', path: '/client/safety-assistant/dash', category: 'Core', icon: 'LayoutDashboard', order: 1 },
    { sectionId: 'inbox', name: 'Live Inbox', path: '/client/safety-assistant/inbox', category: 'Core', icon: 'Mail', order: 2 },
    { sectionId: 'create', name: 'Data Entry', path: '/client/safety-assistant/create', category: 'Core', icon: 'PlusSquare', order: 3 },
    { sectionId: 'workflows', name: 'Workflows', path: '/client/safety-assistant/workflows', category: 'Core', icon: 'GitBranch', order: 4 },
    { sectionId: 'escmatrix', name: 'Escalation Matrix', path: '/client/safety-assistant/escmatrix', category: 'Core', icon: 'Grid', order: 5 },

    // My Tasks
    { sectionId: 'acks', name: 'Bulletin Acknowledgements', path: '/client/safety-assistant/acks', category: 'My Tasks', icon: 'CheckCircle', order: 6 },
    { sectionId: 'dreg', name: 'Drill Register', path: '/client/safety-assistant/dreg', category: 'My Tasks', icon: 'BookOpen', order: 7 },
    { sectionId: 'certs', name: 'Certificate Tracker', path: '/client/safety-assistant/certs', category: 'My Tasks', icon: 'Award', order: 8 },
    { sectionId: 'escalations', name: 'Escalations', path: '/client/safety-assistant/escalations', category: 'My Tasks', icon: 'ArrowUpRight', order: 9 },
    { sectionId: 'tasks', name: 'My Tasks', path: '/client/safety-assistant/tasks', category: 'My Tasks', icon: 'ListChecks', order: 10 },

    // Registers
    { sectionId: 'training', name: 'Training Records', path: '/client/safety-assistant/training', category: 'Registers', icon: 'Award', order: 11 },
    { sectionId: 'ppe', name: 'PPE Register', path: '/client/safety-assistant/ppe', category: 'Registers', icon: 'Shield', order: 12 },
    { sectionId: 'budget', name: 'Safety Budget (view)', path: '/client/safety-assistant/budget', category: 'Registers', icon: 'DollarSign', order: 13 },
    { sectionId: 'reports', name: 'Reports', path: '/client/safety-assistant/reports', category: 'Registers', icon: 'BarChart3', order: 14 },
    { sectionId: 'settings', name: 'Settings & Access', path: '/client/safety-assistant/settings', category: 'Registers', icon: 'Settings', order: 15 },
    { sectionId: 'profile', name: 'My Profile', path: '/client/safety-assistant/profile', category: 'Extra', icon: 'User', order: 16 },
  ],

  'qhse-manager': [
    { sectionId: 'qm-overview', name: 'IMS Executive Overview', path: '/client/qhse-manager/qm-overview', category: 'Overview', icon: 'Award', order: 1 },
    { sectionId: 'qm-audits', name: 'Internal & External Audits', path: '/client/qhse-manager/qm-audits', category: 'Compliance', icon: 'CheckSquare', order: 2 },
    { sectionId: 'qm-ncr', name: 'Non-Conformity (NCR) & CAPA', path: '/client/qhse-manager/qm-ncr', category: 'Compliance', icon: 'AlertOctagon', order: 3 },
    { sectionId: 'my-profile', name: 'My Profile', path: '/client/qhse-manager/my-profile', category: 'Administration', icon: 'User', order: 4 },
  ],

  'vetting-coordinator': [
    { sectionId: 'vc-overview', name: 'Vetting Operations Center', path: '/client/vetting-coordinator/vc-overview', category: 'Overview', icon: 'FileCheck', order: 1 },
    { sectionId: 'vc-oilmajors', name: 'Oil Major Clearance Matrix', path: '/client/vetting-coordinator/vc-oilmajors', category: 'Vetting', icon: 'Award', order: 2 },
    { sectionId: 'vc-capa', name: 'Vetting Responses & Observations', path: '/client/vetting-coordinator/vc-capa', category: 'Vetting', icon: 'CheckSquare', order: 3 },
    { sectionId: 'my-profile', name: 'My Profile', path: '/client/vetting-coordinator/my-profile', category: 'Administration', icon: 'User', order: 4 },
  ],

  'psc-coordinator': [
    { sectionId: 'psc-overview', name: 'Global PSC Operations Hub', path: '/client/psc-coordinator/psc-overview', category: 'Overview', icon: 'Anchor', order: 1 },
    { sectionId: 'psc-prearrival', name: 'Pre-Arrival PSC Checklists', path: '/client/psc-coordinator/psc-prearrival', category: 'Operations', icon: 'CheckSquare', order: 2 },
    { sectionId: 'psc-analytics', name: 'Deficiency Trends & Coding', path: '/client/psc-coordinator/psc-analytics', category: 'Analytics', icon: 'BarChart2', order: 3 },
    { sectionId: 'my-profile', name: 'My Profile', path: '/client/psc-coordinator/my-profile', category: 'Administration', icon: 'User', order: 4 },
  ],

  'env-compliance-officer': [
    { sectionId: 'eco-overview', name: 'Environmental Operations Hub', path: '/client/env-compliance-officer/eco-overview', category: 'Overview', icon: 'Leaf', order: 1 },
    { sectionId: 'eco-marpol', name: 'MARPOL Annex I - VI Tracker', path: '/client/env-compliance-officer/eco-marpol', category: 'Compliance', icon: 'Shield', order: 2 },
    { sectionId: 'eco-ets', name: 'EU ETS & FuelEU Maritime', path: '/client/env-compliance-officer/eco-ets', category: 'Compliance', icon: 'BarChart2', order: 3 },
    { sectionId: 'eco-bwm', name: 'Ballast Water Management (BWM)', path: '/client/env-compliance-officer/eco-bwm', category: 'Operations', icon: 'Layers', order: 4 },
    { sectionId: 'my-profile', name: 'My Profile', path: '/client/env-compliance-officer/my-profile', category: 'Administration', icon: 'User', order: 5 },
  ],
};

async function syncQhsePortals() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI missing from .env');
    process.exit(1);
  }

  console.log('Connecting to MongoDB Atlas...');
  await mongoose.connect(uri);
  console.log('Connected.');

  for (const [portalId, sectionsList] of Object.entries(QHSE_PORTAL_SECTIONS)) {
    let portal = await PortalConfig.findOne({ portalId });
    if (!portal) {
      console.log(`Portal ${portalId} not found in DB! Checking alternative ids...`);
      if (portalId === 'safety-assistant') {
        portal = await PortalConfig.findOne({ portalId: 'safety-asst' });
      }
    }

    if (!portal) {
      console.log(`Portal ${portalId} does not exist in DB! Creating from scratch...`);
      portal = new PortalConfig({
        portalId,
        name: portalId.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) + ' Portal',
        category: 'QHSE',
        path: `/client/${portalId}`,
        isEnabled: true,
        isProtected: false,
        sections: [],
      });
    }

    // Preserve existing statuses (like if a section was disabled, removed, or hidden)
    const existingMap = new Map();
    (portal.sections || []).forEach((sec) => {
      existingMap.set(String(sec.sectionId).toLowerCase(), sec);
    });

    const merged = sectionsList.map((sec, idx) => {
      const existing = existingMap.get(sec.sectionId.toLowerCase());
      return {
        sectionId: sec.sectionId,
        name: sec.name,
        path: sec.path,
        category: sec.category,
        icon: sec.icon,
        order: idx + 1,
        isEnabled: existing && existing.isEnabled !== undefined ? existing.isEnabled : true,
        isHidden: existing && existing.isHidden !== undefined ? existing.isHidden : false,
        isRemoved: existing && existing.isRemoved !== undefined ? existing.isRemoved : false,
        features: existing && existing.features ? existing.features : [],
      };
    });

    portal.sections = merged;
    portal.markModified('sections');
    await portal.save();
    console.log(`Synced portal [${portal.portalId}] (${portal.name}) -> ${merged.length} sections.`);
  }

  console.log('All QHSE portals successfully synced to MongoDB Atlas!');
  await mongoose.disconnect();
}

syncQhsePortals().catch((err) => {
  console.error('QHSE sync failed:', err);
  process.exit(1);
});

