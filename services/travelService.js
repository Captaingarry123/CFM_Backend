/**
 * STEP 20 — Travel, Visa & Logistics (Phase 1)
 *
 * Shared Travel collection. New Booking / Entry Permits / Visa Application /
 * SkyNav / Issued Itineraries all mutate the same records. Connected portals
 * never get a copy.
 *
 *   GET  /api/travel
 *   GET  /api/travel?status=active
 *   GET  /api/travel?status=pending
 *   GET  /api/travel?page=&limit=
 *   GET  /api/travel?includeHistory=true
 *   POST /api/travel
 *
 * Write: Officer, Coordinator
 * Read:  Crew Superintendent, Crew Manager, Master, Senior Officer,
 *        Officer, Coordinator
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const Travel = require('../models/Travel');
const { TRAVEL_DIRECTIONS, VISA_STATUSES } = require('../models/Travel');
const Crew = require('../models/Crew');
const CrewChange = require('../models/CrewChange');
const { ROLES } = require('../config/roles');
const { getTravelApprovalThreshold } = require('../config/budget');
const { emitSocketEvent, emitTravelEvent } = require('./socketService');

const TRAVEL_EVENTS = {
  created: 'travel:created',
  updated: 'travel:updated',
  status: 'travel:status:updated',
  approval: 'travel:approval:updated',
  booking: 'travel:booking:updated',
  visa: 'travel:visa:updated',
};

function emitTravelUpdated(action, clientOid, row, eventName) {
  if (!row) return;
  const record = serializeTravel(row);
  const payload = {
    action,
    clientId: String(clientOid),
    id: String(row._id),
    vesselId: record.vessel || null,
    status: record.status,
    record,
  };
  const event = eventName || TRAVEL_EVENTS.updated;
  emitSocketEvent(event, {
    action,
    clientId: payload.clientId,
    id: payload.id,
    vesselId: payload.vesselId,
    status: payload.status,
  });
  if (event !== TRAVEL_EVENTS.updated) {
    emitSocketEvent(TRAVEL_EVENTS.updated, {
      action,
      clientId: payload.clientId,
      id: payload.id,
      vesselId: payload.vesselId,
      status: payload.status,
    });
  }
  emitTravelEvent(event, payload);
  if (event !== TRAVEL_EVENTS.updated) emitTravelEvent(TRAVEL_EVENTS.updated, payload);
}

const TRAVEL_WRITE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const TRAVEL_VISA_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.SENIOR_CREWING_OFFICER,
];

const TRAVEL_BOOK_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.SENIOR_CREWING_OFFICER,
];

const TRAVEL_HOTEL_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const TRAVEL_SUBMIT_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const TRAVEL_READ_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
  ROLES.MASTER,
];

const COLLECTIONS = ['Travel'];

const HISTORY_STATUSES = ['completed', 'cancelled'];
const ACTIVE_STATUSES = ['active', 'booked'];
const PENDING_STATUSES = ['pending', 'draft'];
const TERMINAL_STATUSES = ['completed', 'cancelled'];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessTravel(role) {
  return roleAllowed(role, TRAVEL_READ_ROLES);
}

function canWriteTravel(role) {
  return roleAllowed(role, TRAVEL_WRITE_ROLES);
}

function canUpdateVisa(role) {
  return roleAllowed(role, TRAVEL_VISA_ROLES);
}

function canBookTravel(role) {
  return roleAllowed(role, TRAVEL_BOOK_ROLES);
}

function canUpdateHotel(role) {
  return roleAllowed(role, TRAVEL_HOTEL_ROLES);
}

function canSubmitTravel(role) {
  return roleAllowed(role, TRAVEL_SUBMIT_ROLES);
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

function assertRead(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (!role) return;
    if (canAccessTravel(role)) return;
    throw httpError('Not authorized to view Travel, Visa & Logistics', 403);
  }
  throw httpError('Not authorized to view Travel, Visa & Logistics', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWriteTravel(role)) return;
    throw httpError('Not authorized to write Travel, Visa & Logistics', 403);
  }
  throw httpError('Not authorized to write Travel, Visa & Logistics', 403);
}

function truthy(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function normalizeKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseStatus(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'pending_approval' || key === 'awaiting_approval') return 'pending_approval';
  if (key === 'approved') return 'approved';
  if (key === 'booked' || key === 'ticketed') return 'booked';
  if (key === 'active' || key === 'confirmed') return 'active';
  if (key === 'pending' || key === 'quoted') return 'pending';
  if (key === 'draft') return 'draft';
  if (key === 'completed' || key === 'history' || key === 'done') return 'completed';
  if (key === 'cancelled' || key === 'canceled') return 'cancelled';
  if (key === 'rejected') return 'rejected';
  return null;
}

function parseKind(body = {}) {
  const raw = String(
    body.kind || body.action || body.type || body.recordType || body.section || ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (!raw) return 'booking';
  if (/itinerary/.test(raw)) return 'itinerary';
  if (
    /visa|otb|transit|entry_permit|permit|application|immigration/.test(raw)
  ) {
    return 'visa';
  }
  if (/skynav|flight|booking|travel|hotel|ticket/.test(raw)) return 'booking';
  if (raw === 'booking' || raw === 'visa' || raw === 'itinerary') return raw;
  return 'booking';
}

function parseVisaType(body = {}, kind) {
  const raw = String(body.visaType || body.visa_type || body.documentType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const action = String(body.action || body.kind || body.recordType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (raw === 'otb_letter' || /otb/.test(raw) || /otb/.test(action)) return 'otb_letter';
  if (raw === 'transit_visa' || /transit/.test(raw) || /transit/.test(action)) {
    return 'transit_visa';
  }
  if (raw === 'entry_permit' || /entry.?permit|permit/.test(raw) || /entry.?permit/.test(action)) {
    return 'entry_permit';
  }
  if (raw === 'application' || /application/.test(raw) || /application/.test(action)) {
    return 'application';
  }
  if (kind === 'visa') return 'application';
  return '';
}

function parseDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function parseCost(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const match = String(raw).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  return Number(match[0]);
}

function isoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function extractId(body = {}, params = {}) {
  return body.id || body._id || body.travelId || params.id || null;
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

async function nextTravelCode(clientOid, prefix = 'TRV') {
  const year = new Date().getFullYear();
  const count = await Travel.countDocuments({
    client: clientOid,
    travelCode: new RegExp(`^${prefix}-${year}-`),
  });
  return `${prefix}-${year}-${String(count + 1).padStart(4, '0')}`;
}

function serializeTravel(row) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  return {
    id: String(doc._id),
    _id: String(doc._id),
    travelCode: doc.travelCode || '',
    kind: doc.kind || 'booking',
    visaType: doc.visaType || '',
    crewMember: doc.crewMember || '',
    crewRank: doc.crewRank || '',
    crew: doc.crew ? String(doc.crew) : null,
    vessel: doc.vessel ? String(doc.vessel) : null,
    vesselName: doc.vesselName || '',
    travelDate: isoDate(doc.travelDate),
    from: doc.from || '',
    to: doc.to || '',
    bookingDetails: doc.bookingDetails || '',
    travelType: doc.travelType || '',
    travelPurpose: doc.travelPurpose || '',
    class: doc.class || '',
    airline: doc.airline || '',
    pnr: doc.pnr || '',
    preferredAirline: doc.preferredAirline || '',
    tripType: doc.tripType || '',
    hotelRequired: doc.hotelRequired || '',
    hotelName: doc.hotelName || '',
    hotelCost: doc.hotelCost,
    transfer: doc.transfer || '',
    estimatedCost: doc.estimatedCost,
    ticketCost: doc.ticketCost,
    costUSD: doc.costUSD,
    crewChange: doc.crewChange ? String(doc.crewChange) : null,
    notes: doc.notes || '',
    destinationCountry: doc.destinationCountry || '',
    visaTypeLabel: doc.visaTypeLabel || '',
    passportNumber: doc.passportNumber || '',
    entryDate: isoDate(doc.entryDate),
    durationOfStay: doc.durationOfStay || '',
    itineraryType: doc.itineraryType || '',
    itineraryNo: doc.itineraryNo || '',
    itineraryIssued: Boolean(doc.itineraryIssued),
    sourceChannel: doc.sourceChannel || '',
    direction: doc.direction || '',
    departure: doc.from || '',
    arrival: doc.to || '',
    crewChangeId: doc.crewChange ? String(doc.crewChange) : null,
    crewMemberId: doc.crew ? String(doc.crew) : null,
    bookingRef: doc.pnr || '',
    carrier: doc.airline || '',
    visaStatus: doc.visaStatus || '',
    approvalId: doc.approvalId ? String(doc.approvalId) : null,
    approvalStatus: doc.approvalStatus || '',
    externalRef: doc.externalRef || '',
    checkIn: isoDate(doc.checkIn),
    checkOut: isoDate(doc.checkOut),
    hotelLocation: doc.hotelLocation || '',
    travelId: String(doc._id),
    status: doc.status || 'active',
    createdByName: doc.createdByName || '',
    createdByRole: doc.createdByRole || '',
    updatedByName: doc.updatedByName || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function applyFields(row, body = {}, kind, visaType) {
  const crewMember = pickText(body.crewMember, body.crewName, body.seafarer, body.passenger);
  if (crewMember) row.crewMember = crewMember;

  row.crewRank = pickText(body.crewRank, body.rank, row.crewRank);
  const crewId = oid(body.crew || body.crewId || body.crewMemberId);
  if (crewId) row.crew = crewId;
  row.vessel = oid(body.vessel || body.vesselId) || row.vessel || null;
  if (body.vesselName && typeof body.vesselName === 'string') {
    row.vesselName = pickText(body.vesselName, row.vesselName);
  }
  row.travelDate = parseDate(body.travelDate || body.departureDate || body.date) || row.travelDate || null;
  row.from = pickText(body.from, body.origin, body.departureFrom, body.departure, row.from);
  row.to = pickText(body.to, body.destination, body.destinationTo, body.arrival, row.to);
  row.bookingDetails = pickText(
    body.bookingDetails,
    body.details,
    body.flightDetails,
    row.bookingDetails
  );
  row.travelType = pickText(body.travelType, row.travelType);
  row.travelPurpose = pickText(body.travelPurpose, body.purpose, row.travelPurpose);
  row.class = pickText(body.class, body.cabinClass, row.class);
  row.airline = pickText(body.airline, body.flight, body.carrier, row.airline);
  row.pnr = pickText(body.pnr, body.bookingRef, row.pnr);
  row.preferredAirline = pickText(body.preferredAirline, row.preferredAirline);
  row.tripType = pickText(body.tripType, row.tripType);
  row.hotelRequired = pickText(body.hotelRequired, row.hotelRequired);
  row.hotelName = pickText(body.hotelName, row.hotelName);
  if (body.hotelCost != null && body.hotelCost !== '') row.hotelCost = parseCost(body.hotelCost);
  row.transfer = pickText(body.transfer, body.groundTransport, body.transferDetails, row.transfer);
  row.hotelLocation = pickText(body.hotelLocation, body.location, row.hotelLocation);
  if (body.checkIn) row.checkIn = parseDate(body.checkIn) || row.checkIn;
  if (body.checkOut) row.checkOut = parseDate(body.checkOut) || row.checkOut;
  if (body.estimatedCost != null || body.cost != null || body.fare != null) {
    row.estimatedCost = parseCost(body.estimatedCost || body.cost || body.fare);
  }
  if (body.ticketCost != null) row.ticketCost = parseCost(body.ticketCost);
  if (body.costUSD != null || body.costUsd != null) {
    const parsed = parseCost(body.costUSD ?? body.costUsd);
    if (parsed != null) row.costUSD = parsed;
  }
  const changeId = oid(body.crewChange || body.crewChangeId);
  if (changeId) row.crewChange = changeId;
  row.notes = pickText(body.notes, row.notes);
  row.destinationCountry = pickText(
    body.destinationCountry,
    body.country,
    row.destinationCountry
  );
  row.visaTypeLabel = pickText(body.visaTypeLabel, body.visaTypeName, row.visaTypeLabel);
  row.passportNumber = pickText(body.passportNumber, row.passportNumber);
  row.entryDate = parseDate(body.entryDate) || row.entryDate || null;
  row.durationOfStay = pickText(body.durationOfStay, row.durationOfStay);
  row.itineraryType = pickText(body.itineraryType, row.itineraryType);
  row.itineraryNo = pickText(body.itineraryNo, row.itineraryNo);

  if (body.direction) {
    const direction = normalizeDirection(body.direction);
    if (direction) row.direction = direction;
  }
  if (body.visaStatus) {
    const visaStatus = normalizeVisaStatus(body.visaStatus);
    if (visaStatus) row.visaStatus = visaStatus;
  }

  if (visaType === 'entry_permit' && (row.kind === 'booking' || !row.kind)) {
    row.kind = 'booking';
  } else {
    row.kind = kind || row.kind || 'booking';
  }
  if (visaType) row.visaType = visaType;

  if (kind === 'itinerary' || body.issueItinerary === true || /itinerary/.test(String(body.action || ''))) {
    row.itineraryIssued = true;
    row.kind = 'itinerary';
    if (!row.status) row.status = 'active';
  }

  const channel = pickText(body.sourceChannel, body.channel);
  if (channel) row.sourceChannel = channel;
  else if (/skynav/.test(normalizeKey(body.kind || body.action || body.sourceChannel || ''))) {
    row.sourceChannel = 'skynav';
  }

  if (!row.crewMember) {
    throw httpError('Crew Member is required', 400);
  }
}

function isHistory(row) {
  return HISTORY_STATUSES.includes(row.status);
}

function isActive(row) {
  return ACTIVE_STATUSES.includes(row.status);
}

function isPending(row) {
  return PENDING_STATUSES.includes(row.status);
}

function isVisa(row) {
  return row.kind === 'visa' || Boolean(row.visaType);
}

function isOtb(row) {
  return row.visaType === 'otb_letter';
}

function isTransit(row) {
  return row.visaType === 'transit_visa';
}

function isEntryPermit(row) {
  return row.visaType === 'entry_permit';
}

function isApplication(row) {
  return row.visaType === 'application' || (row.kind === 'visa' && !row.visaType);
}

function isItinerary(row) {
  return row.kind === 'itinerary' || row.itineraryIssued;
}

function isSkyNav(row) {
  return String(row.sourceChannel || '').toLowerCase() === 'skynav'
    || /skynav/i.test(row.bookingDetails || '');
}

function hasHotel(row) {
  const hotel = String(row.hotelRequired || '').toLowerCase();
  return Boolean(row.hotelName) || (hotel && hotel !== 'no' && hotel !== 'n/a');
}

function budgetItem(row) {
  const cost = Number(row.estimatedCost || row.ticketCost || 0) + Number(row.hotelCost || 0);
  return {
    ...row,
    allocated: cost,
    spent: row.status === 'completed' ? cost : 0,
    pending: row.status === 'pending' ? cost : 0,
  };
}

async function listTravel(clientId, query = {}, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const includeHistory = truthy(query.includeHistory);
  const statusFilter = parseStatus(query.status);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limitRaw = parseInt(query.limit, 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : null;

  const filter = { client: clientOid };
  const scopedVessel = scopeVesselId(actor, query);
  if (scopedVessel === false) {
    return emptyTravelPayload(page, limit);
  }
  if (scopedVessel) filter.vessel = scopedVessel;
  if (actor.crewId && !isCrewingOffice(actor.role) && actor.role !== ROLES.MASTER) {
    filter.crew = oid(actor.crewId);
  }

  const all = (await Travel.find(filter).sort({ createdAt: -1 }).lean())
    .map(serializeTravel);

  let records = all;
  if (statusFilter === 'active') records = all.filter(isActive);
  else if (statusFilter === 'pending') records = all.filter(isPending);
  else if (statusFilter === 'pending_approval') {
    records = all.filter((row) => row.status === 'pending_approval');
  } else if (statusFilter === 'completed') {
    records = all.filter((row) => row.status === 'completed');
  } else if (includeHistory) {
    records = all;
  } else {
    records = all.filter((row) => !isHistory(row));
  }

  const search = String(query.q || query.search || '').trim().toLowerCase();
  if (search) {
    records = records.filter((row) => (
      String(row.id).toLowerCase() === search
      || String(row.travelCode || '').toLowerCase().includes(search)
      || String(row.crewMember || '').toLowerCase().includes(search)
      || String(row.crewChangeId || '').toLowerCase() === search
      || String(row.bookingRef || '').toLowerCase().includes(search)
      || String(row.externalRef || '').toLowerCase().includes(search)
    ));
  }

  const total = records.length;
  const paged = limit
    ? records.slice((page - 1) * limit, (page - 1) * limit + limit)
    : records;

  const bookings = all.filter((row) => !isHistory(row));
  const active = all.filter(isActive);
  const pending = all.filter(isPending);
  const visas = all.filter(isVisa);
  const history = all.filter(isHistory);
  const itineraries = all.filter(isItinerary);
  const issuedItineraries = itineraries.filter((row) => row.itineraryIssued);
  const budgetRows = (limit ? paged : bookings).map(budgetItem);

  return {
    ok: true,
    data: {
      source: 'travel',
      collections: COLLECTIONS,
      records: paged,
      overview: {
        stats: {
          total: all.filter((row) => !isHistory(row)).length,
          active: active.length,
          pending: pending.length,
          visas: visas.length,
          itineraries: issuedItineraries.length,
          history: history.length,
        },
        bookings: bookings.filter((row) => !isHistory(row)),
      },
      active,
      pending,
      visas,
      documents: visas,
      otbLetters: all.filter(isOtb),
      transitVisas: all.filter(isTransit),
      entryPermits: all.filter(isEntryPermit),
      applications: all.filter(isApplication),
      ticketApprovals: pending.filter((row) => row.kind === 'booking')
        .concat(all.filter((row) => row.status === 'pending_approval' && row.kind === 'booking')),
      hotelApprovals: all.filter((row) => hasHotel(row) && isPending(row)),
      budget: {
        items: budgetRows,
        pagination: {
          page,
          limit: limit || total || 20,
          total: bookings.length,
        },
      },
      itineraryBuilder: { records: itineraries },
      issuedItineraries,
      history,
      skynav: all.filter(isSkyNav),
      pagination: {
        page,
        limit: limit || total || 20,
        total,
      },
    },
  };
}

async function loadTravel(clientOid, travelId) {
  if (travelId == null || travelId === '') {
    throw httpError('Travel id is required', 400);
  }
  if (!mongoose.Types.ObjectId.isValid(String(travelId))) {
    throw httpError('Invalid travel id', 400);
  }
  const row = await Travel.findById(travelId);
  if (!row) throw httpError('Travel record not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

async function createTravel(clientId, body = {}, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const kind = parseKind(body);
  const visaType = parseVisaType(body, kind);
  const logistics = isLogisticsBooking(body);
  if (logistics) await assertLogisticsPayload(clientOid, body);
  let defaultStatus = 'active';
  if (kind === 'visa') defaultStatus = 'pending';
  if (kind === 'itinerary') defaultStatus = 'active';
  if (logistics) defaultStatus = 'pending';

  const row = new Travel({
    client: clientOid,
    kind,
    visaType: visaType || '',
    status: defaultStatus,
    approvalStatus: logistics ? 'not_submitted' : '',
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
  });

  if (logistics) {
    const linked = await loadLogisticsLinks(clientOid, body);
    row.crewMember = linked.crew.fullName || linked.crew.crewCode || 'Crew';
    row.crew = linked.crew._id;
    row.crewRank = linked.crew.rank || '';
    row.crewChange = linked.change._id;
    row.vessel = linked.change.vessel || null;
    row.idempotencyKey = logisticsFingerprint(clientOid, body);
    const duplicate = await Travel.findOne({
      client: clientOid,
      idempotencyKey: row.idempotencyKey,
      status: { $nin: TERMINAL_STATUSES },
    });
    if (duplicate) {
      return {
        ok: true,
        created: false,
        duplicate: true,
        data: {
          travel: serializeTravel(duplicate),
          travelId: String(duplicate._id),
          message: 'Travel record already exists',
        },
      };
    }
  }

  applyFields(row, body, kind, visaType);

  if (/skynav/.test(normalizeKey(body.kind || body.action || body.sourceChannel || '')) && !logistics) {
    row.sourceChannel = 'skynav';
    row.kind = 'booking';
    row.status = 'active';
  }
  if (logistics) row.status = 'pending';

  const prefix = kind === 'itinerary' ? 'ITN' : kind === 'visa' ? 'VIS' : 'TRV';
  row.travelCode = pickText(body.travelCode, body.itineraryNo) || await nextTravelCode(clientOid, prefix);
  if (kind === 'itinerary' && !row.itineraryNo) row.itineraryNo = row.travelCode;

  await row.save();
  try {
    const { rollTravelCostIntoBudget } = require('./budgetService');
    await rollTravelCostIntoBudget(row, actor);
  } catch (err) {
    console.error('[travel] failed to roll cost into budget', err.message);
  }
  emitTravelUpdated('created', clientOid, row, TRAVEL_EVENTS.created);
  return {
    ok: true,
    created: true,
    data: {
      travel: serializeTravel(row),
      travelId: String(row._id),
      message: 'Travel record created',
    },
  };
}

async function updateTravel(clientId, body = {}, actor = {}, params = {}) {
  assertTravelUpdate(actor, body);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const travelId = extractId(body, params);
  const row = await loadTravel(clientOid, travelId);
  assertRecordScope(row, actor);
  const kind = parseKind({ ...body, kind: body.kind || row.kind });
  const visaType = parseVisaType(body, kind) || row.visaType;
  const previousVisa = row.visaStatus;

  if (isHotelPayload(body)) {
    if (actor.userType !== 'admin' && !canUpdateHotel(actor.role)) {
      throw httpError('Not authorized to update hotel or transfer details', 403);
    }
  }
  if (isLogisticsBooking(body)) await assertLogisticsPayload(clientOid, body, { partial: true });

  applyFields(row, body, kind || row.kind, visaType);
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  await row.save();
  try {
    const { rollTravelCostIntoBudget } = require('./budgetService');
    await rollTravelCostIntoBudget(row, actor);
  } catch (err) {
    console.error('[travel] failed to roll cost into budget', err.message);
  }
  const event = previousVisa !== row.visaStatus ? TRAVEL_EVENTS.visa : TRAVEL_EVENTS.updated;
  emitTravelUpdated('updated', clientOid, row, event);

  return {
    ok: true,
    created: false,
    data: {
      travel: serializeTravel(row),
      travelId: String(row._id),
      message: 'Travel record updated',
    },
  };
}

async function upsertTravel(clientId, body = {}, actor = {}, params = {}) {
  const existingId = extractId(body, params);
  if (isHotelPayload(body) && !existingId) {
    throw httpError('Select an existing travel record for hotel or transfer', 400);
  }
  if (existingId) {
    return updateTravel(clientId, body, actor, params);
  }

  const kind = parseKind(body);
  const visaType = parseVisaType(body, kind);
  const crewMember = pickText(body.crewMember, body.crewName, body.seafarer);
  const shouldUpdateExisting = kind === 'visa' && visaType === 'entry_permit' && crewMember;

  if (shouldUpdateExisting) {
    const clientOid = oid(clientId);
    const existing = await Travel.findOne({
      client: clientOid,
      crewMember,
      status: { $nin: HISTORY_STATUSES },
    }).sort({ createdAt: -1 });
    if (existing) {
      return updateTravel(
        clientId,
        { ...body, id: existing._id },
        actor,
        { id: existing._id }
      );
    }
  }

  return createTravel(clientId, body, actor);
}

function hasOwn(body, key) {
  return Object.prototype.hasOwnProperty.call(body || {}, key);
}

function isLogisticsBooking(body = {}) {
  return ['crewChangeId', 'crewMemberId', 'direction', 'departure', 'arrival']
    .some((key) => hasOwn(body, key));
}

function isHotelPayload(body = {}) {
  const kind = normalizeKey(body.kind || body.action || '');
  return /hotel|transfer/.test(kind)
    || hasOwn(body, 'hotelName')
    || hasOwn(body, 'transferDetails')
    || hasOwn(body, 'checkIn')
    || hasOwn(body, 'hotelLocation');
}

function isVisaPayload(body = {}) {
  const kind = normalizeKey(body.kind || body.action || body.visaType || '');
  return hasOwn(body, 'visaStatus')
    || hasOwn(body, 'visaType')
    || hasOwn(body, 'visaTypeLabel')
    || hasOwn(body, 'passportNumber')
    || /visa|otb|transit|immigration|application|permit/.test(kind);
}

function assertTravelUpdate(actor = {}, body = {}) {
  if (actor.userType === 'admin') return;
  if (canWriteTravel(actor.role)) return;
  if (
    canUpdateVisa(actor.role)
    && isVisaPayload(body)
    && !isHotelPayload(body)
    && !isLogisticsBooking(body)
  ) {
    return;
  }
  throw httpError('Not authorized to write Travel, Visa & Logistics', 403);
}

function isCrewingOffice(role) {
  return [
    ROLES.CREWING_OFFICER,
    ROLES.CREWING_COORDINATOR,
    ROLES.SENIOR_CREWING_OFFICER,
    ROLES.CREWING_SUPERINTENDENT,
    ROLES.CREWING_MANAGER,
  ].includes(role);
}

function scopeVesselId(actor = {}, query = {}) {
  const own = oid(actor.vesselId);
  if ((actor.userType === 'vessel' || actor.role === ROLES.MASTER) && own) {
    return own;
  }
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    return null;
  }
  const requested = query.vesselId || (mongoose.Types.ObjectId.isValid(String(query.vessel || '')) ? query.vessel : null);
  return oid(requested);
}

function assertRecordScope(row, actor = {}) {
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    if (!actor.vesselId || String(row.vessel || '') !== String(actor.vesselId)) {
      throw httpError('Access denied', 403);
    }
  }
  if (actor.crewId && !isCrewingOffice(actor.role) && actor.role !== ROLES.MASTER) {
    if (String(row.crew || '') !== String(actor.crewId)) {
      throw httpError('Access denied', 403);
    }
  }
}

function emptyTravelPayload(page, limit) {
  return {
    ok: true,
    data: {
      source: 'travel',
      collections: COLLECTIONS,
      records: [],
      overview: {
        stats: { total: 0, active: 0, pending: 0, visas: 0, itineraries: 0, history: 0 },
        bookings: [],
      },
      active: [],
      pending: [],
      visas: [],
      documents: [],
      otbLetters: [],
      transitVisas: [],
      entryPermits: [],
      applications: [],
      ticketApprovals: [],
      hotelApprovals: [],
      budget: { items: [], pagination: { page, limit: limit || 20, total: 0 } },
      itineraryBuilder: { records: [] },
      issuedItineraries: [],
      history: [],
      skynav: [],
      pagination: { page, limit: limit || 20, total: 0 },
    },
  };
}

function normalizeDirection(raw) {
  const key = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'sign_on') return 'joining';
  if (key === 'sign_off') return 'repatriation';
  return TRAVEL_DIRECTIONS.includes(key) ? key : '';
}

function normalizeVisaStatus(raw) {
  const key = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VISA_STATUSES.includes(key) ? key : '';
}

function placeValid(raw) {
  const text = String(raw || '').trim();
  return text.length >= 2 && text.length <= 80 && /[a-z]/i.test(text);
}

function bookingRefValid(raw) {
  return /^[A-Za-z0-9-]{5,16}$/.test(String(raw || '').trim());
}

function logisticsFingerprint(clientOid, body = {}) {
  return [
    String(clientOid),
    String(body.crewChangeId || '').trim(),
    String(body.crewMemberId || '').trim(),
    normalizeDirection(body.direction),
    String(body.departure || '').trim().toLowerCase(),
    String(body.arrival || '').trim().toLowerCase(),
  ].join('|');
}

async function assertLogisticsPayload(clientOid, body = {}, options = {}) {
  const partial = options.partial === true;
  const need = (key) => !partial || hasOwn(body, key);

  if (need('crewChangeId')) {
    const id = String(body.crewChangeId ?? '').trim();
    if (!id) throw httpError('crewChangeId is required', 400);
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError('crewChangeId is invalid', 400);
    const change = await CrewChange.findOne({ _id: id, client: clientOid }).select('_id');
    if (!change) throw httpError('crewChangeId is invalid', 400);
  }
  if (need('crewMemberId')) {
    const id = String(body.crewMemberId ?? '').trim();
    if (!id) throw httpError('crewMemberId is required', 400);
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError('crewMemberId is invalid', 400);
    const crew = await Crew.findById(id).select('_id');
    if (!crew) throw httpError('crewMemberId is invalid', 400);
  }
  if (need('direction')) {
    const value = String(body.direction ?? '').trim();
    if (!value) throw httpError('direction is required', 400);
    if (!normalizeDirection(value)) throw httpError('direction is invalid', 400);
  }
  if (need('departure')) {
    const value = String(body.departure ?? '').trim();
    if (!value) throw httpError('departure is required', 400);
    if (!placeValid(value)) throw httpError('departure is invalid', 400);
  }
  if (need('arrival')) {
    const value = String(body.arrival ?? '').trim();
    if (!value) throw httpError('arrival is required', 400);
    if (!placeValid(value)) throw httpError('arrival is invalid', 400);
  }
  if (need('departure') && need('arrival')) {
    const from = String(body.departure || '').trim().toLowerCase();
    const to = String(body.arrival || '').trim().toLowerCase();
    if (from && to && from === to) throw httpError('arrival is invalid', 400);
  }
  if (hasOwn(body, 'costUSD') && body.costUSD !== '' && body.costUSD != null) {
    const cost = Number(body.costUSD);
    if (!Number.isFinite(cost) || cost < 0) throw httpError('costUSD is invalid', 400);
  }
  if (hasOwn(body, 'bookingRef') && String(body.bookingRef || '').trim()) {
    if (!bookingRefValid(body.bookingRef)) throw httpError('bookingRef is invalid', 400);
  }
  if (hasOwn(body, 'visaStatus') && String(body.visaStatus || '').trim()) {
    if (!normalizeVisaStatus(body.visaStatus)) throw httpError('visaStatus is invalid', 400);
  }
}

async function loadLogisticsLinks(clientOid, body = {}) {
  const change = await CrewChange.findOne({ _id: body.crewChangeId, client: clientOid });
  if (!change) throw httpError('crewChangeId is invalid', 400);
  const crew = await Crew.findById(body.crewMemberId);
  if (!crew) throw httpError('crewMemberId is invalid', 400);
  return { change, crew };
}

function travelCost(row) {
  const value = row?.costUSD ?? row?.estimatedCost ?? row?.ticketCost ?? 0;
  const cost = Number(value);
  return Number.isFinite(cost) ? cost : 0;
}

async function submitTravel(clientId, travelId, actor = {}) {
  if (actor.userType !== 'admin' && !canSubmitTravel(actor.role)) {
    throw httpError('Not authorized to submit travel for approval', 403);
  }
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const row = await loadTravel(clientOid, travelId);
  assertRecordScope(row, actor);
  if (!row.crewChange || !row.crew || !row.direction || !row.from || !row.to) {
    throw httpError('Required booking information is missing', 400);
  }
  const Approval = require('../models/Approval');
  const existing = await Approval.findOne({
    client: clientOid,
    relatedModel: 'Travel',
    relatedId: row._id,
    status: 'pending',
  });
  if (existing || row.status === 'pending_approval') {
    throw httpError('An active approval already exists', 409);
  }
  if (!['pending', 'rejected'].includes(row.status)) {
    throw httpError('Current status does not allow submission', 400);
  }

  const threshold = getTravelApprovalThreshold();
  if (!(travelCost(row) > threshold)) {
    row.status = 'approved';
    row.approvalStatus = 'not_required';
    row.approvalId = null;
    await row.save();
    emitTravelUpdated('status', clientOid, row, TRAVEL_EVENTS.status);
    return {
      ok: true,
      data: {
        travel: serializeTravel(row),
        travelId: String(row._id),
        approvalRequired: false,
        threshold,
      },
    };
  }

  const { createTravelBookingApproval } = require('./approvalService');
  const approval = await createTravelBookingApproval(row, actor);
  row.status = 'pending_approval';
  row.approvalStatus = 'pending';
  row.approvalId = approval._id;
  await row.save();
  emitTravelUpdated('approval', clientOid, row, TRAVEL_EVENTS.approval);
  return {
    ok: true,
    data: {
      travel: serializeTravel(row),
      travelId: String(row._id),
      approvalId: String(approval._id),
      approvalRequired: true,
      threshold,
    },
  };
}

async function requestSkyNavBooking(row) {
  const externalRef = `SKY-${String(row._id).slice(-8).toUpperCase()}`;
  const url = process.env.SKYNAV_API_URL;
  if (!url) {
    return {
      bookingRef: externalRef,
      carrier: row.airline || '',
      costUSD: row.costUSD,
      externalRef,
    };
  }
  const axios = require('axios');
  const response = await axios.post(url, {
    travelId: String(row._id),
    crewMemberId: row.crew ? String(row.crew) : null,
    crewChangeId: row.crewChange ? String(row.crewChange) : null,
    departure: row.from,
    arrival: row.to,
    direction: row.direction,
  }, { timeout: 15000 });
  const body = response.data || {};
  const ref = body.bookingRef || body.pnr || body.reference;
  if (!ref) throw httpError('SkyNav booking did not return a reference', 502);
  return {
    bookingRef: String(ref),
    carrier: body.carrier || body.airline || row.airline || '',
    costUSD: body.costUSD != null ? Number(body.costUSD) : row.costUSD,
    externalRef: String(body.externalRef || body.transactionId || ref),
  };
}

async function bookTravel(clientId, travelId, actor = {}) {
  if (actor.userType !== 'admin' && !canBookTravel(actor.role)) {
    throw httpError('Not authorized to book travel', 403);
  }
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const row = await loadTravel(clientOid, travelId);
  assertRecordScope(row, actor);
  if (!row.crew || !row.crewChange || !row.from || !row.to) {
    throw httpError('Required booking information is missing', 400);
  }
  if (row.externalRef && ['booked', 'active', 'completed'].includes(row.status)) {
    return {
      ok: true,
      duplicate: true,
      data: { travel: serializeTravel(row), travelId: String(row._id) },
    };
  }
  const needsApproval = travelCost(row) > getTravelApprovalThreshold();
  const approved = row.status === 'approved' || row.approvalStatus === 'approved';
  if (needsApproval && !approved) {
    throw httpError('Travel booking requires approval before SkyNav booking', 400);
  }
  if (!needsApproval && !['pending', 'approved', 'active', 'booked'].includes(row.status)) {
    throw httpError('Current status does not allow booking', 400);
  }
  const booked = await requestSkyNavBooking(row);
  row.sourceChannel = 'skynav';
  row.pnr = booked.bookingRef;
  if (booked.carrier) row.airline = booked.carrier;
  if (booked.costUSD != null && Number.isFinite(Number(booked.costUSD))) {
    row.costUSD = Number(booked.costUSD);
  }
  row.externalRef = booked.externalRef;
  row.status = 'booked';
  await row.save();
  emitTravelUpdated('booking', clientOid, row, TRAVEL_EVENTS.booking);
  return {
    ok: true,
    data: { travel: serializeTravel(row), travelId: String(row._id) },
  };
}

async function applyTravelBookingDecision(approval, approved, comments = '') {
  if (!approval?.relatedId) return null;
  const row = await Travel.findById(approval.relatedId);
  if (!row) return null;
  if (!approved) {
    row.status = 'rejected';
    row.approvalStatus = 'rejected';
    if (comments) row.notes = String(comments).trim();
  } else {
    row.status = 'approved';
    row.approvalStatus = 'approved';
  }
  await row.save();
  emitTravelUpdated('approval', row.client, row, TRAVEL_EVENTS.approval);
  return serializeTravel(row);
}

module.exports = {
  TRAVEL_WRITE_ROLES,
  TRAVEL_READ_ROLES,
  TRAVEL_VISA_ROLES,
  TRAVEL_BOOK_ROLES,
  TRAVEL_EVENTS,
  COLLECTIONS,
  roleAllowed,
  canAccessTravel,
  canWriteTravel,
  canUpdateVisa,
  canBookTravel,
  canSubmitTravel,
  listTravel,
  createTravel,
  updateTravel,
  upsertTravel,
  submitTravel,
  bookTravel,
  applyTravelBookingDecision,
};
