/**
 * Phase 1 — Client-scoped Crew list + Quick Add
 * Mounted at /api/client/crew
 *
 * GET  /           — list client crew (for dropdowns / crew DB)
 * POST /           — quick-add crew from Officer/HR portals
 * GET  /:id        — single crew detail
 */
const express = require('express');
const mongoose = require('mongoose');
const { auth, clientAuth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const Crew = require('../models/Crew');
const CrewContract = require('../models/CrewContract');
const { getSharedCrewProfile, createSharedCrew } = require('../services/sharedCrewDatabaseService');
const { backfillMissingCrewCodes } = require('../services/referenceIdService');
const { scheduleClientCrewHygiene } = require('../services/crewHygieneService');
const { enrichCrewListWithVesselFields } = require('../services/vesselStaffAssignmentService');

const router = express.Router();

router.use(auth);
router.use(clientAuth);
router.use(attachPortalRole);

function getClientId(req) {
  return req.user?._id || null;
}

function displayName(crew) {
  return (
    crew.fullName
    || [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean).join(' ')
    || ''
  ).trim();
}

function certsStatusSummary(records = []) {
  const list = Array.isArray(records) ? records : [];
  if (!list.length) return { label: '—', tone: 'gray', expired: 0, expiring: 0, valid: 0 };

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let expired = 0;
  let expiring = 0;
  let valid = 0;
  list.forEach((rec) => {
    if (!rec?.expiryDate) return;
    const exp = new Date(rec.expiryDate);
    if (Number.isNaN(exp.getTime())) return;
    const days = Math.ceil((exp - today) / 86400000);
    if (days < 0) expired += 1;
    else if (days <= 90) expiring += 1;
    else valid += 1;
  });

  if (expired > 0) return { label: `${expired} Expired`, tone: 'danger', expired, expiring, valid };
  if (expiring > 0) return { label: `${expiring} Expiring`, tone: 'gold', expired, expiring, valid };
  if (valid > 0 || list.length) return { label: 'Valid', tone: 'green', expired, expiring, valid };
  return { label: '—', tone: 'gray', expired, expiring, valid };
}

function serializeCrew(doc) {
  if (!doc) return null;
  const c = doc.toObject ? doc.toObject() : doc;
  const vesselObj = c.currentVessel && typeof c.currentVessel === 'object' ? c.currentVessel : null;
  const certs = certsStatusSummary(c.certificateRecords);
  return {
    _id: c._id,
    id: String(c._id),
    crewCode: c.crewCode || '',
    fullName: displayName(c),
    email: c.email || '',
    phone: c.phone || '',
    rank: c.rank || '',
    nationality: c.nationality || '',
    dateOfBirth: c.dateOfBirth ? new Date(c.dateOfBirth).toISOString().slice(0, 10) : '',
    availabilityDate: c.availabilityDate
      ? new Date(c.availabilityDate).toISOString().slice(0, 10)
      : '',
    status: c.status || 'pending',
    assignmentStatus: c.assignmentStatus || 'Unassigned',
    operationalStatus: c.operationalStatus
      || (c.assignmentStatus === 'Assigned'
        ? 'onboard'
        : c.assignmentStatus === 'On Leave'
          ? 'on_leave'
          : 'available'),
    clientCreated: !!c.clientCreated,
    currentVessel: vesselObj
      ? { _id: vesselObj._id, name: vesselObj.name || '' }
      : (c.currentVessel || null),
    vessel: vesselObj?.name || '',
    passportNo: c.passportNo || c.documents?.passport?.name || '',
    seamanBookNo: c.seamanBookNo || c.documents?.seamanBook?.name || '',
    certsStatus: certs.label,
    certsTone: certs.tone,
    contractEnd: '',
    createdAt: c.submittedAt || c.createdAt,
    updatedAt: c.lastUpdated || c.updatedAt,
  };
}

/**
 * Prefer client shortlisted / client-created crew for this client.
 */
async function listForClient(clientId, { search, limit = 500, page = 1 } = {}) {
  const oid = new mongoose.Types.ObjectId(clientId);
  const primary = {
    $or: [
      { clientShortlists: oid },
      { clientCreated: true, clientShortlists: oid },
    ],
  };

  if (search) {
    primary.$and = [
      {
        $or: [
          { crewCode: { $regex: search, $options: 'i' } },
          { fullName: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
          { rank: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } },
        ],
      },
    ];
  }

  const skip = (Math.max(1, page) - 1) * Math.min(500, Math.max(1, limit));
  const take = Math.min(500, Math.max(1, Number(limit) || 500));

  scheduleClientCrewHygiene(clientId);

  const [crews, total] = await Promise.all([
    Crew.find(primary)
      .populate('currentVessel', 'name')
      .select('-documents.data -seaServiceRecords -trainingRecords -medicalRecords -travelHistory')
      .sort({ submittedAt: -1 })
      .skip(skip)
      .limit(take)
      .lean(),
    Crew.countDocuments(primary),
  ]);

  await backfillMissingCrewCodes(crews, clientId);

  // Unique by id / email / normalized name (newest already first via sort)
  const seenId = new Set();
  const seenEmail = new Set();
  const seenName = new Set();
  const unique = [];
  for (const doc of crews) {
    const s = serializeCrew(doc);
    if (!s) continue;
    const id = String(s.id || '');
    const email = String(s.email || '').trim().toLowerCase();
    const name = String(s.fullName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (id && seenId.has(id)) continue;
    if (email && email.includes('@') && seenEmail.has(email)) continue;
    if (name.length >= 3 && seenName.has(name)) continue;
    if (id) seenId.add(id);
    if (email && email.includes('@')) seenEmail.add(email);
    if (name.length >= 3) seenName.add(name);
    unique.push(s);
  }

  await enrichCrewListWithVesselFields(clientId, unique);

  return { crews: unique, total: unique.length || total };
}

/**
 * GET /api/client/crew
 */
router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 500;
    const search = String(req.query.search || '').trim();

    const { crews, total } = await listForClient(clientId, { search, limit, page });

    res.json({
      crews,
      total,
      count: crews.length,
      totalPages: Math.ceil(total / limit) || 1,
      currentPage: page,
    });
  } catch (error) {
    console.error('[client/crew] GET error:', error);
    res.status(500).json({ message: 'Failed to load crew' });
  }
});

/**
 * POST /api/client/crew — Quick Add from portals
 */
router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }

    const body = req.body || {};
    const crew = await createSharedCrew(clientId, {
      ...body,
      adminNotes: body.manningAgent
        ? `Quick Add via portal. Manning Agent: ${body.manningAgent}`
        : 'Quick Add via portal',
    }, req.user?.staffId);

    res.status(201).json({
      message: 'Crew member created',
      crew,
    });
  } catch (error) {
    console.error('[client/crew] POST error:', error);
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Crew with this email already exists' });
    }
    res.status(error.status || 500).json({ message: error.message || 'Failed to create crew' });
  }
});

/**
 * GET /api/client/crew/:id
 * Full shared profile sections (same payload shape as GET /api/crew/:id)
 */
router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ message: 'Client context required' });
    }
    const crew = await getSharedCrewProfile(clientId, req.params.id);
    res.json({ crew });
  } catch (error) {
    console.error('[client/crew] GET :id error:', error);
    res.status(error.status || 500).json({ message: error.message || 'Failed to load crew' });
  }
});

module.exports = router;
