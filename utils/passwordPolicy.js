/** Crewdex password rules for staff / credential setup (documented policy). */
const PASSWORD_POLICY_DESCRIPTION =
  'At least 8 characters, including uppercase, lowercase, a number, and a special character.';

function isPasswordCompliant(password) {
  if (typeof password !== 'string' || password.length < 8) return false;
  if (!/[a-z]/.test(password)) return false;
  if (!/[A-Z]/.test(password)) return false;
  if (!/[0-9]/.test(password)) return false;
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>\/?]/.test(password)) return false;
  return true;
}

module.exports = {
  PASSWORD_POLICY_DESCRIPTION,
  isPasswordCompliant,
};
