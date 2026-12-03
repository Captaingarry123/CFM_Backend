/**
 * STEP 31 — Audit Log / Activity History
 *
 * Every POST / PUT / PATCH / DELETE is recorded by middleware after the
 * business controller responds. Failed requests are logged too.
 *
 * Read: MD, Directors, DPA, Crewing Manager.
 * Audit-write errors are swallowed and never fail the original request.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const HttpAudit = require('../models/HttpAudit');
const Approval = require('../models/Approval');
const CrewChange = require('../models/CrewChange');
const Expense = require('../models/Expense');
const Travel = require('../models/Travel');
const Task = require('../models/Task');
const Payroll = require('../models/Payroll');
const { ROLES } = require('../config/roles');

const LIVE_REF_PATTERN = /^[A-Z]{2,5}-\d{4}-\d{4,6}$/;
const REF_BODY_FIELDS = [
  'referenceCode',
  'expenseCode',
  'travelCode',
  'payrollCode',
  'taskCode',
  'certificateCode',
  'activityId',
  'code',
];

const COLLECTIONS = ['HttpAudit'];

const AUDIT_READ_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.TECH_DIRECTOR,
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_COORDINATOR,
];

const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
const MAX_BODY_BYTES = 8 * 1024;

const SENSITIVE_EXACT = new Set([
  'password',
  'passwd',
  'pwd',
  'newpassword',
  'oldpassword',
  'currentpassword',
  'confirmpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'jwt',
  'authorization',
  'authtoken',
  'bearer',
  'secret',
  'apisecret',
  'apikey',
  'clientsecret',
  'privatekey',
  'sessionid',
]);

const SENSITIVE_KEY_RE = [
  /password/i,
  /\btoken\b/i,
  /secret/i,
  /authorization/i,
  /api[_-]?key/i,
  /medical/i,
  /diagnos/i,
  /bloodtype/i,
  /blood[_-]?type/i,
  /\bpeme\b/i,
  /\beng1\b/i,
  /\bml5\b/i,
  /vaccin/i,
  /prescription/i,
  /medication/i,
  /healthrecord/i,
  /health[_-]?record/i,
  /fitness/i,
  /allergy/i,
  /treatment/i,
  /anonymous.*(identit|name|id)/i,
  /grievance.*(identit|name|reporter)/i,
  /whistleblow/i,
  /complainant/i,
  /reporter(name|identity|id)/i,
  /hiddenidentity/i,
  /identityhidden/i,
];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canReadAudit(role) {
  return roleAllowed(role, AUDIT_READ_ROLES);
}

function isSensitiveKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  const compact = k.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_EXACT.has(compact)) return true;
  return SENSITIVE_KEY_RE.some((re) => re.test(k));
}

function cloneJson(value) {
  if (value == null) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Buffer.isBuffer(value)) return '[omitted]';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => cloneJson(item));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (isSensitiveKey(key)) continue;
      if (typeof child === 'function') continue;
      out[key] = cloneJson(child);
    }
    return out;
  }
  return String(value);
}

function truncateBody(value) {
  try {
    const json = JSON.stringify(value);
    if (!json) return {};
    if (json.length <= MAX_BODY_BYTES) return value == null ? {} : value;
    return { _truncated: true, preview: json.slice(0, MAX_BODY_BYTES) };
  } catch {
    return {};
  }
}

/**
 * Strip passwords, tokens, medical details, and anonymous grievance identities.
 * Sensitive keys are omitted entirely (not stored as "***").
 */
function sanitizeAuditBody(body) {
  if (body == null) return {};
  if (typeof body === 'string') {
    try {
      return sanitizeAuditBody(JSON.parse(body));
    } catch {
      return { _omitted: true };
    }
  }
  if (typeof body !== 'object') return {};
  return truncateBody(cloneJson(body)) || {};
}

function sanitizePath(rawPath) {
  const value = String(rawPath || '/').split('?')[0];
  return value || '/';
}

function extractLiveReferenceFromBody(body) {
  if (!body || typeof body !== 'object') return null;
  for (const field of REF_BODY_FIELDS) {
    const value = body[field];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (LIVE_REF_PATTERN.test(trimmed)) return trimmed;
    }
  }
  try {
    const match = JSON.stringify(body).match(/([A-Z]{2,5}-\d{4}-\d{4,6})/);
    if (match) return match[1];
  } catch {
    // ignore stringify failures
  }
  return null;
}

function extractResourceFromPath(path) {
  const clean = String(path || '').split('?')[0];
  const match = clean.match(/\/([a-f0-9]{24})(?:\/|$)/i);
  if (!match) return null;
  const id = match[1];
  if (clean.includes('/api/approvals/')) return { kind: 'approval', id };
  if (clean.includes('/api/crew-changes/')) return { kind: 'crewChange', id };
  if (clean.includes('/api/budget/')) return { kind: 'expense', id };
  if (clean.includes('/api/travel/')) return { kind: 'travel', id };
  if (clean.includes('/api/tasks/')) return { kind: 'task', id };
  if (clean.includes('/api/payroll/')) return { kind: 'payroll', id };
  return null;
}

function buildFallbackActivityId(row) {
  const year = row.createdAt ? new Date(row.createdAt).getFullYear() : new Date().getFullYear();
  const hex = String(row.id || row._id || '').replace(/\W/g, '').slice(-8) || '1';
  const seq = String((parseInt(hex, 16) % 9999) + 1).padStart(4, '0');
  return `ACT-${year}-${seq}`;
}

function resolveAuditActivityId(row, lookupMaps = {}) {
  const fromBody = extractLiveReferenceFromBody(row.body);
  if (fromBody) return fromBody;

  const resource = extractResourceFromPath(row.path);
  if (resource) {
    const code = lookupMaps[resource.kind]?.get(resource.id);
    if (code && LIVE_REF_PATTERN.test(String(code))) return String(code);
  }

  return buildFallbackActivityId(row);
}

async function enrichAuditRowsWithActivityIds(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return [];

  const idsByKind = {
    approval: new Set(),
    crewChange: new Set(),
    expense: new Set(),
    travel: new Set(),
    task: new Set(),
    payroll: new Set(),
  };

  for (const row of rows) {
    const resource = extractResourceFromPath(row.path);
    if (resource && idsByKind[resource.kind]) idsByKind[resource.kind].add(resource.id);
  }

  const toArray = (set) => [...set];
  const [approvals, crewChanges, expenses, travels, tasks, payrolls] = await Promise.all([
    idsByKind.approval.size
      ? Approval.find({ _id: { $in: toArray(idsByKind.approval) } }).select('referenceCode').lean()
      : [],
    idsByKind.crewChange.size
      ? CrewChange.find({ _id: { $in: toArray(idsByKind.crewChange) } }).select('referenceCode').lean()
      : [],
    idsByKind.expense.size
      ? Expense.find({ _id: { $in: toArray(idsByKind.expense) } }).select('expenseCode').lean()
      : [],
    idsByKind.travel.size
      ? Travel.find({ _id: { $in: toArray(idsByKind.travel) } }).select('travelCode').lean()
      : [],
    idsByKind.task.size
      ? Task.find({ _id: { $in: toArray(idsByKind.task) } }).select('taskCode').lean()
      : [],
    idsByKind.payroll.size
      ? Payroll.find({ _id: { $in: toArray(idsByKind.payroll) } }).select('payrollCode').lean()
      : [],
  ]);

  const lookupMaps = {
    approval: new Map(approvals.map((doc) => [String(doc._id), doc.referenceCode || ''])),
    crewChange: new Map(crewChanges.map((doc) => [String(doc._id), doc.referenceCode || ''])),
    expense: new Map(expenses.map((doc) => [String(doc._id), doc.expenseCode || ''])),
    travel: new Map(travels.map((doc) => [String(doc._id), doc.travelCode || ''])),
    task: new Map(tasks.map((doc) => [String(doc._id), doc.taskCode || ''])),
    payroll: new Map(payrolls.map((doc) => [String(doc._id), doc.payrollCode || ''])),
  };

  return rows.map((row) => {
    const serialized = serializeAudit(row);
    serialized.activityId = resolveAuditActivityId(serialized, lookupMaps);
    return serialized;
  });
}

function serializeAudit(doc) {
  if (!doc) return null;
  const row = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    id: String(row._id),
    activityId: row.activityId || null,
    userId: row.userId ? String(row.userId) : null,
    role: row.role || '',
    method: row.method,
    path: row.path,
    statusCode: row.statusCode,
    durationMs: row.durationMs,
    body: row.body && typeof row.body === 'object' ? row.body : {},
    createdAt: row.createdAt,
  };
}

const { emitSocketEvent } = require('./socketService');

let auditWriter = null;

function defaultAuditWriter(entry) {
  return HttpAudit.create(entry);
}

function setAuditWriter(fn) {
  auditWriter = typeof fn === 'function' ? fn : null;
}

function getAuditWriter() {
  return auditWriter || defaultAuditWriter;
}

/**
 * Persist one audit row. Errors are swallowed on purpose so the original
 * business request is never failed by audit storage.
 */
async function persistAuditEntry(entry) {
  try {
    const writer = getAuditWriter();
    const saved = await writer(entry);
    if (saved) {
      emitSocketEvent('audit:updated', {
        action: 'created',
        clientId: saved.client ? String(saved.client) : null,
        auditId: saved._id ? String(saved._id) : null,
        audit: serializeAudit(saved),
      });
    }
    return saved || null;
  } catch (err) {
    console.warn('[audit] write failed:', err && err.message ? err.message : 'unknown error');
    return null;
  }
}

function resolveActorUserId(req) {
  if (!req || !req.user) return null;
  return req.user.staffId || req.user._id || null;
}

function resolveClientId(req) {
  if (!req || !req.user) return null;
  if (req.userType === 'admin') return null;
  if (req.userType === 'vessel') {
    const vessel = req.user.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user.client || null;
  }
  return req.user._id || null;
}

function buildAuditEntryFromRequest(req, extras = {}) {
  const method = String(extras.method || req.method || '').toUpperCase();
  const statusCode = Number(extras.statusCode);
  const startedAt = Number(extras.startedAt) || Date.now();
  const durationMs = Math.max(0, Date.now() - startedAt);
  const path = sanitizePath(extras.path || req.originalUrl || req.path || '/');
  const body = sanitizeAuditBody(
    extras.body !== undefined ? extras.body : req.body
  );

  return {
    userId: resolveActorUserId(req),
    role: extras.role || req.portalRole || '',
    method,
    path,
    statusCode: Number.isFinite(statusCode) ? statusCode : 0,
    durationMs,
    body,
    client: resolveClientId(req),
    userType: req.userType || '',
  };
}

async function recordHttpAudit(req, extras = {}) {
  try {
    const method = String(extras.method || req.method || '').toUpperCase();
    if (!WRITE_METHODS.includes(method)) return null;
    const entry = buildAuditEntryFromRequest(req, extras);
    if (!entry.path) return null;
    return persistAuditEntry(entry);
  } catch (err) {
    console.warn('[audit] record failed:', err && err.message ? err.message : 'unknown error');
    return null;
  }
}

function parseHistoryQuery(query = {}) {
  const status = String(query.status || '').toLowerCase();
  const includeHistory =
    query.includeHistory === 'true'
    || query.includeHistory === true
    || status === 'completed';
  return { status, includeHistory, isPendingOnly: status === 'pending' };
}

async function listAudit(clientId, query = {}, actor = {}) {
  const role = actor.role || '';
  if (actor.userType !== 'admin' && !canReadAudit(role)) {
    const err = new Error('Not authorized to view Audit Log');
    err.status = 403;
    throw err;
  }

  const { isPendingOnly, includeHistory } = parseHistoryQuery(query);
  if (isPendingOnly && !includeHistory) {
    return {
      ok: true,
      data: [],
      meta: { total: 0, page: 1, limit: 100, note: 'Audit entries are written immediately — no pending queue' },
    };
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 100));
  const filter = {};

  if (actor.userType !== 'admin') {
    if (!clientId) {
      const err = new Error('Client context required');
      err.status = 400;
      throw err;
    }
    filter.client = clientId;
  } else if (query.client) {
    filter.client = query.client;
  }

  const andFilters = [];

  if (query.method) {
    const method = String(query.method).toUpperCase();
    if (WRITE_METHODS.includes(method)) filter.method = method;
  }

  const resultGroup = String(query.result || '').toLowerCase();
  if (resultGroup === 'success') {
    filter.statusCode = { $gte: 200, $lt: 300 };
  } else if (resultGroup === 'failed') {
    filter.statusCode = { $gte: 400 };
  } else if (query.statusCode) {
    const code = parseInt(query.statusCode, 10);
    if (Number.isFinite(code)) filter.statusCode = code;
  }

  if (query.userId) filter.userId = query.userId;

  if (query.role) {
    const roleNeedle = String(query.role).trim();
    if (roleNeedle) {
      andFilters.push({ role: { $regex: roleNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } });
    }
  }

  if (query.path) {
    const pathNeedle = String(query.path).trim();
    if (pathNeedle) {
      andFilters.push({ path: { $regex: pathNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } });
    }
  }

  const searchTerm = String(query.q || query.search || '').trim();
  if (searchTerm) {
    const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    andFilters.push({
      $or: [
        { path: { $regex: escaped, $options: 'i' } },
        { role: { $regex: escaped, $options: 'i' } },
        { method: { $regex: escaped, $options: 'i' } },
        { 'body.title': { $regex: escaped, $options: 'i' } },
        { 'body.subject': { $regex: escaped, $options: 'i' } },
        { 'body.type': { $regex: escaped, $options: 'i' } },
        { 'body.name': { $regex: escaped, $options: 'i' } },
        { 'body.action': { $regex: escaped, $options: 'i' } },
        { 'body.approvalType': { $regex: escaped, $options: 'i' } },
        { 'body.referenceCode': { $regex: escaped, $options: 'i' } },
        { 'body.expenseCode': { $regex: escaped, $options: 'i' } },
        { 'body.travelCode': { $regex: escaped, $options: 'i' } },
        { 'body.taskCode': { $regex: escaped, $options: 'i' } },
        { 'body.payrollCode': { $regex: escaped, $options: 'i' } },
      ],
    });
  }

  if (andFilters.length === 1) {
    Object.assign(filter, andFilters[0]);
  } else if (andFilters.length > 1) {
    filter.$and = andFilters;
  }

  const [rows, total] = await Promise.all([
    HttpAudit.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    HttpAudit.countDocuments(filter),
  ]);

  return {
    ok: true,
    data: await enrichAuditRowsWithActivityIds(rows),
    meta: { total, page, limit },
  };
}

function assertManualCreateForbidden() {
  const err = new Error('Role not permitted for this action');
  err.status = 403;
  throw err;
}

module.exports = {
  COLLECTIONS,
  AUDIT_READ_ROLES,
  WRITE_METHODS,
  roleAllowed,
  canReadAudit,
  parseHistoryQuery,
  assertManualCreateForbidden,
  isSensitiveKey,
  sanitizeAuditBody,
  sanitizePath,
  serializeAudit,
  setAuditWriter,
  persistAuditEntry,
  recordHttpAudit,
  buildAuditEntryFromRequest,
  listAudit,
};
