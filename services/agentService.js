/**
 * F13 — Manning Agents / Port Agents / Vendors
 * One Agent record, shared across crewing portals. Client is the company record.
 */

const mongoose = require('mongoose');
const Agent = require('../models/Agent');
const Client = require('../models/Client');
const { ROLES } = require('../config/roles');
const { emitAgentEvent } = require('./socketService');

const AGENT_VIEW_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
];

const AGENT_WRITE_ROLES = [
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

const CREWING_OFFICE_ROLES = [...AGENT_VIEW_ROLES];

const AGENT_TYPES = ['manning', 'port', 'vendor'];
const AGENT_STATUSES = ['active', 'pending', 'inactive', 'renewing', 'completed'];

const PROTECTED_FIELDS = [
  'status',
  'active',
  'createdBy',
  'verified',
  'verifiedBy',
  'approvedBy',
  'approvalStatus',
  'createdAt',
  'updatedAt',
  'role',
  'agentId',
  'history',
  'companyRef',
  '_id',
  'id',
  'client',
];

const AGENT_CREATED = 'agent:created';
const AGENT_UPDATED = 'agent:updated';
const AGENT_STATUS_UPDATED = 'agent:status:updated';

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeType(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (s === 'manning' || s === 'manningagent' || s === 'manningagency') return 'manning';
  if (s === 'port' || s === 'portagent') return 'port';
  if (s === 'vendor' || s === 'vendors') return 'vendor';
  return null;
}

function normalizeStatus(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase();
  if (AGENT_STATUSES.includes(s)) return s;
  return null;
}

function parseDate(value) {
  if (value == null || value === '') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function isValidPhone(value) {
  const s = String(value || '').trim();
  if (!/^[+]?[\d\s().-]{7,20}$/.test(s)) return false;
  const digits = s.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function isValidRating(value) {
  const s = String(value || '').trim();
  if (/^[A-D][+-]?$/i.test(s)) return true;
  const numeric = s.match(/^([0-5](?:\.\d{1,2})?)(?:\s*\/\s*5)?$/);
  if (!numeric) return false;
  const n = Number(numeric[1]);
  return n >= 0 && n <= 5;
}

function isValidPlace(value) {
  return /^[A-Za-z][A-Za-z .'-]{1,79}$/.test(String(value || '').trim());
}

function normalizeRanks(raw) {
  if (raw == null || raw === '') return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  return list.map((item) => String(item || '').trim()).filter(Boolean);
}

function serializeAgent(doc, { includeHistory = false } = {}) {
  if (!doc) return null;
  const a = doc.toObject ? doc.toObject() : doc;
  const agentId = a.agentId || String(a._id);
  const row = {
    _id: a._id,
    id: agentId,
    agentId,
    type: a.type,
    name: a.name || '',
    company: a.company || a.name || '',
    companyId: a.companyRef ? String(a.companyRef) : null,
    port: a.port || '',
    country: a.country || '',
    city: a.city || '',
    phone: a.phone || '',
    email: a.email || '',
    website: a.website || '',
    contactPerson: a.contactPerson || '',
    fee: a.fee || '',
    feeStructure: a.feeStructure || '',
    contractRef: a.contractRef || '',
    contractValue: a.contractValue || '',
    contractStart: a.contractStart ? new Date(a.contractStart).toISOString().slice(0, 10) : '',
    contractEnd: a.contractEnd ? new Date(a.contractEnd).toISOString().slice(0, 10) : '',
    licenseNumber: a.licenseNumber || '',
    licenseExpiry: a.licenseExpiry ? new Date(a.licenseExpiry).toISOString().slice(0, 10) : '',
    services: a.services || '',
    exclusivity: a.exclusivity || '',
    portalAccess: a.portalAccess || '',
    rating: a.rating || '',
    ranksSupplied: Array.isArray(a.ranksSupplied) ? a.ranksSupplied : [],
    kpiTargets: a.kpiTargets || '',
    notes: a.notes || '',
    status: a.status || 'pending',
    active: a.active === true,
    vessel: a.vessel || '',
    ccId: a.ccId || '',
    assignmentDate: a.assignmentDate ? new Date(a.assignmentDate).toISOString().slice(0, 10) : '',
    crewCount: a.crewCount ?? 0,
    stage: a.stage || '',
    updates: Array.isArray(a.updates) ? a.updates : [],
    workflows: Array.isArray(a.workflows) ? a.workflows : [],
    performance: a.performance || {},
    verified: a.verified === true,
    approvalStatus: a.approvalStatus || '',
    createdBy: a.createdBy || null,
    updatedBy: a.updatedBy || null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
  if (includeHistory) row.history = Array.isArray(a.history) ? a.history : [];
  return row;
}

function stripProtected(body = {}) {
  const clean = { ...body };
  for (const key of PROTECTED_FIELDS) delete clean[key];
  return clean;
}

function pickWritableFields(body = {}) {
  const source = stripProtected(body);
  const out = {};
  const type = normalizeType(source.type);
  if (source.type !== undefined && source.type !== '' && !type) {
    throw httpError('Invalid agent type', 400);
  }
  if (type) out.type = type;

  const stringFields = [
    'name', 'company', 'port', 'country', 'city', 'phone', 'email', 'website',
    'contactPerson', 'fee', 'feeStructure', 'contractRef', 'contractValue',
    'licenseNumber', 'services', 'exclusivity', 'portalAccess', 'rating',
    'kpiTargets', 'notes', 'vessel', 'ccId', 'stage',
  ];
  for (const key of stringFields) {
    if (source[key] !== undefined) out[key] = String(source[key] ?? '').trim();
  }
  if (source.agent != null && out.name === undefined) out.name = String(source.agent).trim();
  if (out.company && !out.name) out.name = out.company;
  if (out.name && !out.company) out.company = out.name;

  if (source.contractStart !== undefined) out.contractStart = parseDate(source.contractStart);
  if (source.contractEnd !== undefined) out.contractEnd = parseDate(source.contractEnd);
  if (source.licenseExpiry !== undefined) out.licenseExpiry = parseDate(source.licenseExpiry);
  if (source.assignmentDate !== undefined) out.assignmentDate = parseDate(source.assignmentDate);
  if (source.crewCount !== undefined) {
    const n = Number(source.crewCount);
    out.crewCount = Number.isFinite(n) ? Math.max(0, n) : 0;
  }
  if (source.ranksSupplied !== undefined) out.ranksSupplied = normalizeRanks(source.ranksSupplied);
  if (source.performance && typeof source.performance === 'object') {
    out.performance = {
      score: source.performance.score != null && source.performance.score !== '' ? Number(source.performance.score) : null,
      grade: String(source.performance.grade || '').trim(),
      responseTime: String(source.performance.responseTime || '').trim(),
      accuracy: String(source.performance.accuracy || '').trim(),
      slaRisk: String(source.performance.slaRisk || '').trim(),
    };
  }
  if (Array.isArray(source.workflows)) {
    out.workflows = source.workflows.map((w) => ({
      name: String(w?.name || '').trim(),
      vessel: String(w?.vessel || '').trim(),
      stage: String(w?.stage || '').trim(),
      status: String(w?.status || 'ongoing').trim(),
      dueDate: parseDate(w?.dueDate),
    }));
  }
  return out;
}

function validateContactFields(fields, { requireName = false } = {}) {
  if (requireName && !String(fields.name || fields.company || '').trim()) {
    throw httpError('Agent name is required', 400);
  }
  if (fields.email && !isValidEmail(fields.email)) throw httpError('Invalid email', 400);
  if (fields.phone && !isValidPhone(fields.phone)) throw httpError('Invalid phone number', 400);
  if (fields.rating && !isValidRating(fields.rating)) throw httpError('Invalid rating', 400);
  if (fields.country && !isValidPlace(fields.country)) throw httpError('Invalid country', 400);
  if (fields.city && !isValidPlace(fields.city)) throw httpError('Invalid city', 400);
}

async function nextAgentId() {
  const year = new Date().getFullYear();
  const prefix = `AGT-${year}-`;
  const [agg] = await Agent.aggregate([
    { $match: { agentId: new RegExp(`^${escapeRegex(prefix)}`, 'i') } },
    {
      $project: {
        seqNum: {
          $convert: {
            input: { $arrayElemAt: [{ $split: ['$agentId', '-'] }, 2] },
            to: 'int',
            onError: 0,
            onNull: 0,
          },
        },
      },
    },
    { $group: { _id: null, maxSeq: { $max: '$seqNum' } } },
  ]);
  const seq = (agg?.maxSeq || 0) + 1;
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

async function findExistingCompany(name) {
  const companyName = String(name || '').trim();
  if (!companyName) return null;
  return Client.findOne({ companyName: new RegExp(`^${escapeRegex(companyName)}$`, 'i') })
    .select('_id companyName contactPerson email phone isActive')
    .lean();
}

function duplicateFilter(clientOid, fields) {
  return {
    client: clientOid,
    type: fields.type,
    name: new RegExp(`^${escapeRegex(fields.name)}$`, 'i'),
    country: new RegExp(`^${escapeRegex(fields.country || '')}$`, 'i'),
    city: new RegExp(`^${escapeRegex(fields.city || '')}$`, 'i'),
  };
}

function publishAgent(event, agent, clientId) {
  emitAgentEvent(event, {
    action: event === AGENT_CREATED ? 'created' : 'updated',
    clientId: String(clientId),
    agent,
  });
}

async function listAgents(clientId, query = {}, role = null) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const status = normalizeStatus(query.status);
  if (query.status && !status) throw httpError('Invalid status', 400);

  if (status === 'pending' && role !== ROLES.CREWING_MANAGER && role !== ROLES.ADMIN) {
    throw httpError('Role not permitted for this action', 403);
  }
  if (status === 'completed' && !roleAllowed(role, CREWING_OFFICE_ROLES) && role !== ROLES.ADMIN) {
    throw httpError('Role not permitted for this action', 403);
  }

  const includeHistory = String(query.includeHistory || '') === 'true' || query.includeHistory === true;
  if (includeHistory && status === 'completed' && !roleAllowed(role, CREWING_OFFICE_ROLES) && role !== ROLES.ADMIN) {
    throw httpError('Role not permitted for this action', 403);
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;
  const filter = { client: clientOid };

  const type = normalizeType(query.type);
  if (query.type && !type) throw httpError('Invalid agent type', 400);
  if (type) filter.type = type;
  if (status) filter.status = status;

  const search = String(query.search || query.q || '').trim();
  if (search) {
    const re = new RegExp(escapeRegex(search), 'i');
    filter.$or = [
      { agentId: re }, { name: re }, { company: re }, { port: re },
      { country: re }, { city: re }, { email: re }, { type: re }, { contractRef: re },
    ];
  }

  const [total, rows] = await Promise.all([
    Agent.countDocuments(filter),
    Agent.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
  ]);
  const agents = rows.map((row) => serializeAgent(row, { includeHistory: includeHistory && status === 'completed' }));
  return {
    ok: true,
    data: agents,
    agents,
    count: agents.length,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit) || 1,
  };
}

async function createAgent(clientId, body = {}, staffId = null) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const fields = pickWritableFields(body);
  const type = fields.type || 'port';
  if (!AGENT_TYPES.includes(type)) throw httpError('Invalid agent type', 400);
  fields.type = type;
  validateContactFields(fields, { requireName: true });

  const existing = await Agent.findOne(duplicateFilter(clientOid, fields));
  if (existing) {
    return { agent: serializeAgent(existing), duplicate: true, created: false };
  }

  const company = await findExistingCompany(fields.company || fields.name);
  const agentId = await nextAgentId();
  const doc = await Agent.create({
    client: clientOid,
    agentId,
    type,
    name: fields.name,
    company: fields.company || fields.name,
    companyRef: company?._id || undefined,
    port: fields.port || '',
    country: fields.country || '',
    city: fields.city || '',
    phone: fields.phone || '',
    email: fields.email || '',
    website: fields.website || '',
    contactPerson: fields.contactPerson || '',
    fee: fields.fee || '',
    feeStructure: fields.feeStructure || '',
    contractRef: fields.contractRef || '',
    contractValue: fields.contractValue || '',
    contractStart: fields.contractStart,
    contractEnd: fields.contractEnd,
    licenseNumber: fields.licenseNumber || '',
    licenseExpiry: fields.licenseExpiry,
    services: fields.services || '',
    exclusivity: fields.exclusivity || '',
    portalAccess: fields.portalAccess || '',
    rating: fields.rating || '',
    ranksSupplied: fields.ranksSupplied || [],
    kpiTargets: fields.kpiTargets || '',
    notes: fields.notes || '',
    status: 'pending',
    active: true,
    vessel: fields.vessel || '',
    ccId: fields.ccId || '',
    assignmentDate: fields.assignmentDate,
    crewCount: fields.crewCount ?? 0,
    stage: fields.stage || '',
    performance: fields.performance || {},
    workflows: fields.workflows || [],
    verified: false,
    approvalStatus: '',
    createdBy: oid(staffId) || undefined,
    updatedBy: oid(staffId) || undefined,
    history: [{ status: 'pending', active: true, note: 'created', at: new Date(), by: oid(staffId) || undefined }],
  });

  const agent = serializeAgent(doc);
  publishAgent(AGENT_CREATED, agent, clientOid);
  return { agent, duplicate: false, created: true };
}

async function updateAgent(clientId, body = {}, query = {}, staffId = null, role = null) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const agentId = body.id || body.agentId || body._id;
  if (!agentId) throw httpError('Agent id is required', 400);

  const lookup = mongoose.Types.ObjectId.isValid(agentId) && String(agentId).length === 24
    ? { $or: [{ _id: agentId }, { agentId: String(agentId) }], client: clientOid }
    : { agentId: String(agentId).trim(), client: clientOid };

  const doc = await Agent.findOne(lookup);
  if (!doc) throw httpError('Agent not found', 404);
  if (doc.status === 'completed') throw httpError('Historical records are read-only', 403);

  const previousStatus = doc.status;
  const fields = pickWritableFields(body);
  validateContactFields(fields, { requireName: false });

  if (body.action === 'verify' && role === ROLES.CREWING_MANAGER) {
    doc.status = 'completed';
    doc.verified = true;
    doc.verifiedBy = oid(staffId) || undefined;
    doc.approvalStatus = 'completed';
    doc.history.push({
      status: 'completed',
      active: doc.active === true,
      note: 'verified',
      at: new Date(),
      by: oid(staffId) || undefined,
    });
  }

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) doc[key] = value;
  }

  const updatePayload = body.update || body.agentUpdate;
  if (updatePayload && (updatePayload.message || updatePayload.title)) {
    const updateType = normalizeType(updatePayload.updateType) || normalizeType(updatePayload.type) || doc.type || 'general';
    doc.updates.push({
      updateType: updateType === 'vendor' ? 'general' : updateType,
      title: String(updatePayload.title || '').trim(),
      message: String(updatePayload.message || '').trim(),
      createdBy: oid(staffId) || undefined,
      createdAt: new Date(),
    });
  }

  doc.updatedBy = oid(staffId) || doc.updatedBy;
  await doc.save();
  const agent = serializeAgent(doc);
  publishAgent(doc.status !== previousStatus ? AGENT_STATUS_UPDATED : AGENT_UPDATED, agent, clientOid);
  return agent;
}

async function listCompanies(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const client = await Client.findById(clientOid)
    .select('companyName contactPerson email phone isActive address')
    .lean();
  if (!client) return { ok: true, data: [] };
  return {
    ok: true,
    data: [{
      companyId: String(client._id),
      name: client.companyName || '',
      contactPerson: client.contactPerson || '',
      email: client.email || '',
      phone: client.phone || '',
      address: client.address || '',
      active: client.isActive !== false,
    }],
  };
}

module.exports = {
  AGENT_VIEW_ROLES,
  AGENT_WRITE_ROLES,
  CREWING_OFFICE_ROLES,
  AGENT_TYPES,
  AGENT_STATUSES,
  AGENT_CREATED,
  AGENT_UPDATED,
  AGENT_STATUS_UPDATED,
  roleAllowed,
  listAgents,
  createAgent,
  updateAgent,
  listCompanies,
  serializeAgent,
};
