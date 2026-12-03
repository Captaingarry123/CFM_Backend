/**
 * STEP 6 — Shared Crew Database (Crewing Officer / Coordinator + shore portals)
 *
 * One Crew record is shared across:
 * MD, Fleet Director, Crew Manager, Superintendent, Senior Officer, Officer, Coordinator
 * (and HR Director for contact visibility).
 *
 * No separate portal-wise crew collections.
 * Request Changes → CO is read-only GET /api/crew — do not invent an approval API here.
 */

const mongoose = require('mongoose');
const Crew = require('../models/Crew');
const Vessel = require('../models/Vessel');
const { ROLES } = require('../config/roles');
const { enrichCrewListWithVesselFields } = require('./vesselStaffAssignmentService');
const {
  nextCrewCode,
  ensureCrewCode,
  backfillMissingCrewCodes,
  resolveCrewMemberId,
  isLiveReferenceCode,
} = require('./referenceIdService');
const { scheduleClientCrewHygiene } = require('./crewHygieneService');
const { emitSocketEvent } = require('./socketService');

function emitCrewUpdated(clientId, record, action = 'updated') {
  if (!record) return;
  emitSocketEvent('crew:updated', {
    action,
    clientId: String(clientId),
    id: String(record.id || record._id || record.mongoId || ''),
    record,
  });
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitFullName(fullName = '') {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function stripClientOwnedFields(body = {}) {
  const clean = { ...body };
  delete clean.status;
  delete clean.operationalStatus;
  delete clean.assignmentStatus;
  delete clean.createdBy;
  delete clean.createdByName;
  delete clean.verified;
  delete clean.crewCode;
  delete clean._id;
  delete clean.id;
  return clean;
}

function assertValidCrewInput({ firstName, lastName, rank }) {
  if (!firstName) {
    throw httpError('firstName is required');
  }
  if (!lastName) {
    throw httpError('lastName is required');
  }
  if (!rank || /^select/i.test(rank)) {
    throw httpError('rank is required');
  }
}

async function findExistingCrewForClient(clientOid, { email, fullName, firstName, lastName, rank }) {
  if (email) {
    const byEmail = await Crew.findOne({
      email: email.toLowerCase(),
      clientShortlists: clientOid,
    })
      .select('_id fullName email crewCode firstName lastName rank')
      .lean();
    if (byEmail) return byEmail;
  }

  const normalized = String(fullName || `${firstName || ''} ${lastName || ''}`).trim().replace(/\s+/g, ' ');
  if (normalized.length < 3) return null;

  const nameQuery = {
    clientShortlists: clientOid,
    fullName: new RegExp(`^${escapeRegex(normalized)}$`, 'i'),
  };
  if (rank) {
    nameQuery.rank = new RegExp(`^${escapeRegex(rank)}$`, 'i');
  }

  return Crew.findOne(nameQuery)
    .select('_id fullName email crewCode firstName lastName rank')
    .lean();
}

/** Roles that may list / open shared crew profiles */
const SHARED_CREW_VIEW_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
  ROLES.HOD,
];

/** Create / write CrewMember (view-only: MD, Fleet Director, HR Director) */
const SHARED_CREW_CREATE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
];

/** Authorized contact editors (updates immediately visible to view roles) */
const SHARED_CREW_CONTACT_EDIT_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.HR_DIRECTOR,
];

const OPERATIONAL_STATUSES = ['onboard', 'on_leave', 'available'];

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function displayName(crew) {
  return (
    crew.fullName
    || [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean).join(' ')
    || ''
  ).trim();
}

function normalizeOperationalStatus(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'onboard' || s === 'on_board' || s === 'onboarded') return 'onboard';
  if (s === 'on_leave' || s === 'onleave' || s === 'leave') return 'on_leave';
  if (s === 'available' || s === 'standby' || s === 'unassigned' || s === 'in_pool') return 'available';
  return null;
}

/** Derive operationalStatus from legacy assignmentStatus / crewType */
function deriveOperationalStatus(crew = {}) {
  const explicit = normalizeOperationalStatus(crew.operationalStatus);
  if (explicit) return explicit;

  const as = String(crew.assignmentStatus || '').trim().toLowerCase();
  if (as === 'assigned' || as === 'onboard') return 'onboard';
  if (as === 'on leave' || as === 'on_leave') return 'on_leave';
  if (String(crew.crewType || '').toLowerCase() === 'onboard' && as === 'assigned') return 'onboard';
  return 'available';
}

/** Keep assignmentStatus aligned when writing operationalStatus */
async function resolveCreateVesselId(clientOid, input = {}) {
  const direct = oid(input.vesselId || input.currentVessel);
  if (direct) return direct;
  const rawVessel = String(input.vessel || '').trim();
  if (rawVessel && mongoose.Types.ObjectId.isValid(rawVessel) && String(oid(rawVessel)) === rawVessel) {
    return oid(rawVessel);
  }
  const name = String(input.vesselName || (!mongoose.Types.ObjectId.isValid(rawVessel) ? rawVessel : '') || '').trim();
  if (!name || /^select/i.test(name)) return null;
  const found = await Vessel.findOne({
    client: clientOid,
    name: new RegExp(`^${escapeRegex(name)}$`, 'i'),
  }).select('_id').lean();
  return found?._id || null;
}

function assignmentStatusForOperational(op) {
  if (op === 'onboard') return 'Assigned';
  if (op === 'on_leave') return 'On Leave';
  return 'Unassigned';
}

function operationalStatusForAssignment(assignmentStatus, crewType) {
  const as = String(assignmentStatus || '').trim().toLowerCase();
  if (as === 'assigned') return 'onboard';
  if (as === 'on leave') return 'on_leave';
  if (String(crewType || '').toLowerCase() === 'onboard' && as === 'assigned') return 'onboard';
  return 'available';
}

function placeholderDoc(label) {
  return {
    name: label,
    fileName: label,
    url: '',
    fileType: 'application/octet-stream',
    fileSize: 0,
    status: 'pending',
    uploadedAt: new Date(),
  };
}

function sanitizeDocMeta(doc) {
  if (!doc) return null;
  const d = doc.toObject ? doc.toObject() : doc;
  return {
    name: d.name || d.fileName || '',
    fileName: d.fileName || d.name || '',
    url: d.url || '',
    fileType: d.fileType || d.mimetype || '',
    fileSize: d.fileSize || d.size || 0,
    status: d.status || 'pending',
    uploadedAt: d.uploadedAt || null,
  };
}

function clientScopeQuery(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) return null;
  return {
    $or: [
      { clientShortlists: clientOid },
      { clientCreated: true, clientShortlists: clientOid },
    ],
  };
}

function serializeCrewListItem(doc, { includeHistory = false } = {}) {
  if (!doc) return null;
  const c = doc.toObject ? doc.toObject() : doc;
  const vesselObj = c.currentVessel && typeof c.currentVessel === 'object' ? c.currentVessel : null;
  const operationalStatus = deriveOperationalStatus(c);
  const name = displayName(c);
  const split = splitFullName(name);
  const firstName = c.firstName || split.firstName;
  const lastName = c.lastName || (c.firstName ? split.lastName : split.lastName);
  const employmentHistory = Array.isArray(c.seaServiceRecords) ? c.seaServiceRecords : [];
  return {
    _id: c._id,
    id: String(c._id),
    crewCode: c.crewCode || '',
    firstName,
    lastName,
    fullName: name,
    email: c.email || '',
    phone: c.phone || '',
    phoneCountryCode: c.phoneCountryCode || '',
    rank: c.rank || '',
    nationality: c.nationality || '',
    dateOfBirth: c.dateOfBirth ? new Date(c.dateOfBirth).toISOString().slice(0, 10) : '',
    availabilityDate: c.availabilityDate
      ? new Date(c.availabilityDate).toISOString().slice(0, 10)
      : '',
    /** Flow status: available | onboard | on_leave */
    status: operationalStatus,
    approvalStatus: c.status || 'pending',
    assignmentStatus: c.assignmentStatus || 'Unassigned',
    operationalStatus,
    createdBy: c.createdBy || null,
    verified: c.verified === true,
    passportNo: c.passportNo || c.documents?.passport?.name || '',
    manningAgentId: c.manningAgentId || null,
    /** UI section helpers */
    section:
      operationalStatus === 'onboard'
        ? 'On Board'
        : operationalStatus === 'on_leave'
          ? 'On Leave'
          : 'Available',
    clientCreated: !!c.clientCreated,
    currentVessel: vesselObj
      ? { _id: vesselObj._id, name: vesselObj.name || '' }
      : (c.currentVessel || null),
    vessel: vesselObj?.name || '',
    vesselId: vesselObj?._id || c.currentVessel || null,
    vesselType: c.vesselType || c.preferredVesselType || '',
    seamanBookNo: c.seamanBookNo || c.documents?.seamanBook?.name || '',
    createdAt: c.submittedAt || c.createdAt,
    updatedAt: c.lastUpdated || c.updatedAt,
    ...(includeHistory ? { employmentHistory, seaServiceRecords: employmentHistory } : {}),
  };
}

/**
 * Profile payload for Crew Profile screens:
 * General Info | Next of Kin | Bank Details | Personal & Documents | Service History | Document Files
 */
function serializeCrewProfile(doc) {
  const base = serializeCrewListItem(doc);
  if (!base) return null;
  const c = doc.toObject ? doc.toObject() : doc;

  const documents = c.documents || {};
  const documentFiles = {};
  Object.keys(documents).forEach((key) => {
    const meta = sanitizeDocMeta(documents[key]);
    if (meta) documentFiles[key] = meta;
  });

  const generalInfo = {
    fullName: base.fullName,
    email: base.email,
    phone: base.phone,
    phoneCountryCode: base.phoneCountryCode,
    rank: base.rank,
    nationality: base.nationality,
    dateOfBirth: base.dateOfBirth,
    bloodType: c.bloodType || '',
    religion: c.religion || '',
    availabilityDate: base.availabilityDate,
    vesselType: c.vesselType || '',
    preferredVesselType: c.preferredVesselType || '',
    currentVessel: base.currentVessel,
    vessel: base.vessel,
    operationalStatus: base.operationalStatus,
    assignmentStatus: base.assignmentStatus,
    approvalStatus: c.status || 'pending',
  };

  const nextOfKin = {
    fullName: c.nextOfKin?.fullName || '',
    relationship: c.nextOfKin?.relationship || '',
    phone: c.nextOfKin?.phone || '',
    phoneCountryCode: c.nextOfKin?.phoneCountryCode || '',
    email: c.nextOfKin?.email || '',
    address: c.nextOfKin?.address || '',
    bloodType: c.nextOfKin?.bloodType || '',
    religion: c.nextOfKin?.religion || '',
    emergencyPriority: c.nextOfKin?.emergencyPriority || '',
    allotmentBeneficiary: c.nextOfKin?.allotmentBeneficiary || '',
  };

  const bankDetails = {
    holderName: c.bankAccount?.holderName || '',
    accountNumber: c.bankAccount?.accountNumber || '',
    swiftCode: c.bankAccount?.swiftCode || '',
    bankName: c.bankAccount?.bankName || '',
    bankAddress: c.bankAccount?.bankAddress || '',
  };

  const personalAndDocuments = {
    uniformDetails: {
      coverallSize: c.uniformDetails?.coverallSize || '',
      shoeSize: c.uniformDetails?.shoeSize || '',
    },
    certifications: c.certifications || {},
    certificateRecords: Array.isArray(c.certificateRecords) ? c.certificateRecords : [],
    trainingRecords: Array.isArray(c.trainingRecords) ? c.trainingRecords : [],
    medicalRecords: Array.isArray(c.medicalRecords) ? c.medicalRecords : [],
  };

  const serviceHistory = Array.isArray(c.seaServiceRecords) ? c.seaServiceRecords : [];

  return {
    ...base,
    nextOfKin,
    bankAccount: bankDetails,
    seaServiceRecords: serviceHistory,
    certificateRecords: personalAndDocuments.certificateRecords,
    trainingRecords: personalAndDocuments.trainingRecords,
    medicalRecords: personalAndDocuments.medicalRecords,
    travelHistory: Array.isArray(c.travelHistory) ? c.travelHistory : [],
    documents: documentFiles,
    certifications: c.certifications || {},
    uniformDetails: personalAndDocuments.uniformDetails,
    profile: {
      generalInfo,
      nextOfKin,
      bankDetails,
      personalAndDocuments,
      serviceHistory,
      documentFiles,
    },
  };
}

async function listSharedCrew(clientId, query = {}, actor = {}) {
  const scope = clientScopeQuery(clientId);
  if (!scope) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(query.limit, 10) || 50));
  const search = String(query.search || '').trim();
  const rank = String(query.rank || '').trim();
  const nationality = String(query.nationality || '').trim();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;
  const statusRaw = String(query.status || '').trim().toLowerCase();
  const workflowPending = statusRaw === 'pending';
  const workflowCompleted = statusRaw === 'completed';

  if (workflowPending && actor.canSeePending === false) {
    return emptyCrewList(page, limit, 'pending');
  }
  if (workflowCompleted && actor.canSeeCompleted === false) {
    return emptyCrewList(page, limit, 'completed');
  }

  const sectionRaw = query.section || query.view || query.filter;
  const opFilter = workflowPending || workflowCompleted
    ? null
    : (
      normalizeOperationalStatus(query.operationalStatus)
      || normalizeOperationalStatus(query.status)
      || normalizeOperationalStatus(sectionRaw)
    );

  const match = { ...scope };

  const boundVesselIds = Array.isArray(actor.boundVesselIds)
    ? actor.boundVesselIds.filter(Boolean)
    : (actor.ownVesselId ? [actor.ownVesselId] : []);
  const requestedVessel = oid(query.vesselId || query.vessel);
  if (actor.isVesselBound && boundVesselIds.length) {
    match.currentVessel = boundVesselIds.length === 1
      ? boundVesselIds[0]
      : { $in: boundVesselIds };
  } else if (requestedVessel) {
    match.currentVessel = requestedVessel;
  }

  if (search) {
    match.$and = [
      ...(match.$and || []),
      {
        $or: [
          { crewCode: { $regex: search, $options: 'i' } },
          { fullName: { $regex: search, $options: 'i' } },
          { firstName: { $regex: search, $options: 'i' } },
          { lastName: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } },
          { rank: { $regex: search, $options: 'i' } },
          { nationality: { $regex: search, $options: 'i' } },
        ],
      },
    ];
  }
  if (rank && !/^select/i.test(rank) && rank.toLowerCase() !== 'all') {
    match.rank = { $regex: `^${rank.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' };
  }
  if (nationality && nationality.toLowerCase() !== 'all') {
    match.nationality = { $regex: nationality, $options: 'i' };
  }

  if (workflowPending) {
    match.$and = [
      ...(match.$and || []),
      { status: 'pending' },
    ];
  } else if (workflowCompleted) {
    match.$and = [
      ...(match.$and || []),
      {
        $or: [
          { operationalStatus: { $in: ['onboard', 'on_leave'] } },
          { 'seaServiceRecords.0': { $exists: true } },
        ],
      },
    ];
  } else if (opFilter === 'onboard') {
    match.$and = [
      ...(match.$and || []),
      {
        $or: [
          { operationalStatus: 'onboard' },
          { operationalStatus: { $exists: false }, assignmentStatus: 'Assigned' },
        ],
      },
    ];
  } else if (opFilter === 'on_leave') {
    match.$and = [
      ...(match.$and || []),
      {
        $or: [
          { operationalStatus: 'on_leave' },
          { operationalStatus: { $exists: false }, assignmentStatus: 'On Leave' },
        ],
      },
    ];
  } else if (opFilter === 'available') {
    match.$and = [
      ...(match.$and || []),
      {
        $or: [
          { operationalStatus: 'available' },
          {
            operationalStatus: { $exists: false },
            assignmentStatus: { $in: ['Unassigned', 'Pending Joining', 'Swapped'] },
          },
        ],
      },
    ];
  }

  scheduleClientCrewHygiene(clientId);

  const skip = (page - 1) * limit;
  const select = includeHistory
    ? '-documents.data'
    : '-documents.data -seaServiceRecords -trainingRecords -medicalRecords -travelHistory';
  const [rows, total, onboard, onLeave, available] = await Promise.all([
    Crew.find(match)
      .populate('currentVessel', 'name')
      .select(select)
      .sort({ submittedAt: -1, lastUpdated: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Crew.countDocuments(match),
    Crew.countDocuments({
      ...scope,
      $or: [
        { operationalStatus: 'onboard' },
        { operationalStatus: { $exists: false }, assignmentStatus: 'Assigned' },
      ],
    }),
    Crew.countDocuments({
      ...scope,
      $or: [
        { operationalStatus: 'on_leave' },
        { operationalStatus: { $exists: false }, assignmentStatus: 'On Leave' },
      ],
    }),
    Crew.countDocuments({
      ...scope,
      $or: [
        { operationalStatus: 'available' },
        {
          operationalStatus: { $exists: false },
          assignmentStatus: { $in: ['Unassigned', 'Pending Joining', 'Swapped'] },
        },
      ],
    }),
  ]);

  await backfillMissingCrewCodes(rows, clientId);
  const crews = rows.map((row) => serializeCrewListItem(row, { includeHistory })).filter(Boolean);
  await enrichCrewListWithVesselFields(clientId, crews);

  return {
    ok: true,
    data: crews,
    crews,
    total,
    count: crews.length,
    totalPages: Math.ceil(total / limit) || 1,
    currentPage: page,
    page,
    limit,
    filter: workflowPending ? 'pending' : workflowCompleted ? 'completed' : (opFilter || 'all'),
    counts: {
      all: onboard + onLeave + available,
      onboard,
      on_leave: onLeave,
      available,
      onBoard: onboard,
      onLeave,
    },
  };
}

function emptyCrewList(page, limit, filter) {
  return {
    ok: true,
    data: [],
    crews: [],
    total: 0,
    count: 0,
    totalPages: 1,
    currentPage: page,
    page,
    limit,
    filter,
    counts: { all: 0, onboard: 0, on_leave: 0, available: 0, onBoard: 0, onLeave: 0 },
  };
}

async function getSharedCrewProfile(clientId, crewId) {
  const scope = clientScopeQuery(clientId);
  if (!scope) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }
  let id = oid(crewId);
  if (!id && isLiveReferenceCode(crewId)) {
    id = await resolveCrewMemberId(crewId, clientId);
  }
  if (!id) {
    const err = new Error('Invalid crew id');
    err.status = 400;
    throw err;
  }

  const crew = await Crew.findOne({ _id: id, ...scope })
    .populate('currentVessel', 'name imoNumber')
    .select('-documents.data')
    .lean();

  if (!crew) {
    const err = new Error('Crew not found');
    err.status = 404;
    throw err;
  }

  if (!crew.crewCode) {
    crew.crewCode = await ensureCrewCode(crew, clientId);
  }

  return serializeCrewProfile(crew);
}

async function createSharedCrew(clientId, body = {}, staffId = null) {
  const clientOid = oid(clientId);
  if (!clientOid) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const input = stripClientOwnedFields(body);
  let firstName = String(input.firstName || '').trim();
  let lastName = String(input.lastName || '').trim();
  const explicitFullName = String(input.fullName || '').trim();
  if ((!firstName || !lastName) && explicitFullName) {
    const split = splitFullName(explicitFullName);
    if (!firstName) firstName = split.firstName;
    if (!lastName) lastName = split.lastName;
  }
  const fullName = `${firstName} ${lastName}`.trim() || explicitFullName;

  const rank = String(input.rank || '').trim();
  assertValidCrewInput({ firstName, lastName, rank });

  const emailRaw = String(input.email || '').trim().toLowerCase();
  const email = emailRaw && emailRaw.includes('@') ? emailRaw : '';
  const phone = String(input.phone || '').trim();
  const phoneCountryCode = String(input.phoneCountryCode || '').trim();
  const nationality = String(input.nationality || '').trim();
  const dateOfBirth = input.dateOfBirth ? new Date(input.dateOfBirth) : null;
  const availabilityDate = input.availabilityDate || input.availableFrom
    ? new Date(input.availabilityDate || input.availableFrom)
    : new Date();

  const existing = await findExistingCrewForClient(clientOid, {
    email,
    fullName,
    firstName,
    lastName,
    rank,
  });
  if (existing) {
    if (!existing.crewCode) {
      existing.crewCode = await ensureCrewCode(existing, clientId);
    }
    const existingVesselId = await resolveCreateVesselId(clientOid, input);
    if (existingVesselId) {
      await Crew.updateOne({ _id: existing._id }, { $set: { currentVessel: existingVesselId } });
    }
    const populated = await Crew.findById(existing._id).populate('currentVessel', 'name').lean();
    const row = serializeCrewListItem(populated || existing);
    row.duplicate = true;
    return row;
  }

  const operationalStatus = 'available';
  const assignmentStatus = assignmentStatusForOperational(operationalStatus);
  const crewCode = await nextCrewCode(clientOid);
  const emailFinal = email || `noreply+${crewCode.toLowerCase()}@dexcrew.local`;
  const vesselId = await resolveCreateVesselId(clientOid, input);

  const crew = await Crew.create({
    crewCode,
    firstName,
    lastName,
    fullName,
    email: emailFinal,
    phone: phone || '000000',
    phoneCountryCode: phoneCountryCode || undefined,
    rank,
    nationality: nationality || 'Not specified',
    dateOfBirth: dateOfBirth && !Number.isNaN(dateOfBirth.getTime())
      ? dateOfBirth
      : new Date('1970-01-01'),
    availabilityDate: Number.isNaN(availabilityDate.getTime()) ? new Date() : availabilityDate,
    passportNo: String(input.passportNo || input.passport || '').trim() || undefined,
    manningAgentId: input.manningAgentId || input.manningAgent || undefined,
    bloodType: input.bloodType || 'Unknown',
    religion: input.religion || 'Not specified',
    vesselType: input.vesselType || undefined,
    preferredVesselType: input.preferredVesselType || undefined,
    status: 'approved',
    approvedForClients: true,
    clientCreated: true,
    clientShortlists: [clientOid],
    assignmentStatus,
    operationalStatus,
    currentVessel: vesselId || undefined,
    crewType: 'reliever',
    createdBy: staffId || undefined,
    verified: false,
    nextOfKin: input.nextOfKin && typeof input.nextOfKin === 'object'
      ? {
          fullName: input.nextOfKin.fullName || input.nextOfKinName || '',
          relationship: input.nextOfKin.relationship || '',
          phone: input.nextOfKin.phone || '',
          email: input.nextOfKin.email || '',
          address: input.nextOfKin.address || '',
        }
      : undefined,
    bankAccount: input.bankAccount && typeof input.bankAccount === 'object'
      ? {
          holderName: input.bankAccount.holderName || '',
          accountNumber: input.bankAccount.accountNumber || '',
          swiftCode: input.bankAccount.swiftCode || '',
          bankName: input.bankAccount.bankName || '',
          bankAddress: input.bankAccount.bankAddress || '',
        }
      : undefined,
    documents: {
      cv: placeholderDoc(input.cdc || input.seamanBookNo || 'CDC-pending'),
      passport: placeholderDoc(input.passportNo || input.passport || 'Passport-pending'),
      seamanBook: input.cdc || input.seamanBookNo
        ? placeholderDoc(input.cdc || input.seamanBookNo)
        : undefined,
    },
    adminNotes: [
      'Shared Crew Database — created via POST /api/crew',
      input.manningAgent ? `Manning Agent: ${input.manningAgent}` : null,
      staffId ? `Created by staff: ${staffId}` : null,
    ].filter(Boolean).join('. '),
  });

  const populated = await Crew.findById(crew._id).populate('currentVessel', 'name').lean();
  const serialized = serializeCrewListItem(populated || crew);
  emitCrewUpdated(clientId, serialized, 'created');
  return serialized;
}

async function updateSharedCrewContact(clientId, crewId, body = {}) {
  const scope = clientScopeQuery(clientId);
  if (!scope) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }
  let id = oid(crewId);
  if (!id && isLiveReferenceCode(crewId)) {
    id = await resolveCrewMemberId(crewId, clientId);
  }
  if (!id) {
    const err = new Error('Invalid crew id');
    err.status = 400;
    throw err;
  }

  const crew = await Crew.findOne({ _id: id, ...scope });
  if (!crew) {
    const err = new Error('Crew not found');
    err.status = 404;
    throw err;
  }

  const phone = body.phone != null ? String(body.phone).trim() : null;
  const email = body.email != null ? String(body.email).trim().toLowerCase() : null;
  const phoneCountryCode = body.phoneCountryCode != null
    ? String(body.phoneCountryCode).trim()
    : null;

  if (phone !== null) {
    if (!phone) {
      const err = new Error('Phone cannot be empty');
      err.status = 400;
      throw err;
    }
    crew.phone = phone;
  }
  if (email !== null) {
    if (!email) {
      const err = new Error('Email cannot be empty');
      err.status = 400;
      throw err;
    }
    const clash = await Crew.findOne({ email, _id: { $ne: id } }).select('_id').lean();
    if (clash) {
      const err = new Error('Another crew member already uses this email');
      err.status = 400;
      throw err;
    }
    crew.email = email;
  }
  if (phoneCountryCode !== null) {
    crew.phoneCountryCode = phoneCountryCode || undefined;
  }

  if (body.fullName != null && String(body.fullName).trim()) {
    crew.fullName = String(body.fullName).trim();
  }
  if (body.rank != null && String(body.rank).trim() && !/^select/i.test(String(body.rank))) {
    crew.rank = String(body.rank).trim();
  }
  if (body.nationality != null && String(body.nationality).trim()) {
    crew.nationality = String(body.nationality).trim();
  }
  if (body.dateOfBirth != null && String(body.dateOfBirth).trim()) {
    const dob = new Date(body.dateOfBirth);
    if (!Number.isNaN(dob.getTime())) crew.dateOfBirth = dob;
  }
  if (body.availabilityDate != null && String(body.availabilityDate).trim()) {
    const avail = new Date(body.availabilityDate);
    if (!Number.isNaN(avail.getTime())) crew.availabilityDate = avail;
  }
  if (body.bloodType != null) crew.bloodType = String(body.bloodType).trim() || undefined;
  if (body.religion != null) crew.religion = String(body.religion).trim() || undefined;
  if (body.vesselType != null) crew.vesselType = String(body.vesselType).trim() || undefined;

  // Next of Kin (object or flat fields)
  const nokIn = body.nextOfKin && typeof body.nextOfKin === 'object' ? body.nextOfKin : null;
  if (
    nokIn
    || body.nextOfKinFullName != null
    || body.nextOfKinRelationship != null
    || body.nextOfKinPhone != null
    || body.nextOfKinEmail != null
    || body.nextOfKinAddress != null
    || body.nextOfKinEmergencyPriority != null
    || body.nextOfKinAllotmentBeneficiary != null
  ) {
    const existing = crew.nextOfKin?.toObject ? crew.nextOfKin.toObject() : (crew.nextOfKin || {});
    crew.nextOfKin = {
      ...existing,
      ...(nokIn?.fullName != null || body.nextOfKinFullName != null
        ? { fullName: String(nokIn?.fullName ?? body.nextOfKinFullName ?? '').trim() }
        : {}),
      ...(nokIn?.relationship != null || body.nextOfKinRelationship != null
        ? { relationship: String(nokIn?.relationship ?? body.nextOfKinRelationship ?? '').trim() }
        : {}),
      ...(nokIn?.phone != null || body.nextOfKinPhone != null
        ? { phone: String(nokIn?.phone ?? body.nextOfKinPhone ?? '').trim() }
        : {}),
      ...(nokIn?.phoneCountryCode != null || body.nextOfKinPhoneCountryCode != null
        ? { phoneCountryCode: String(nokIn?.phoneCountryCode ?? body.nextOfKinPhoneCountryCode ?? '').trim() }
        : {}),
      ...(nokIn?.email != null || body.nextOfKinEmail != null
        ? { email: String(nokIn?.email ?? body.nextOfKinEmail ?? '').trim().toLowerCase() }
        : {}),
      ...(nokIn?.address != null || body.nextOfKinAddress != null
        ? { address: String(nokIn?.address ?? body.nextOfKinAddress ?? '').trim() }
        : {}),
      ...(nokIn?.emergencyPriority != null || body.nextOfKinEmergencyPriority != null
        ? { emergencyPriority: String(nokIn?.emergencyPriority ?? body.nextOfKinEmergencyPriority ?? '').trim() }
        : {}),
      ...(nokIn?.allotmentBeneficiary != null || body.nextOfKinAllotmentBeneficiary != null
        ? { allotmentBeneficiary: String(nokIn?.allotmentBeneficiary ?? body.nextOfKinAllotmentBeneficiary ?? '').trim() }
        : {}),
    };
  }

  // Bank details
  const bankIn = body.bankAccount && typeof body.bankAccount === 'object'
    ? body.bankAccount
    : (body.bankDetails && typeof body.bankDetails === 'object' ? body.bankDetails : null);
  if (
    bankIn
    || body.bankAccountHolderName != null
    || body.bankAccountNumber != null
    || body.bankSwiftCode != null
    || body.bankName != null
    || body.bankAddress != null
  ) {
    const existing = crew.bankAccount?.toObject ? crew.bankAccount.toObject() : (crew.bankAccount || {});
    crew.bankAccount = {
      ...existing,
      ...(bankIn?.holderName != null || body.bankAccountHolderName != null
        ? { holderName: String(bankIn?.holderName ?? body.bankAccountHolderName ?? '').trim() }
        : {}),
      ...(bankIn?.accountNumber != null || body.bankAccountNumber != null
        ? { accountNumber: String(bankIn?.accountNumber ?? body.bankAccountNumber ?? '').trim() }
        : {}),
      ...(bankIn?.swiftCode != null || body.bankSwiftCode != null
        ? { swiftCode: String(bankIn?.swiftCode ?? body.bankSwiftCode ?? '').trim() }
        : {}),
      ...(bankIn?.bankName != null || body.bankName != null
        ? { bankName: String(bankIn?.bankName ?? body.bankName ?? '').trim() }
        : {}),
      ...(bankIn?.bankAddress != null || body.bankAddress != null
        ? { bankAddress: String(bankIn?.bankAddress ?? body.bankAddress ?? '').trim() }
        : {}),
    };
  }

  // Allow operational status update if explicitly provided (no invent approval flow)
  const nextOp = normalizeOperationalStatus(body.operationalStatus || body.status);
  if (nextOp) {
    crew.operationalStatus = nextOp;
    crew.assignmentStatus = assignmentStatusForOperational(nextOp);
    if (nextOp === 'onboard') crew.crewType = 'onboard';
  }

  crew.lastUpdated = new Date();
  await crew.save();

  const populated = await Crew.findById(crew._id)
    .populate('currentVessel', 'name')
    .select('-documents.data')
    .lean();

  const serialized = serializeCrewProfile(populated || crew);
  emitCrewUpdated(clientId, serialized, 'updated');
  return serialized;
}

/** Alias — Edit Profile uses same updater for general / NOK / bank / contact */
const updateSharedCrewProfile = updateSharedCrewContact;

/**
 * Apply operational status after crew-change complete (ON / OFF signers).
 */
function applyOperationalStatusOnCrew(crew, operationalStatus) {
  const op = normalizeOperationalStatus(operationalStatus);
  if (!crew || !op) return crew;
  crew.operationalStatus = op;
  crew.assignmentStatus = assignmentStatusForOperational(op);
  if (op === 'onboard') crew.crewType = 'onboard';
  return crew;
}

function roleAllowed(role, list) {
  return !!role && list.includes(role);
}

module.exports = {
  SHARED_CREW_VIEW_ROLES,
  SHARED_CREW_CREATE_ROLES,
  SHARED_CREW_CONTACT_EDIT_ROLES,
  OPERATIONAL_STATUSES,
  normalizeOperationalStatus,
  deriveOperationalStatus,
  operationalStatusForAssignment,
  assignmentStatusForOperational,
  applyOperationalStatusOnCrew,
  listSharedCrew,
  getSharedCrewProfile,
  createSharedCrew,
  updateSharedCrewContact,
  updateSharedCrewProfile,
  serializeCrewListItem,
  serializeCrewProfile,
  stripClientOwnedFields,
  roleAllowed,
};
