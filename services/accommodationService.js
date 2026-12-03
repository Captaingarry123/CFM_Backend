/**
 * F25 — Accommodation & Cabins
 * GET/POST /api/accommodations
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const Accommodation = require('../models/Accommodation');
const { ACCOMMODATION_KINDS, ACCOMMODATION_STATUSES } = require('../models/Accommodation');
const Crew = require('../models/Crew');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { emitSocketEvent, emitAccommodationEvent } = require('./socketService');

const ACCOMMODATION_EVENTS = {
  created: 'accommodation:created',
  updated: 'accommodation:updated',
  status: 'accommodation:status:updated',
  reviewed: 'accommodation:reviewed',
  verified: 'accommodation:verified',
};

const WRITE_ROLES = [ROLES.CREWING_COORDINATOR];
const REVIEW_ROLES = [ROLES.CREWING_OFFICER, ROLES.SENIOR_CREWING_OFFICER];
const VERIFY_ROLES = [ROLES.CREWING_SUPERINTENDENT];
const READ_ROLES = [
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
  ROLES.MASTER,
];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessAccommodation(role) {
  return roleAllowed(role, READ_ROLES);
}

function normalizeLoginRoleKey(value) {
  return String(value || '').trim().toLowerCase().replace(/-/g, '_');
}

function designationAllowsRead(actor = {}) {
  const roleKey = normalizeLoginRoleKey(actor.loginRole);
  const portal = String(actor.loginPortal || '').toLowerCase();
  if (
    roleKey === 'crewing_coordinator'
    || roleKey === 'crewing_assist'
    || roleKey === 'crewing_officer'
    || roleKey === 'senior_crewing_officer'
    || roleKey === 'crewing_superintendent'
    || roleKey === 'crewing_manager'
    || portal.includes('crewing-officer')
    || portal.includes('crew-supt')
  ) {
    return true;
  }
  const d = String(actor.designation || '').toLowerCase();
  if (!d.trim()) return false;
  return (
    /coordinator/.test(d)
    || /crewing\s*officer/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /\bmaster\b/.test(d)
    || (/\bofficer\b/.test(d) && !/superintendent|chief|fleet|manager|coordinator/.test(d))
  );
}

function isFleetWideAccommodationReader(actor = {}) {
  if (actor.userType === 'admin') return true;
  if (
    roleAllowed(actor.role, [
      ROLES.CREWING_COORDINATOR,
      ROLES.CREWING_OFFICER,
      ROLES.SENIOR_CREWING_OFFICER,
      ROLES.CREWING_SUPERINTENDENT,
      ROLES.CREWING_MANAGER,
    ])
  ) {
    return true;
  }
  return designationAllowsRead(actor);
}

function canReadAccommodation(actor = {}) {
  if (actor.userType === 'admin') return true;
  if (canAccessAccommodation(actor.role)) return true;
  return designationAllowsRead(actor);
}

function designationAllowsWrite(actor = {}) {
  const roleKey = normalizeLoginRoleKey(actor.loginRole);
  if (roleKey === 'crewing_coordinator' || roleKey === 'crewing_assist') return true;
  const d = String(actor.designation || '').toLowerCase();
  return /coordinator|crewing\s*(asst|assistant)|assistant/.test(d);
}

function canWriteAccommodation(actor) {
  const role = typeof actor === 'string' ? actor : actor?.role;
  if (roleAllowed(role, WRITE_ROLES)) return true;
  if (typeof actor === 'object' && actor) return designationAllowsWrite(actor);
  return false;
}

function designationAllowsReview(actor = {}) {
  const roleKey = normalizeLoginRoleKey(actor.loginRole);
  if (roleKey === 'crewing_officer' || roleKey === 'senior_crewing_officer') return true;
  const d = String(actor.designation || '').toLowerCase();
  return (
    (/crewing\s*officer/.test(d) && !/senior/.test(d))
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
  );
}

function designationAllowsVerify(actor = {}) {
  const roleKey = normalizeLoginRoleKey(actor.loginRole);
  if (roleKey === 'crewing_superintendent') return true;
  const d = String(actor.designation || '').toLowerCase();
  return /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d);
}

function canReviewAccommodation(actor) {
  const role = typeof actor === 'string' ? actor : actor?.role;
  if (roleAllowed(role, REVIEW_ROLES)) return true;
  if (typeof actor === 'object' && actor) return designationAllowsReview(actor);
  return false;
}

function canVerifyAccommodation(actor) {
  const role = typeof actor === 'string' ? actor : actor?.role;
  if (roleAllowed(role, VERIFY_ROLES)) return true;
  if (typeof actor === 'object' && actor) return designationAllowsVerify(actor);
  return false;
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function normalizeKind(value) {
  const key = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (ACCOMMODATION_KINDS.includes(key)) return key;
  if (key === 'shore') return 'shore_accommodation';
  return '';
}

async function nextAccommodationId(clientOid) {
  const year = new Date().getFullYear();
  const prefix = `ACC-${year}-`;
  const count = await Accommodation.countDocuments({
    client: clientOid,
    accommodationId: new RegExp(`^${prefix}`),
  });
  return `${prefix}${String(count + 1).padStart(4, '0')}`;
}

function buildIdempotencyKey(clientOid, body) {
  const explicit = pickText(body.idempotencyKey, body['Idempotency-Key']);
  if (explicit) return explicit.slice(0, 120);
  const parts = [
    String(clientOid),
    normalizeKind(body.kind),
    pickText(body.vesselId, body.vessel),
    pickText(body.hotelName),
    pickText(body.cabinNo),
    pickText(body.deck),
    JSON.stringify(body.occupants || []),
  ];
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 48);
}

function clientCrewScope(clientOid) {
  return {
    $or: [
      { clientShortlists: clientOid },
      { clientCreated: true, clientShortlists: clientOid },
    ],
  };
}

async function lookupCrewForClient(clientOid, crewOid) {
  if (!crewOid) return null;
  const scoped = await Crew.findOne({ _id: crewOid, ...clientCrewScope(clientOid) })
    .select('fullName rank designation')
    .lean();
  if (scoped) return scoped;
  return Crew.findOne({ _id: crewOid }).select('fullName rank designation').lean();
}

async function resolveOccupants(clientOid, raw = []) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item) continue;
    if (typeof item === 'string' || typeof item === 'number') {
      const crewOid = oid(item);
      if (!crewOid) continue;
      const crew = await lookupCrewForClient(clientOid, crewOid);
      if (!crew) continue;
      out.push({
        crew: crewOid,
        name: crew.fullName || '',
        rank: crew.rank || crew.designation || '',
      });
      continue;
    }
    if (typeof item === 'object') {
      const crewOid = oid(item.crew || item.crewId || item.id || item._id);
      const name = pickText(item.name, item.fullName);
      const rank = pickText(item.rank, item.designation);
      if (crewOid) {
        const crew = await lookupCrewForClient(clientOid, crewOid);
        const resolvedName = name || crew?.fullName || '';
        const resolvedRank = rank || crew?.rank || crew?.designation || '';
        if (!resolvedName && !crew) continue;
        out.push({
          crew: crewOid,
          name: resolvedName,
          rank: resolvedRank,
        });
      } else if (name) {
        out.push({ crew: null, name, rank });
      }
    }
  }
  return out;
}

function serializeAccommodation(row) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  const occupants = (doc.occupants || []).map((o) => ({
    crewId: o.crew ? String(o.crew) : null,
    name: o.name || '',
    rank: o.rank || '',
  }));
  return {
    id: String(doc._id),
    _id: String(doc._id),
    accommodationId: doc.accommodationId || '',
    kind: doc.kind || '',
    vesselId: doc.vessel ? String(doc.vessel) : null,
    vessel: doc.vessel ? String(doc.vessel) : null,
    vesselName: doc.vesselName || '',
    hotelName: doc.hotelName || '',
    deck: doc.deck || '',
    cabinNo: doc.cabinNo || '',
    berths: doc.berths ?? 0,
    occupants,
    costPerNightUSD: doc.costPerNightUSD ?? 0,
    status: doc.status || 'pending',
    occupied: Boolean(doc.occupied),
    verified: Boolean(doc.verified),
    verifiedAt: doc.verifiedAt || null,
    verifiedByName: doc.verifiedByName || '',
    reviewedAt: doc.reviewedAt || null,
    reviewedByName: doc.reviewedByName || '',
    completedAt: doc.completedAt || null,
    createdByName: doc.createdByName || '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function emitAccommodationUpdated(action, clientOid, row, eventName) {
  if (!row) return;
  const record = serializeAccommodation(row);
  const payload = {
    action,
    clientId: String(clientOid),
    id: String(row._id),
    vesselId: record.vesselId || null,
    status: record.status,
    record,
  };
  const event = eventName || ACCOMMODATION_EVENTS.updated;
  emitSocketEvent(event, payload);
  emitAccommodationEvent(event, payload);
  if (event !== ACCOMMODATION_EVENTS.updated) {
    emitSocketEvent(ACCOMMODATION_EVENTS.updated, payload);
    emitAccommodationEvent(ACCOMMODATION_EVENTS.updated, payload);
  }
}

function actorCanSeePending(actor) {
  if (actor.userType === 'admin') return true;
  const roleKey = normalizeLoginRoleKey(actor.loginRole);
  if (roleKey === 'crewing_coordinator' || roleKey === 'crewing_assist') return true;
  if (actor.role === ROLES.CREWING_COORDINATOR) return true;
  return /coordinator|crewing\s*(asst|assistant)|assistant/.test(String(actor.designation || '').toLowerCase());
}

function parseLocalDateStart(isoDate) {
  const parts = String(isoDate || '').trim().split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [y, m, d] = parts;
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  return Number.isNaN(start.getTime()) ? null : start;
}

function parseLocalDateEnd(isoDate) {
  const parts = String(isoDate || '').trim().split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [y, m, d] = parts;
  const end = new Date(y, m - 1, d, 23, 59, 59, 999);
  return Number.isNaN(end.getTime()) ? null : end;
}

async function applyVesselScope(filter, clientOid, actor, query = {}) {
  const bound = actor.vesselId || actor.activeStaffVesselId;
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    if (!bound) throw httpError('Vessel context required', 403);
    filter.vessel = oid(bound);
    return;
  }
  const requested = pickText(query.vesselId, query.vessel);
  const fleetWide = isFleetWideAccommodationReader(actor);
  if (fleetWide) {
    if (!requested) return;
  } else if (requested && bound && String(requested) !== String(bound)) {
    filter.vessel = oid(bound);
    return;
  } else if (!requested) {
    return;
  }
  if (!requested) return;
  const vesselOid = oid(requested);
  if (!vesselOid) return;
  const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid }).select('name').lean();
  if (vessel?.name) {
    const name = String(vessel.name).trim();
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [{ vessel: vesselOid }, { vesselName: name }],
      },
    ];
  } else {
    filter.vessel = vesselOid;
  }
}

async function applyListFilters(filter, clientOid, query, actor) {
  const status = pickText(query.status).toLowerCase();
  const includeHistory = String(query.includeHistory || '').toLowerCase() === 'true';

  if (status && ACCOMMODATION_STATUSES.includes(status)) {
    filter.status = status;
  } else if (includeHistory) {
    filter.status = 'completed';
  } else if (!status) {
    filter.status = { $in: ['pending', 'active'] };
  }

  if (!actorCanSeePending(actor)) {
    if (filter.status === 'pending') {
      filter.status = { $in: [] };
    } else if (typeof filter.status === 'object' && Array.isArray(filter.status.$in)) {
      filter.status.$in = filter.status.$in.filter((s) => s !== 'pending');
      if (!filter.status.$in.length) {
        filter.status = { $in: ['active'] };
      }
    } else if (!filter.status || filter.status === 'pending') {
      filter.status = includeHistory ? { $in: ['completed'] } : { $in: ['active'] };
    }
  }

  const kind = normalizeKind(query.kind);
  if (kind) filter.kind = kind;

  if (query.occupied === 'true') filter.occupied = true;
  if (query.occupied === 'false') filter.occupied = false;

  const dateFrom = pickText(query.dateFrom, query.from);
  const dateTo = pickText(query.dateTo, query.to);
  if (dateFrom || dateTo) {
    filter.createdAt = {};
    if (dateFrom) {
      const start = parseLocalDateStart(dateFrom);
      if (start) filter.createdAt.$gte = start;
    }
    if (dateTo) {
      const end = parseLocalDateEnd(dateTo);
      if (end) filter.createdAt.$lte = end;
    }
    if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
  }

  await applyVesselScope(filter, clientOid, actor, query);
}

function matchesSearch(row, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  const occ = (row.occupants || []).map((o) => `${o.name} ${o.rank}`).join(' ');
  const hay = [
    row.accommodationId,
    row.kind,
    String(row.kind || '').replace(/_/g, ' '),
    row.vesselName,
    row.hotelName,
    row.deck,
    row.cabinNo,
    row.status,
    occ,
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(needle);
}

async function listAccommodations(clientId, query = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!canReadAccommodation(actor)) {
    throw httpError('Not authorized to view accommodations', 403);
  }

  const filter = { client: clientOid };
  await applyListFilters(filter, clientOid, query, actor);

  const rows = await Accommodation.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  let data = rows.map(serializeAccommodation);

  const q = pickText(query.q, query.search);
  if (q) data = data.filter((row) => matchesSearch(row, q));

  if (process.env.NODE_ENV === 'development') {
    console.log('[accommodations/list]', {
      clientId: String(clientOid),
      count: data.length,
      status: query.status || null,
      actorRole: actor.role || null,
      loginRole: actor.loginRole || null,
    });
  }

  return { ok: true, data };
}

async function validateLocation(clientOid, kind, body) {
  const vesselId = oid(body.vesselId || body.vessel);
  const hotelName = pickText(body.hotelName);
  if (kind === 'vessel') {
    if (!vesselId) throw httpError('vesselId is required for vessel accommodation', 400);
  } else if (!vesselId && !hotelName) {
    throw httpError('vesselId or hotelName is required', 400);
  }
  let vesselName = '';
  if (vesselId) {
    const vessel = await Vessel.findOne({ _id: vesselId, client: clientOid }).select('name').lean();
    if (!vessel) throw httpError('Vessel not found', 400);
    vesselName = vessel.name || '';
  }
  return { vesselId, vesselName, hotelName };
}

async function createAccommodation(clientId, body = {}, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!canWriteAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Coordinator can create accommodation records', 403);
  }

  const kind = normalizeKind(body.kind);
  if (!kind) throw httpError('kind is required', 400);

  const { vesselId, vesselName, hotelName } = await validateLocation(clientOid, kind, body);
  const occupants = await resolveOccupants(clientOid, body.occupants);
  const idempotencyKey = buildIdempotencyKey(clientOid, body);

  const duplicate = await Accommodation.findOne({
    client: clientOid,
    idempotencyKey,
    status: { $ne: 'completed' },
  });
  if (duplicate) {
    return {
      ok: true,
      created: false,
      duplicate: true,
      data: serializeAccommodation(duplicate),
    };
  }

  const berths = Number(body.berths);
  const cost = Number(body.costPerNightUSD ?? body.costPerNight);

  const doc = await Accommodation.create({
    client: clientOid,
    accommodationId: await nextAccommodationId(clientOid),
    kind,
    vessel: vesselId,
    vesselName,
    hotelName,
    deck: pickText(body.deck),
    cabinNo: pickText(body.cabinNo, body.cabin),
    berths: Number.isFinite(berths) && berths >= 0 ? berths : occupants.length || 0,
    occupants,
    costPerNightUSD: Number.isFinite(cost) && cost >= 0 ? cost : 0,
    status: 'active',
    occupied: true,
    verified: false,
    idempotencyKey,
    createdByStaffId: actor.staffId ? oid(actor.staffId) : null,
    createdByName: pickText(actor.staffName),
  });

  emitAccommodationUpdated('created', clientOid, doc, ACCOMMODATION_EVENTS.created);
  emitAccommodationUpdated('status', clientOid, doc, ACCOMMODATION_EVENTS.status);
  return { ok: true, created: true, data: serializeAccommodation(doc) };
}

async function loadOwned(clientOid, id, actor) {
  const idStr = String(id || '').trim();
  let row = null;
  const mongoId = oid(idStr);
  if (mongoId) {
    row = await Accommodation.findOne({ _id: mongoId, client: clientOid });
  }
  if (!row && /^ACC-/i.test(idStr)) {
    row = await Accommodation.findOne({ accommodationId: idStr, client: clientOid });
  }
  if (!row) throw httpError('Accommodation not found', 404);
  if (!actorCanSeePending(actor) && row.status === 'pending') {
    throw httpError('Not authorized to view this record', 403);
  }
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    const bound = oid(actor.vesselId);
    if (bound && row.vessel && String(row.vessel) !== String(bound)) {
      throw httpError('Not authorized for this vessel', 403);
    }
  }
  return row;
}

async function updateAccommodation(clientId, id, body = {}, actor = {}) {
  if (!canWriteAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Coordinator can edit accommodation records', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadOwned(clientOid, id, actor);
  if (row.status === 'completed') {
    throw httpError('Completed records cannot be edited', 400);
  }

  const kind = normalizeKind(body.kind) || row.kind;
  if (!kind) throw httpError('kind is required', 400);

  const { vesselId, vesselName, hotelName } = await validateLocation(clientOid, kind, body);
  const occupants = await resolveOccupants(clientOid, body.occupants);

  row.kind = kind;
  row.vessel = vesselId;
  row.vesselName = vesselName;
  row.hotelName = hotelName;
  row.deck = pickText(body.deck);
  row.cabinNo = pickText(body.cabinNo, body.cabin);
  if (body.berths !== undefined && body.berths !== null && body.berths !== '') {
    const berths = Number(body.berths);
    if (Number.isFinite(berths) && berths >= 0) row.berths = berths;
  }
  if (body.costPerNightUSD !== undefined || body.costPerNight !== undefined) {
    const cost = Number(body.costPerNightUSD ?? body.costPerNight);
    if (Number.isFinite(cost) && cost >= 0) row.costPerNightUSD = cost;
  }
  row.occupants = occupants;
  row.updatedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.updatedByName = pickText(actor.staffName);
  await row.save();
  emitAccommodationUpdated('updated', clientOid, row);
  return { ok: true, data: serializeAccommodation(row) };
}

async function activateAccommodation(clientId, id, actor) {
  if (!canWriteAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Coordinator can activate accommodation', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadOwned(clientOid, id, actor);
  if (row.status !== 'pending') {
    throw httpError('Only pending accommodation can be activated', 400);
  }
  row.status = 'active';
  row.occupied = true;
  row.updatedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.updatedByName = pickText(actor.staffName);
  await row.save();
  emitAccommodationUpdated('status', clientOid, row, ACCOMMODATION_EVENTS.status);
  return { ok: true, data: serializeAccommodation(row) };
}

async function completeAccommodation(clientId, id, actor) {
  if (!canWriteAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Coordinator can complete accommodation', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadOwned(clientOid, id, actor);
  if (row.status !== 'active') {
    throw httpError('Only active accommodation can be completed', 400);
  }
  row.status = 'completed';
  row.occupied = true;
  row.completedAt = new Date();
  row.updatedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.updatedByName = pickText(actor.staffName);
  await row.save();
  emitAccommodationUpdated('status', clientOid, row, ACCOMMODATION_EVENTS.status);
  return { ok: true, data: serializeAccommodation(row) };
}

async function reviewAccommodation(clientId, id, actor) {
  if (!canReviewAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Officer can review accommodation', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadOwned(clientOid, id, actor);
  if (row.status !== 'active') {
    throw httpError('Only active accommodation can be reviewed', 400);
  }
  row.reviewedAt = new Date();
  row.reviewedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.reviewedByName = pickText(actor.staffName);
  row.updatedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.updatedByName = pickText(actor.staffName);
  await row.save();
  emitAccommodationUpdated('reviewed', clientOid, row, ACCOMMODATION_EVENTS.reviewed);
  return { ok: true, data: serializeAccommodation(row) };
}

async function verifyAccommodation(clientId, id, actor) {
  if (!canVerifyAccommodation(actor) && actor.userType !== 'admin') {
    throw httpError('Only Crewing Superintendent can verify accommodation', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadOwned(clientOid, id, actor);
  if (row.status !== 'active') {
    throw httpError('Only active accommodation can be verified', 400);
  }
  row.verified = true;
  row.verifiedAt = new Date();
  row.verifiedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.verifiedByName = pickText(actor.staffName);
  row.updatedByStaffId = actor.staffId ? oid(actor.staffId) : null;
  row.updatedByName = pickText(actor.staffName);
  await row.save();
  emitAccommodationUpdated('verified', clientOid, row, ACCOMMODATION_EVENTS.verified);
  return { ok: true, data: serializeAccommodation(row) };
}

module.exports = {
  ACCOMMODATION_EVENTS,
  ACCOMMODATION_KINDS,
  ACCOMMODATION_STATUSES,
  READ_ROLES,
  WRITE_ROLES,
  canAccessAccommodation,
  canReadAccommodation,
  canWriteAccommodation,
  canReviewAccommodation,
  canVerifyAccommodation,
  listAccommodations,
  createAccommodation,
  updateAccommodation,
  activateAccommodation,
  completeAccommodation,
  reviewAccommodation,
  verifyAccommodation,
  serializeAccommodation,
};
