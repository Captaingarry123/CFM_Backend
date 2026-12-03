const fs = require('fs');
const path = require('path');

function cleanHtml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&mdash;/g, '—')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function safeLoadJson(relPath) {
  try {
    const fullPath = path.join(__dirname, relPath);
    if (fs.existsSync(fullPath)) {
      return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    }
  } catch (e) {
    // ignore
  }
  return null;
}

// 1. Crew Superintendent Sections
const csNav = safeLoadJson('../../Crewdex_Frontend/src/pages/hr-crewing/crew-supt/shared/portalNav.json');
let crewSuptSections = [];
if (csNav && csNav.sections) {
  csNav.sections.forEach(sec => {
    const cat = cleanHtml(sec.category);
    sec.items.forEach(item => {
      crewSuptSections.push({
        sectionId: item.id,
        name: cleanHtml(item.label),
        path: `/client/crew-supt/${item.id}`,
        category: cat,
        icon: item.icon || 'fa-solid fa-circle',
        isEnabled: true,
        isHidden: false,
        isRemoved: false,
        features: []
      });
    });
  });
}

// 2. Crewing Officer Sections
const coNav = safeLoadJson('../../Crewdex_Frontend/src/pages/hr-crewing/crewing-officer/shared/portalNav.json');
let crewingOfficerSections = [];
if (coNav && coNav.sections) {
  coNav.sections.forEach(sec => {
    const cat = cleanHtml(sec.category);
    sec.items.forEach(item => {
      crewingOfficerSections.push({
        sectionId: item.id,
        name: cleanHtml(item.label),
        path: `/client/crewing-officer/${item.id}`,
        category: cat,
        icon: item.icon || 'fa-solid fa-circle',
        isEnabled: true,
        isHidden: false,
        isRemoved: false,
        features: []
      });
    });
  });
}

// 3. Crewing Assistant Sections
let crewingAssistantSections = [];
try {
  const caPath = path.join(__dirname, '../../Crewdex_Frontend/src/pages/hr-crewing/crewing-asst/CrewingAssistantPortal.js');
  if (fs.existsSync(caPath)) {
    const caSrc = fs.readFileSync(caPath, 'utf8');
    const startIdxCa = caSrc.indexOf('const NAV_SECTIONS = [');
    const endIdxCa = caSrc.indexOf('];', startIdxCa);
    const caNavRaw = eval(caSrc.slice(startIdxCa + 'const NAV_SECTIONS = '.length, endIdxCa + 1));
    caNavRaw.forEach(sec => {
      const cat = cleanHtml(sec.label);
      sec.items.forEach(item => {
        crewingAssistantSections.push({
          sectionId: item.id,
          name: cleanHtml(item.label),
          path: `/client/crewing-asst/${item.id}`,
          category: cat,
          icon: `fa-solid fa-${item.icon.replace(/^fa-/, '')}`,
          isEnabled: true,
          isHidden: false,
          isRemoved: false,
          features: []
        });
      });
    });
  }
} catch (e) {}

// 4. Crewing Manager Sections
let crewingManagerSections = [];
try {
  const cmPath = path.join(__dirname, '../../Crewdex_Frontend/src/pages/hr-crewing/crewing-manager/CrewingManagerPortalDashboard.js');
  if (fs.existsSync(cmPath)) {
    const cmSrc = fs.readFileSync(cmPath, 'utf8');
    const startIdxCm = cmSrc.indexOf('const menu = [');
    const endIdxCm = cmSrc.indexOf('];', startIdxCm);
    const cmNavRaw = eval(cmSrc.slice(startIdxCm + 'const menu = '.length, endIdxCm + 1));
    cmNavRaw.forEach(sec => {
      const cat = cleanHtml(sec.label);
      sec.items.forEach(item => {
        crewingManagerSections.push({
          sectionId: item.id,
          name: cleanHtml(item.text),
          path: `/client/crewing-manager/${item.id}`,
          category: cat,
          icon: `fa-solid fa-${item.icon}`,
          isEnabled: true,
          isHidden: false,
          isRemoved: false,
          features: []
        });
      });
    });
  }
} catch (e) {}

// 5. MD Director Sections
const mdDirectorSections = [
  { sectionId: 'dashboard', name: 'Executive Dashboard', path: '/client/md-director/dashboard', category: 'My Portal', icon: 'fa-solid fa-gauge-high' },
  { sectionId: 'financials', name: 'Financial Overview', path: '/client/md-director/financials', category: 'My Portal', icon: 'fa-solid fa-chart-pie' },
  { sectionId: 'payroll', name: 'Payroll Visibility', path: '/client/md-director/payroll', category: 'My Portal', icon: 'fa-solid fa-wallet' },
  { sectionId: 'approvals', name: 'Approvals Center', path: '/client/md-director/approvals', category: 'My Portal', icon: 'fa-solid fa-clipboard-check' },
  { sectionId: 'policies-approvals', name: 'Policies / Approvals', path: '/client/md-director/policies-approvals', category: 'My Portal', icon: 'fa-solid fa-file-check' },
  { sectionId: 'direct-reports', name: 'Direct Reports', path: '/client/md-director/direct-reports', category: 'My Portal', icon: 'fa-solid fa-sitemap' },
  { sectionId: 'board-reports', name: 'Board Reports', path: '/client/md-director/board-reports', category: 'My Portal', icon: 'fa-solid fa-file-lines' },
  { sectionId: 'fleet-overview', name: 'Fleet Performance', path: '/client/md-director/fleet-overview', category: 'Fleet Oversight', icon: 'fa-solid fa-ship' },
  { sectionId: 'crew-overview', name: 'Crew Summary', path: '/client/md-director/crew-overview', category: 'Fleet Oversight', icon: 'fa-solid fa-users' },
  { sectionId: 'worldmap', name: 'World Map', path: '/client/md-director/worldmap', category: 'Fleet Oversight', icon: 'fa-solid fa-earth-americas' },
  { sectionId: 'compliance', name: 'Compliance Status', path: '/client/md-director/compliance', category: 'Risk & Compliance', icon: 'fa-solid fa-shield-halved' },
  { sectionId: 'safety', name: 'Safety & Incidents', path: '/client/md-director/safety', category: 'Risk & Compliance', icon: 'fa-solid fa-hard-hat' },
  { sectionId: 'psc', name: 'PSC Readiness', path: '/client/md-director/psc', category: 'Risk & Compliance', icon: 'fa-solid fa-anchor' },
  { sectionId: 'kpi-targets', name: 'KPI & Targets', path: '/client/md-director/kpi-targets', category: 'Strategic', icon: 'fa-solid fa-bullseye' },
  { sectionId: 'ai-insights', name: 'AI Insights', path: '/client/md-director/ai-insights', category: 'Strategic', icon: 'fa-solid fa-robot' },
  { sectionId: 'strategy', name: 'Strategic Planning', path: '/client/md-director/strategy', category: 'Strategic', icon: 'fa-solid fa-briefcase' },
  { sectionId: 'tasks-delegation', name: 'Tasks & Delegation', path: '/client/md-director/tasks-delegation', category: 'Admin', icon: 'fa-solid fa-clipboard-list' },
  { sectionId: 'audit-log', name: 'Audit Log', path: '/client/md-director/audit-log', category: 'Admin', icon: 'fa-solid fa-clock-rotate-left' },
  { sectionId: 'settings', name: 'Settings', path: '/client/md-director/settings', category: 'Admin', icon: 'fa-solid fa-gear' },
  { sectionId: 'profile', name: 'Profile', path: '/client/md-director/profile', category: 'User Profile', icon: 'fa-solid fa-user' },
  { sectionId: 'fleet-vessels', name: 'Fleet Vessels Database', path: '/client/md-director/fleet-vessels', category: 'Fleet Oversight', icon: 'fa-solid fa-ship' },
].map(s => ({ ...s, isEnabled: true, isHidden: false, isRemoved: false, features: [] }));

// 6. HR Director Sections
const hrDirectorSections = [
  { sectionId: 'dashboard', name: 'Dashboard', path: '/client/hr-director/dashboard', category: 'Overview', icon: 'fa-solid fa-gauge-high' },
  { sectionId: 'crew-db', name: 'Crew Database', path: '/client/hr-director/crew-db', category: 'Overview', icon: 'fa-solid fa-users' },
  { sectionId: 'recruitment', name: 'Recruitment & Talent', path: '/client/hr-director/recruitment', category: 'Talent Acquisition', icon: 'fa-solid fa-user-plus' },
  { sectionId: 'onboarding', name: 'Onboarding', path: '/client/hr-director/onboarding', category: 'Talent Acquisition', icon: 'fa-solid fa-clipboard-check' },
  { sectionId: 'contracts', name: 'Contracts', path: '/client/hr-director/contracts', category: 'Workforce Management', icon: 'fa-solid fa-file-signature' },
  { sectionId: 'payroll', name: 'Payroll & Benefits', path: '/client/hr-director/payroll', category: 'Workforce Management', icon: 'fa-solid fa-money-check-dollar' },
  { sectionId: 'crew-planning', name: 'Crew Planning', path: '/client/hr-director/crew-planning', category: 'Workforce Management', icon: 'fa-solid fa-calendar-days' },
  { sectionId: 'leave', name: 'Leave Management', path: '/client/hr-director/leave', category: 'Workforce Management', icon: 'fa-solid fa-plane-departure' },
  { sectionId: 'training', name: 'Training & Certs', path: '/client/hr-director/training', category: 'Development & Compliance', icon: 'fa-solid fa-graduation-cap' },
  { sectionId: 'certificates', name: 'Certificates', path: '/client/hr-director/certificates', category: 'Development & Compliance', icon: 'fa-solid fa-certificate' },
  { sectionId: 'performance', name: 'Performance', path: '/client/hr-director/performance', category: 'Development & Compliance', icon: 'fa-solid fa-chart-line' },
  { sectionId: 'compliance', name: 'Compliance & Audit', path: '/client/hr-director/compliance', category: 'Development & Compliance', icon: 'fa-solid fa-shield-halved' },
  { sectionId: 'grievances', name: 'Grievances', path: '/client/hr-director/grievances', category: 'Employee Relations', icon: 'fa-solid fa-gavel' },
  { sectionId: 'medical', name: 'Medical & Welfare', path: '/client/hr-director/medical', category: 'Employee Relations', icon: 'fa-solid fa-heart-pulse' },
  { sectionId: 'analytics', name: 'Workforce Analytics', path: '/client/hr-director/analytics', category: 'Analytics & Reports', icon: 'fa-solid fa-chart-pie' },
  { sectionId: 'reports', name: 'Reports Center', path: '/client/hr-director/reports', category: 'Analytics & Reports', icon: 'fa-solid fa-file-lines' },
  { sectionId: 'budget', name: 'Budget / Cost & Expenses', path: '/client/hr-director/budget', category: 'Analytics & Reports', icon: 'fa-solid fa-sack-dollar' },
  { sectionId: 'audit-log', name: 'Audit Log', path: '/client/hr-director/audit-log', category: 'Analytics & Reports', icon: 'fa-solid fa-clock-rotate-left' },
  { sectionId: 'approvals', name: 'Approvals Center', path: '/client/hr-director/approvals', category: 'Administration', icon: 'fa-solid fa-stamp' },
  { sectionId: 'escalation', name: 'Escalation Hub', path: '/client/hr-director/escalation', category: 'Administration', icon: 'fa-solid fa-arrow-up-right-from-square' },
  { sectionId: 'documents', name: 'Documents', path: '/client/hr-director/documents', category: 'Administration', icon: 'fa-solid fa-folder-open' },
  { sectionId: 'settings', name: 'Settings', path: '/client/hr-director/settings', category: 'Administration', icon: 'fa-solid fa-gear' },
  { sectionId: 'profile', name: 'Profile', path: '/client/hr-director/profile', category: 'User Profile', icon: 'fa-solid fa-user' },
].map(s => ({ ...s, isEnabled: true, isHidden: false, isRemoved: false, features: [] }));

// 7. Fleet Director Sections
const fleetDirectorSections = [
  { sectionId: 'dashboard', name: 'Fleet Dashboard', path: '/client/fleet-director/dashboard', category: 'My Portal', icon: 'fa-solid fa-gauge-high' },
  { sectionId: 'vessel-overview', name: 'Vessel Overview', path: '/client/fleet-director/vessel-overview', category: 'My Portal', icon: 'fa-solid fa-ship' },
  { sectionId: 'vessel-drilldown', name: 'Vessel Drill-Down', path: '/client/fleet-director/vessel-drilldown', category: 'My Portal', icon: 'fa-solid fa-magnifying-glass-chart' },
  { sectionId: 'crew-changes', name: 'Crew Changes', path: '/client/fleet-director/crew-changes', category: 'My Portal', icon: 'fa-solid fa-people-arrows' },
  { sectionId: 'approvals', name: 'Approvals', path: '/client/fleet-director/approvals', category: 'My Portal', icon: 'fa-solid fa-stamp' },
  { sectionId: 'direct-reports', name: 'Direct Reports', path: '/client/fleet-director/direct-reports', category: 'My Team', icon: 'fa-solid fa-sitemap' },
  { sectionId: 'masters', name: 'Masters (47)', path: '/client/fleet-director/masters', category: 'My Team', icon: 'fa-solid fa-user-shield' },
  { sectionId: 'superintendents', name: 'Superintendents', path: '/client/fleet-director/superintendents', category: 'My Team', icon: 'fa-solid fa-hard-hat' },
  { sectionId: 'manning', name: 'Manning Status', path: '/client/fleet-director/manning', category: 'Operations', icon: 'fa-solid fa-users' },
  { sectionId: 'rotation', name: 'Crew Rotation Planning', path: '/client/fleet-director/rotation', category: 'Operations', icon: 'fa-solid fa-rotate' },
  { sectionId: 'dry-dock', name: 'Dry Dock Schedule', path: '/client/fleet-director/dry-dock', category: 'Operations', icon: 'fa-solid fa-wrench' },
  { sectionId: 'worldmap', name: 'Fleet Map', path: '/client/fleet-director/worldmap', category: 'Operations', icon: 'fa-solid fa-earth-americas' },
  { sectionId: 'fleet-cost', name: 'Fleet OPEX', path: '/client/fleet-director/fleet-cost', category: 'Performance', icon: 'fa-solid fa-chart-pie' },
  { sectionId: 'kpi', name: 'KPI Dashboard', path: '/client/fleet-director/kpi', category: 'Performance', icon: 'fa-solid fa-bullseye' },
  { sectionId: 'cii', name: 'CII / EEXI', path: '/client/fleet-director/cii', category: 'Performance', icon: 'fa-solid fa-leaf' },
  { sectionId: 'psc', name: 'PSC Readiness', path: '/client/fleet-director/psc', category: 'Compliance & Safety', icon: 'fa-solid fa-anchor' },
  { sectionId: 'safety', name: 'Safety & Incidents', path: '/client/fleet-director/safety', category: 'Compliance & Safety', icon: 'fa-solid fa-helmet-safety' },
  { sectionId: 'certificates', name: 'Certificates', path: '/client/fleet-director/certificates', category: 'Compliance & Safety', icon: 'fa-solid fa-certificate' },
  { sectionId: 'tasks-delegation', name: 'Tasks & Delegation', path: '/client/fleet-director/tasks-delegation', category: 'Admin', icon: 'fa-solid fa-clipboard-list' },
  { sectionId: 'reports', name: 'Reports', path: '/client/fleet-director/reports', category: 'Admin', icon: 'fa-solid fa-file-lines' },
  { sectionId: 'audit-log', name: 'Audit Log', path: '/client/fleet-director/audit-log', category: 'Admin', icon: 'fa-solid fa-clock-rotate-left' },
  { sectionId: 'settings', name: 'Settings', path: '/client/fleet-director/settings', category: 'Admin', icon: 'fa-solid fa-gear' },
  { sectionId: 'profile', name: 'Profile', path: '/client/fleet-director/profile', category: 'User Profile', icon: 'fa-solid fa-user' },
].map(s => ({ ...s, isEnabled: true, isHidden: false, isRemoved: false, features: [] }));

module.exports = {
  crewSuptSections,
  crewingOfficerSections,
  crewingAssistantSections,
  crewingManagerSections,
  mdDirectorSections,
  hrDirectorSections,
  fleetDirectorSections
};

