/**
 * Phase 1 shared crewing helpers — dashboard KPIs + fleet vessels.
 * Mounted at /api/crewing-phase1
 */
const express = require('express');
const mongoose = require('mongoose');
const { auth, clientAuth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { ROLES } = require('../config/roles');
const Vessel = require('../models/Vessel');
const Crew = require('../models/Crew');
const CrewChange = require('../models/CrewChange');
const Approval = require('../models/Approval');
const CrewContract = require('../models/CrewContract');
const { listClientCertificates } = require('../services/certificateService');
const { buildCrewingKpis } = require('../services/crewingKpiService');
const { backfillMissingVesselCodes } = require('../services/referenceIdService');

const router = express.Router();

const CREWING_PHASE1_ROLES = new Set([
  ROLES.ADMIN,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.TECH_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.DPA,
  ROLES.OPS_MANAGER,
  ROLES.PORT_CAPTAIN,
  ROLES.TECH_SUPERINTENDENT,
]);

function assertCrewingPhase1Access(req, res, next) {
  if (req.userType === 'admin') return next();
  if (!req.user?.isStaff && req.userType === 'client') return next();
  if (req.portalRole && CREWING_PHASE1_ROLES.has(req.portalRole)) return next();
  return res.status(403).json({
    ok: false,
    message: 'Not authorized to access crewing KPIs',
    yourRole: req.portalRole || null,
  });
}

router.use(auth);
router.use(clientAuth);
router.use(attachPortalRole);
router.use(assertCrewingPhase1Access);

function getClientId(req) {
  return req.user?._id || null;
}

function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d, days) {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

/**
 * GET /api/crewing-phase1/dashboard
 */
router.get('/dashboard', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }

    const oid = new mongoose.Types.ObjectId(clientId);
    const today = startOfDay();
    const in30 = addDays(today, 30);
    const in90 = addDays(today, 90);

    const [
      vesselCount,
      crewCount,
      activeContracts,
      expiringContracts,
      pendingApprovals,
      openCrewChanges,
      certificates,
    ] = await Promise.all([
      Vessel.countDocuments({ client: clientId }),
      Crew.countDocuments({
        $or: [{ clientShortlists: oid }, { clientCreated: true, clientShortlists: oid }],
      }),
      CrewContract.countDocuments({
        client: clientId,
        status: { $in: ['Active', 'Upcoming', 'Pending Signature'] },
      }),
      CrewContract.countDocuments({
        client: clientId,
        endDate: { $gte: today, $lte: in90 },
        status: { $nin: ['Terminated', 'Cancelled', 'Expired'] },
      }),
      Approval.countDocuments({
        client: clientId,
        status: 'pending',
      }),
      CrewChange.countDocuments({
        client: clientId,
        status: { $in: ['draft', 'pending_approval', 'approved'] },
      }),
      listClientCertificates(clientId, {}),
    ]);

    const certsExpiring30 = certificates.filter((c) => {
      if (!c.expiryDate) return false;
      const d = new Date(c.expiryDate);
      return d >= today && d <= in30;
    }).length;
    const certsExpired = certificates.filter((c) => {
      if (!c.expiryDate) return false;
      return new Date(c.expiryDate) < today;
    }).length;

    res.json({
      ok: true,
      role: req.portalRole || null,
      data: {
        vessels: vesselCount,
        managedCrew: crewCount,
        activeContracts,
        expiringContracts90: expiringContracts,
        pendingApprovals,
        openCrewChanges,
        certificatesTotal: certificates.length,
        certificatesExpiring30: certsExpiring30,
        certificatesExpired: certsExpired,
      },
    });
  } catch (error) {
    console.error('[crewing-phase1/dashboard]', error);
    res.status(500).json({ ok: false, message: 'Failed to load dashboard' });
  }
});

/**
 * GET /api/crewing-phase1/kpis
 * Live KPI dashboard + officer overview metrics
 */
router.get('/kpis', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const actor = {
      role: req.portalRole || null,
      userType: req.userType || '',
      userId: req.user?._id || null,
      staffId: req.user?.staffId || null,
      staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
      assignedVesselIds: Array.isArray(req.user?.assignedVesselIds) ? req.user.assignedVesselIds : [],
    };
    const data = await buildCrewingKpis(clientId, actor);
    res.json({ ok: true, role: req.portalRole || null, data });
  } catch (error) {
    console.error('[crewing-phase1/kpis]', error);
    res.status(500).json({ ok: false, message: 'Failed to load KPIs' });
  }
});

/**
 * GET /api/crewing-phase1/vessels
 */
router.get('/vessels', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }

    const vesselQuery = { client: clientId };

    if (req.user?.isStaff) {
      const assignedIds = Array.isArray(req.user?.assignedVesselIds)
        ? req.user.assignedVesselIds.filter(Boolean)
        : [];
      if (assignedIds.length === 0) {
        return res.json({ ok: true, data: [], awaitingVesselAssignment: true });
      }
      vesselQuery._id = { $in: assignedIds };
    }

    const vessels = await Vessel.find(vesselQuery)
      .select('_id vesselCode name imo status vesselType')
      .sort({ name: 1 })
      .lean();

    await backfillMissingVesselCodes(vessels, clientId);

    res.json({
      ok: true,
      data: vessels.map((v) => ({
        _id: v._id,
        id: String(v._id),
        vesselCode: v.vesselCode || '',
        name: v.name,
        imo: v.imo,
        status: v.status,
        vesselType: v.vesselType,
        isLive: true,
      })),
    });
  } catch (error) {
    console.error('[crewing-phase1/vessels]', error);
    res.status(500).json({ ok: false, message: 'Failed to load vessels' });
  }
});

module.exports = router;
