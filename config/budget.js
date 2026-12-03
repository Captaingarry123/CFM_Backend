/**
 * STEP 30 — Budget, Cost & Expenses configuration.
 *
 * MD approval threshold is configuration-driven (env / Budget document).
 * It is never hard-coded in routes or services.
 */

const EXPENSE_SCOPES = ['crewing', 'training', 'travel', 'medical', 'agent'];

/** YYYY | YYYY-MM | YYYY-Qn */
const PERIOD_PATTERN = /^(\d{4})(?:-(0[1-9]|1[0-2]|Q[1-4]))?$/;

const DEFAULT_SCOPE_ALLOCATIONS = {
  crewing: 40000,
  training: 15000,
  travel: 20000,
  medical: 10000,
  agent: 15000,
};

function defaultAllocatedUSD() {
  return EXPENSE_SCOPES.reduce(
    (sum, scope) => sum + (Number(DEFAULT_SCOPE_ALLOCATIONS[scope]) || 0),
    0
  );
}

function parseThreshold(raw, fallback) {
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return n;
  return fallback;
}

/**
 * Configured MD threshold. Env override, then optional numeric fallback from config.
 * Callers should prefer Budget.mdApprovalThresholdUSD when a document exists.
 */
function getConfiguredMdThreshold() {
  return parseThreshold(process.env.BUDGET_MD_THRESHOLD_USD, 10000);
}

/**
 * F14 travel_booking threshold. Env override, never read from the client.
 */
function getTravelApprovalThreshold() {
  return parseThreshold(process.env.TRAVEL_APPROVAL_THRESHOLD_USD, 2000);
}

function getMdApprovalThreshold(budget = null) {
  if (budget && budget.mdApprovalThresholdUSD != null && budget.mdApprovalThresholdUSD !== '') {
    return parseThreshold(budget.mdApprovalThresholdUSD, getConfiguredMdThreshold());
  }
  return getConfiguredMdThreshold();
}

function currentPeriod(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parsePeriod(raw) {
  if (raw == null || raw === '') return null;
  const value = String(raw).trim().toUpperCase();
  if (!PERIOD_PATTERN.test(value)) return null;
  return value.replace('Q', 'Q');
}

function isValidPeriod(raw) {
  return Boolean(parsePeriod(raw));
}

function isValidScope(raw) {
  return EXPENSE_SCOPES.includes(String(raw || '').trim().toLowerCase());
}

function normalizeScope(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return EXPENSE_SCOPES.includes(key) ? key : null;
}

module.exports = {
  EXPENSE_SCOPES,
  PERIOD_PATTERN,
  DEFAULT_SCOPE_ALLOCATIONS,
  defaultAllocatedUSD,
  getConfiguredMdThreshold,
  getTravelApprovalThreshold,
  getMdApprovalThreshold,
  currentPeriod,
  parsePeriod,
  isValidPeriod,
  isValidScope,
  normalizeScope,
};
