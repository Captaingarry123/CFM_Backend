/**
 * Role helpers for Crew Change / Approval workflow.
 * Shore staff roles come from Staff.designation (HR/Crewing portal login).
 */

function normalizeRoleText(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function getDesignation(user = {}) {
  return user.staffDesignation || user.designation || '';
}

function designationIncludes(user, fragments = []) {
  const key = normalizeRoleText(getDesignation(user));
  return fragments.some((f) => key.includes(normalizeRoleText(f)));
}

function isCrewingOfficer(user) {
  return designationIncludes(user, ['crewing officer', 'crewingofficer']);
}

function isCrewingSuperintendent(user) {
  return designationIncludes(user, [
    'crew supt',
    'crew superintendent',
    'crewing superintendent',
    'crewing supt',
  ]);
}

function isCrewingManager(user) {
  return designationIncludes(user, ['crewing manager', 'crew manager']);
}

function isFleetDirector(user) {
  return designationIncludes(user, ['fleet director']);
}

function isCrewingAssistant(user) {
  return designationIncludes(user, ['crewing asst', 'crewing assistant', 'coordinator']);
}

function isSeniorCrewingOfficer(user) {
  return designationIncludes(user, ['senior crewing', 'sr crewing', 'senior officer']);
}

function isCrewingCoordinator(user) {
  return designationIncludes(user, ['crewing coordinator', 'coordinator']);
}

function isHod(user, userType) {
  if (userType === 'vessel') {
    const role = String(user?.role || '');
    return /\bhod\b|head of/i.test(role);
  }
  return designationIncludes(user, ['hod', 'head of department', 'head of dept']);
}

/** Shore crewing office (sees pending + completed). Fleet Director is not included. */
function isCrewingOffice(user) {
  return (
    isCrewingOfficer(user)
    || isSeniorCrewingOfficer(user)
    || isCrewingSuperintendent(user)
    || isCrewingManager(user)
    || isCrewingAssistant(user)
    || isCrewingCoordinator(user)
  );
}

/** F07 — create crew changes (Crewing Officer, Senior CO, Superintendent) */
function canCreateCrewChanges(user, userType) {
  if (userType === 'admin') return true;
  if (!user?.isStaff) return false;
  return (
    isCrewingOfficer(user)
    || isSeniorCrewingOfficer(user)
    || isCrewingSuperintendent(user)
  );
}

/** Shore roles that can list/view crew changes */
function canViewCrewChanges(user, userType) {
  if (userType === 'admin') return true;
  if (userType === 'vessel') return true;
  if (!user?.isStaff && (userType === 'client' || userType === 'operation')) return true;
  return (
    isCrewingOfficer(user) ||
    isCrewingSuperintendent(user) ||
    isCrewingManager(user) ||
    isFleetDirector(user) ||
    isCrewingAssistant(user) ||
    isSeniorCrewingOfficer(user) ||
    designationIncludes(user, ['md director', 'hr director', 'dpa'])
  );
}

function isVesselMaster(user, userType) {
  if (userType !== 'vessel') return false;
  const role = String(user?.role || '');
  return role === 'Vessel Master' || normalizeRoleText(role).includes('master');
}

function roleKeyForUser(user) {
  if (isCrewingManager(user)) return 'crewing_manager';
  if (isCrewingSuperintendent(user)) return 'crewing_superintendent';
  if (isFleetDirector(user)) return 'fleet_director';
  return 'other';
}

const DESIGNATION_QUERIES = {
  crewing_superintendent: [
    /crew\s*supt/i,
    /crew(ing)?\s*superintendent/i,
  ],
  crewing_manager: [/crewing\s*manager/i, /crew\s*manager/i],
  crewing_officer: [/crewing\s*officer/i],
};

function staffDesignationFilter(roleKey) {
  const patterns = DESIGNATION_QUERIES[roleKey];
  if (!patterns) return null;
  return { $or: patterns.map((p) => ({ designation: p })) };
}

module.exports = {
  normalizeRoleText,
  getDesignation,
  isCrewingOfficer,
  isCrewingSuperintendent,
  isCrewingManager,
  isFleetDirector,
  isCrewingAssistant,
  isCrewingCoordinator,
  isSeniorCrewingOfficer,
  isHod,
  isCrewingOffice,
  canViewCrewChanges,
  canCreateCrewChanges,
  isVesselMaster,
  roleKeyForUser,
  staffDesignationFilter,
};
