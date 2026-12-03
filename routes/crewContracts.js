const express = require('express');
const { auth, clientAuth, vesselAuth } = require('../middleware/auth');
const CrewContract = require('../models/CrewContract');
const Vessel = require('../models/Vessel');
const CrewAssignment = require('../models/CrewAssignment');
const {
  attachStaffAssignmentsToFleetVessels,
  getVesselStaffAssignmentPayload,
} = require('../services/vesselStaffAssignmentService');

function toNonNegInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n);
}

function serializeCrewMatrix(vessel = {}) {
  const m = vessel.crewMatrix && typeof vessel.crewMatrix === 'object' ? vessel.crewMatrix : {};
  const officersRequired = toNonNegInt(m.officersRequired, 0);
  const ratingsRequired = toNonNegInt(m.ratingsRequired, 0);
  const matrixVersion = String(m.matrixVersion || '').trim();
  const defined = Boolean(
    matrixVersion
    || officersRequired
    || ratingsRequired
    || toNonNegInt(m.monthlyBudget, 0)
    || String(m.positionBreakdown || '').trim()
    || String(m.agreedWithShipowner || '').trim()
    || String(m.status || '').trim()
    || m.updatedAt
  );
  return {
    defined,
    vesselType: String(m.vesselType || vessel.vesselType || '').trim(),
    shipowner: String(m.shipowner || vessel.registeredOwner || '').trim(),
    flagState: String(m.flagState || vessel.flagState || '').trim(),
    officersRequired,
    ratingsRequired,
    totalRequired: officersRequired + ratingsRequired,
    monthlyBudget: toNonNegInt(m.monthlyBudget, 0),
    matrixVersion,
    positionBreakdown: String(m.positionBreakdown || '').trim(),
    specialRequirements: String(m.specialRequirements || '').trim(),
    agreementFileName: String(m.agreementFileName || '').trim(),
    agreedWithShipowner: String(m.agreedWithShipowner || '').trim(),
    notify: String(m.notify || '').trim(),
    status: String(m.status || (defined ? 'Active' : '')).trim(),
    updatedAt: m.updatedAt || null,
    updatedByName: String(m.updatedByName || '').trim(),
  };
}

function crewMatrixStatusFromAgreement(agreed) {
  const s = String(agreed || '').toLowerCase();
  if (s.includes('yes')) return 'Active';
  if (s.includes('sent')) return 'Sent for Review';
  if (s.includes('revision')) return 'Requires Revision';
  if (s.includes('pending') || s.includes('no')) return 'Pending';
  return 'Active';
}

const normalizeCrewRankKey = (rank) => {
  const key = String(rank || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]/g, ' ')
    .replace(/\s+/g, ' ');
  const aliases = {
    master: 'master',
    captain: 'master',
    'master (captain)': 'master',
    'chief engineer': 'chief engineer',
    'c/e': 'chief engineer',
    'chief officer': 'chief officer',
    'c/o': 'chief officer',
    'chief mate': 'chief officer',
    '2nd engineer': '2nd engineer',
    'second engineer': '2nd engineer',
    '2/e': '2nd engineer',
    '3rd engineer': '3rd engineer',
    'third engineer': '3rd engineer',
    '3/e': '3rd engineer',
    '2nd officer': '2nd officer',
    'second officer': '2nd officer',
    '2/o': '2nd officer',
    '2nd mate': '2nd officer',
    '3rd officer': '3rd officer',
    'third officer': '3rd officer',
    '3/o': '3rd officer',
    '3rd mate': '3rd officer',
    eto: 'eto',
    bosun: 'bosun',
    'ab/os': 'ab/os',
    ab: 'ab/os',
    os: 'ab/os',
    'able seaman': 'ab/os',
    'oiler/wiper': 'oiler/wiper',
    oiler: 'oiler/wiper',
    wiper: 'oiler/wiper',
    'cook/steward': 'cook/steward',
    cook: 'cook/steward',
    steward: 'cook/steward',
  };
  return aliases[key] || key;
};

const ranksMatch = (a, b) => normalizeCrewRankKey(a) === normalizeCrewRankKey(b);

const vesselsMatch = (a, b) => {
  const left = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const right = String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!left || !right) return false;
  return left === right;
};

const generateNextContractId = async (clientId) => {
  const year = new Date().getFullYear();
  const prefix = `SEA-${year}-`;
  const latest = await CrewContract.find({
    client: clientId,
    contractId: new RegExp(`^${prefix}\\d{4}$`),
  })
    .sort({ contractId: -1 })
    .limit(1)
    .lean();

  let next = 1;
  if (latest.length) {
    const tail = latest[0].contractId.slice(prefix.length);
    const parsed = parseInt(tail, 10);
    if (!Number.isNaN(parsed)) next = parsed + 1;
  }
  return `${prefix}${String(next).padStart(4, '0')}`;
};

const serializeContract = (doc) => {
  if (!doc) return null;
  const c = doc.toObject ? doc.toObject() : doc;
  return {
    id: c.contractId,
    contractId: c.contractId,
    crewMember: c.crewMember,
    crewMemberFull: c.crewMemberFull,
    rank: c.rank,
    vessel: c.vessel,
    startDate: c.startDate ? new Date(c.startDate).toISOString().slice(0, 10) : '',
    endDate: c.endDate ? new Date(c.endDate).toISOString().slice(0, 10) : '',
    durationLabel: c.durationLabel,
    durationFull: c.durationFull,
    contractType: c.contractType,
    status: c.status,
    basicWage: c.basicWage,
    leavePay: c.leavePay,
    fixedOvertime: c.fixedOvertime,
    cba: c.cba,
    allotment: c.allotment,
    insurance: c.insurance,
    specialConditions: c.specialConditions,
    sentForSignature: c.sentForSignature,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
};

/** Vessel-side: look up a contract ID for crew login. */
const vesselRouter = express.Router();
vesselRouter.use(auth);
vesselRouter.use(vesselAuth);

vesselRouter.get('/crew-contracts/lookup/:contractId', async (req, res) => {
  try {
    const id = String(req.params.contractId || '').trim().toUpperCase();
    if (!id) {
      return res.status(400).json({ ok: false, message: 'Contract ID is required.' });
    }
    const contract = await CrewContract.findOne({ contractId: id }).lean();
    if (!contract) {
      return res.status(404).json({ ok: false, message: 'Invalid credentials' });
    }

    const selectedRank = String(req.query.rank || '').trim();
    const vesselName = String(req.query.vessel || '').trim();

    if (!selectedRank || !contract.rank || !ranksMatch(contract.rank, selectedRank)) {
      return res.status(403).json({
        ok: false,
        code: 'rank-mismatch',
        message: contract.rank
          ? `This Contract ID is assigned to "${contract.rank}" on ${contract.vessel || 'the selected vessel'}. You selected "${selectedRank || 'no rank'}". Please choose the correct rank and try again.`
          : 'This contract has no rank. Open the contract and choose the rank before signing in.',
      });
    }

    if (!vesselsMatch(contract.vessel, vesselName)) {
      return res.status(403).json({
        ok: false,
        code: 'vessel-mismatch',
        message: contract.vessel
          ? `This Contract ID belongs to vessel "${contract.vessel}", not "${vesselName || 'this vessel'}". Sign in from that vessel.`
          : 'This contract is not linked to a vessel. Choose the vessel on the contract before signing in.',
      });
    }

    res.json({
      ok: true,
      contract: {
        id: contract.contractId,
        contractId: contract.contractId,
        crewMember: contract.crewMember,
        crewMemberFull: contract.crewMemberFull,
        rank: contract.rank,
        vessel: contract.vessel,
        startDate: contract.startDate
          ? new Date(contract.startDate).toISOString().slice(0, 10)
          : '',
        endDate: contract.endDate
          ? new Date(contract.endDate).toISOString().slice(0, 10)
          : '',
        status: contract.status,
      },
    });
  } catch (error) {
    console.error('Crew contract lookup error:', error);
    res.status(500).json({ ok: false, message: 'Server error' });
  }
});

/** Client / Crewing Officer: CRUD for crew contracts. */
const clientRouter = express.Router();
clientRouter.use(auth);
clientRouter.use(clientAuth);

/**
 * GET /api/client/crewing/fleet-vessels-stats
 * Live vessels for the logged-in client (forms + fleet screens).
 */
clientRouter.get('/fleet-vessels-stats', async (req, res) => {
  try {
    const clientId = req.user._id;
    const vesselQuery = {
      client: clientId,
      status: { $ne: 'Archived' },
    };

    // Staff: only assigned vessels; none assigned → empty list (not full client fleet)
    if (req.user?.isStaff) {
      const assignedIds = Array.isArray(req.user?.assignedVesselIds)
        ? req.user.assignedVesselIds.filter(Boolean)
        : [];
      if (assignedIds.length === 0) {
        return res.json({
          success: true,
          vessels: [],
          count: 0,
          awaitingVesselAssignment: true,
        });
      }
      vesselQuery._id = { $in: assignedIds };
    }

    const vessels = await Vessel.find(vesselQuery)
      .select('name imo mmsi callSign flagState vesselType yearBuilt status registeredOwner fleet crewMatrix')
      .populate('fleet', 'name')
      .sort({ name: 1 })
      .lean();

    const vesselIds = vessels.map((v) => v._id);
    const onboardAgg = vesselIds.length
      ? await CrewAssignment.aggregate([
          {
            $match: {
              vessel: { $in: vesselIds },
              status: { $in: ['Active', 'Pending Joining'] },
            },
          },
          { $group: { _id: '$vessel', count: { $sum: 1 } } },
        ])
      : [];
    const onLeaveAgg = vesselIds.length
      ? await CrewAssignment.aggregate([
          {
            $match: {
              vessel: { $in: vesselIds },
              status: 'On Leave',
            },
          },
          { $group: { _id: '$vessel', count: { $sum: 1 } } },
        ])
      : [];

    const onboardMap = new Map(onboardAgg.map((r) => [String(r._id), r.count]));
    const onLeaveMap = new Map(onLeaveAgg.map((r) => [String(r._id), r.count]));

    const payload = vessels.map((v) => {
      const onBoardCount = onboardMap.get(String(v._id)) || 0;
      const onLeaveCount = onLeaveMap.get(String(v._id)) || 0;
      return {
        _id: v._id,
        id: v._id,
        name: v.name,
        imo: v.imo || '',
        mmsi: v.mmsi || '',
        callSign: v.callSign || '',
        flagState: v.flagState || '',
        vesselType: v.vesselType || '',
        yearBuilt: v.yearBuilt || null,
        registeredOwner: v.registeredOwner || '',
        status: v.status || 'Active',
        fleet: v.fleet?.name || '',
        isLive: v.status === 'Active',
        stats: { onBoardCount, onLeaveCount },
        crewOnBoard: [],
        crewOnLeave: [],
        crewMatrix: serializeCrewMatrix(v),
      };
    });

    const vesselsWithStaff = await attachStaffAssignmentsToFleetVessels(clientId, payload);

    res.json({
      success: true,
      vessels: vesselsWithStaff,
      count: vesselsWithStaff.length,
    });
  } catch (e) {
    console.error('[fleet-vessels-stats]', e);
    res.status(500).json({ message: 'Failed to load fleet vessels' });
  }
});

/**
 * GET /api/client/crewing/vessel-staff-assignments
 * Admin Assigned Vessels → staff names per vessel (for Fleet UI).
 */
clientRouter.get('/vessel-staff-assignments', async (req, res) => {
  try {
    const clientId = req.user._id;
    const payload = await getVesselStaffAssignmentPayload(clientId);
    res.json({ success: true, ...payload });
  } catch (e) {
    console.error('[vessel-staff-assignments]', e);
    res.status(500).json({ message: 'Failed to load vessel staff assignments' });
  }
});

clientRouter.get('/crew-contracts', async (req, res) => {
  try {
    const docs = await CrewContract.find({ client: req.user._id })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ contracts: docs.map(serializeContract) });
  } catch (e) {
    console.error('crewing list crew-contracts', e);
    res.status(500).json({ message: 'Server error' });
  }
});

clientRouter.post('/crew-contracts', async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.startDate || !body.endDate) {
      return res.status(400).json({ message: 'Start date and end date are required.' });
    }
    if (!body.crewMember && !body.crewMemberFull) {
      return res.status(400).json({ message: 'Crew member is required.' });
    }
    if (!body.vessel) {
      return res.status(400).json({ message: 'Vessel is required.' });
    }
    if (!body.rank) {
      return res.status(400).json({ message: 'Rank is required.' });
    }

    const contractId = await generateNextContractId(req.user._id);

    const doc = await CrewContract.create({
      contractId,
      client: req.user._id,
      crewMember: body.crewMember || '',
      crewMemberFull: body.crewMemberFull || body.crewMember || '',
      rank: body.rank || '',
      vessel: body.vessel || '',
      startDate: new Date(body.startDate),
      endDate: new Date(body.endDate),
      durationLabel: body.durationLabel || '',
      durationFull: body.durationFull || '',
      contractType: body.contractType || 'SEA Contract (MLC 2006)',
      status: body.status || 'Active',
      basicWage: Number(body.basicWage) || 0,
      leavePay: Number(body.leavePay) || 0,
      fixedOvertime: Number(body.fixedOvertime) || 0,
      cba: body.cba || '',
      allotment: Number(body.allotment) || 0,
      insurance: body.insurance || '',
      specialConditions: body.specialConditions || '',
      sentForSignature: !!body.sentForSignature,
      createdBy: req.user.staffId || undefined,
    });

    res.status(201).json({ contract: serializeContract(doc) });
  } catch (e) {
    console.error('crewing create crew-contract', e);
    if (e.code === 11000) {
      return res.status(409).json({ message: 'Contract ID already exists. Please retry.' });
    }
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * PUT /api/client/crewing/crew-matrix
 * Save Define / Edit Crew Matrix against a live fleet vessel.
 */
clientRouter.put('/crew-matrix', async (req, res) => {
  try {
    const body = req.body || {};
    const vesselId = String(body.vesselId || body.vessel || body.id || '').trim();
    if (!vesselId) {
      return res.status(400).json({ ok: false, message: 'Vessel is required' });
    }

    const vessel = await Vessel.findOne({
      _id: vesselId,
      client: req.user._id,
      status: { $ne: 'Archived' },
    });
    if (!vessel) {
      return res.status(404).json({ ok: false, message: 'Vessel not found' });
    }

    const officersRequired = toNonNegInt(body.officersRequired, 0);
    const ratingsRequired = toNonNegInt(body.ratingsRequired, 0);
    const monthlyBudget = toNonNegInt(body.monthlyBudget, 0);
    const vesselType = String(body.vesselType || '').trim();
    const shipowner = String(body.shipowner || '').trim();
    const flagState = String(body.flagState || '').trim();
    const agreedWithShipowner = String(body.agreedWithShipowner || '').trim();

    vessel.crewMatrix = {
      vesselType,
      shipowner,
      flagState,
      officersRequired,
      ratingsRequired,
      monthlyBudget,
      matrixVersion: String(body.matrixVersion || '').trim(),
      positionBreakdown: String(body.positionBreakdown || '').trim(),
      specialRequirements: String(body.specialRequirements || '').trim(),
      agreementFileName: String(body.agreementFileName || '').trim(),
      agreedWithShipowner,
      notify: String(body.notify || '').trim(),
      status: crewMatrixStatusFromAgreement(agreedWithShipowner),
      updatedAt: new Date(),
      updatedByName: String(req.user.staffName || req.user.contactPerson || '').trim(),
    };

    if (vesselType) vessel.vesselType = vesselType;
    if (flagState) vessel.flagState = flagState;
    if (shipowner) vessel.registeredOwner = shipowner;
    vessel.updatedAt = new Date();
    vessel.markModified('crewMatrix');
    await vessel.save();

    return res.json({
      ok: true,
      message: 'Crew matrix saved',
      vessel: {
        _id: vessel._id,
        id: vessel._id,
        name: vessel.name,
        vesselType: vessel.vesselType || '',
        flagState: vessel.flagState || '',
        registeredOwner: vessel.registeredOwner || '',
        crewMatrix: serializeCrewMatrix(vessel),
      },
    });
  } catch (e) {
    console.error('[PUT /client/crewing/crew-matrix]', e);
    return res.status(500).json({ ok: false, message: 'Failed to save crew matrix' });
  }
});

clientRouter.delete('/crew-contracts/:contractId', async (req, res) => {
  try {
    const id = String(req.params.contractId || '').trim().toUpperCase();
    const result = await CrewContract.findOneAndDelete({
      client: req.user._id,
      contractId: id,
    });
    if (!result) {
      return res.status(404).json({ message: 'Contract not found.' });
    }
    res.json({ ok: true, contractId: id });
  } catch (e) {
    console.error('crewing delete crew-contract', e);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = { vesselRouter, clientRouter };
