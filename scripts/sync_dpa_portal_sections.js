const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const PortalConfig = require('../models/PortalConfig');

const DPA_ALL_SECTIONS = [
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
];

async function syncDpaPortal() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI missing from .env');
    process.exit(1);
  }

  console.log('Connecting to MongoDB Atlas...');
  await mongoose.connect(uri);
  console.log('Connected.');

  let portal = await PortalConfig.findOne({ portalId: 'dpa' });
  if (!portal) {
    console.log('DPA portal does not exist in DB! Creating from scratch...');
    portal = new PortalConfig({
      portalId: 'dpa',
      name: 'DPA Portal',
      category: 'QHSE',
      description: 'Designated Person Ashore workstation for direct vessel-to-management safety links and ISM.',
      path: '/client/dpa',
      icon: 'ShieldAlert',
      isEnabled: true,
      isProtected: false,
      allowedRoles: ['dpa'],
      sections: [],
    });
  }

  // Preserve existing statuses (like if near-miss or ism was disabled/removed)
  const existingMap = new Map();
  (portal.sections || []).forEach((sec) => {
    existingMap.set(String(sec.sectionId).toLowerCase(), sec);
  });

  // Map master-review to mgmt-review if master-review existed
  if (existingMap.has('master-review') && !existingMap.has('mgmt-review')) {
    existingMap.set('mgmt-review', existingMap.get('master-review'));
  }

  const merged = DPA_ALL_SECTIONS.map((sec, idx) => {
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

  console.log(`Successfully synced DPA Portal with ${merged.length} sections!`);
  await mongoose.disconnect();
}

syncDpaPortal().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});

