/**
 * Crew Database & Profiles — shared CrewMember collection
 * Mounted at /api/crew *before* routes/crew.js
 *
 * Record ID: crewCode (CDX-nnnnnn)
 * GET  /api/crew
 * POST /api/crew
 * PUT  /api/crew  |  PUT /api/crew/:id
 * GET  /api/crew/:id
 *
 * View-only write (POST): MD Director, Fleet Director, HR Director → 403
 * Write: Crewing Officer / Coordinator / Senior CO / Manager / Superintendent
 * Pending: Crewing office
 * Completed history: Crewing office + Master (own vessel)
 */

const express = require('express');
const { auth, clientAuth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const {
  isCrewingOffice,
  isVesselMaster,
  isHod,
} = require('../utils/crewChangeRoles');
const { isLiveReferenceCode } = require('../services/referenceIdService');
const {
  SHARED_CREW_VIEW_ROLES,
  SHARED_CREW_CREATE_ROLES,
  SHARED_CREW_CONTACT_EDIT_ROLES,
  listSharedCrew,
  getSharedCrewProfile,
  createSharedCrew,
  updateSharedCrewContact,
  roleAllowed,
} = require('../services/sharedCrewDatabaseService');

const router = express.Router();

function crewAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Not authenticated',
      message: 'Not authenticated',
    });
  }
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    return req.user?.vessel?.client || req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function designationAllows(req, kind) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (kind === 'view') {
    return (
      /managing\s*director|\bmd\b/.test(d)
      || /fleet\s*director/.test(d)
      || /hr\s*director/.test(d)
      || /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*officer/.test(d)
      || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
      || /\bmaster\b/.test(d)
      || /\bhod\b|head of/.test(d)
    );
  }
  if (kind === 'create') {
    return (
      /crewing\s*officer/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
      || /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
    );
  }
  if (kind === 'contact') {
    return (
      /hr\s*director/.test(d)
      || /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*officer/.test(d)
      || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    );
  }
  return false;
}

function forbidden(res, message = 'Role not permitted for this action') {
  return res.status(403).json({
    ok: false,
    error: message,
    message,
  });
}

function assertPortalView(req, res) {
  if (req.userType === 'admin') return false;
  const role = getRole(req);
  if (roleAllowed(role, SHARED_CREW_VIEW_ROLES) || designationAllows(req, 'view')) return true;
  forbidden(res, 'Not authorized to view shared Crew Database');
  return null;
}

function assertPortalCreate(req, res) {
  if (req.userType === 'admin') return false;
  const role = getRole(req);
  if (roleAllowed(role, SHARED_CREW_CREATE_ROLES) || designationAllows(req, 'create')) return true;
  forbidden(res);
  return null;
}

function assertPortalContactEdit(req, res) {
  if (req.userType === 'admin') return false;
  const role = getRole(req);
  if (roleAllowed(role, SHARED_CREW_CONTACT_EDIT_ROLES) || designationAllows(req, 'contact')) {
    return true;
  }
  forbidden(res);
  return null;
}

function listActor(req) {
  const crewingOffice = isCrewingOffice(req.user);
  const master = isVesselMaster(req.user, req.userType);
  const hod = isHod(req.user, req.userType) || getRole(req) === ROLES.HOD;
  const ownVesselId = req.userType === 'vessel'
    ? (req.user.vessel?._id || req.user.vessel)
    : null;
  const assigned = Array.isArray(req.user?.assignedVesselIds)
    ? req.user.assignedVesselIds
    : [];
  const isVesselBound = req.userType === 'vessel' || (hod && assigned.length > 0);
  const boundVesselIds = req.userType === 'vessel'
    ? (ownVesselId ? [ownVesselId] : [])
    : (hod ? assigned : []);

  return {
    userType: req.userType,
    ownVesselId,
    boundVesselIds,
    isVesselBound,
    isStaff: !!req.user?.isStaff,
    assignedVesselIds: assigned,
    assignedVessels: Array.isArray(req.user?.assignedVessels) ? req.user.assignedVessels : [],
    canSeePending: req.userType === 'admin' || crewingOffice,
    canSeeCompleted: req.userType === 'admin' || crewingOffice || master || hod,
  };
}

function isCrewIdParam(value) {
  const raw = String(value || '').trim();
  if (/^[a-fA-F0-9]{24}$/.test(raw)) return true;
  return isLiveReferenceCode(raw);
}

/**
 * Portal-only middleware stack. Admin → fall through to routes/crew.js.
 */
function portalOrFallthrough(req, res, next) {
  if (req.userType === 'admin') return next('router');
  if (req.userType === 'vessel') return attachPortalRole(req, res, next);
  return clientAuth(req, res, () => attachPortalRole(req, res, next));
}

// ─── GET /api/crew ─────────────────────────────────────────────
router.get('/', crewAuth, portalOrFallthrough, async (req, res) => {
  try {
    if (assertPortalView(req, res) !== true) return;

    const clientId = getClientId(req);
    const result = await listSharedCrew(clientId, req.query || {}, listActor(req));
    res.json({
      ok: true,
      success: true,
      ...result,
      data: result.data || result.crews || [],
    });
  } catch (error) {
    console.error('[shared-crew] GET / error:', error);
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to load crew',
      message: error.message || 'Failed to load crew',
    });
  }
});

// ─── POST /api/crew ────────────────────────────────────────────
router.post('/', crewAuth, portalOrFallthrough, async (req, res) => {
  try {
    if (assertPortalCreate(req, res) !== true) return;

    const clientId = getClientId(req);
    const crew = await createSharedCrew(clientId, req.body || {}, req.user?.staffId);
    const duplicate = crew?.duplicate === true;
    if (crew && crew.duplicate) delete crew.duplicate;
    res.status(201).json({
      ok: true,
      success: true,
      duplicate: duplicate || undefined,
      message: duplicate ? 'Crew member already saved' : 'CrewMember created',
      data: crew,
      crew,
      sharedAcross: [
        'md_director',
        'fleet_director',
        'hr_director',
        'crewing_manager',
        'crewing_superintendent',
        'senior_crewing_officer',
        'crewing_officer',
        'crewing_coordinator',
      ],
    });
  } catch (error) {
    console.error('[shared-crew] POST / error:', error);
    if (error.code === 11000) {
      return res.status(400).json({
        ok: false,
        error: 'Crew with this email already exists',
        message: 'Crew with this email already exists',
      });
    }
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to create crew',
      message: error.message || 'Failed to create crew',
    });
  }
});

// ─── PUT /api/crew  (body.id / body.crewId + contact) ──────────
router.put('/', crewAuth, portalOrFallthrough, async (req, res) => {
  try {
    if (assertPortalContactEdit(req, res) !== true) return;

    const body = req.body || {};
    const crewId = body.id || body.crewId || body._id;
    if (!crewId) {
      return res.status(400).json({
        ok: false,
        error: 'Crew id is required (body.id)',
        message: 'Crew id is required (body.id)',
      });
    }

    const clientId = getClientId(req);
    const crew = await updateSharedCrewContact(clientId, crewId, body);
    res.json({
      ok: true,
      success: true,
      message: 'Crew profile updated',
      data: crew,
      crew,
    });
  } catch (error) {
    console.error('[shared-crew] PUT / error:', error);
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to update crew',
      message: error.message || 'Failed to update crew',
    });
  }
});

// ─── PUT /api/crew/:id  (Edit Crew Member) ─────────────────────
router.put('/:id', crewAuth, portalOrFallthrough, async (req, res, next) => {
  if (!isCrewIdParam(req.params.id)) {
    return next('router');
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    return next('router');
  }

  try {
    if (assertPortalContactEdit(req, res) !== true) return;

    const clientId = getClientId(req);
    const crew = await updateSharedCrewContact(clientId, req.params.id, req.body || {});
    res.json({
      ok: true,
      success: true,
      message: 'Crew profile updated',
      data: crew,
      crew,
    });
  } catch (error) {
    console.error('[shared-crew] PUT /:id error:', error);
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to update crew',
      message: error.message || 'Failed to update crew',
    });
  }
});

// ─── GET /api/crew/:id  (Crew Profile) ─────────────────────────
router.get('/:id', crewAuth, portalOrFallthrough, async (req, res, next) => {
  if (!isCrewIdParam(req.params.id)) {
    return next('router');
  }

  try {
    const role = getRole(req);
    const canView =
      roleAllowed(role, SHARED_CREW_VIEW_ROLES) || designationAllows(req, 'view');

    if (!canView) {
      if (req.user?.isStaff || req.userType === 'vessel') {
        return forbidden(res, 'Not authorized to view shared Crew Database');
      }
      return next('router');
    }

    const clientId = getClientId(req);
    const crew = await getSharedCrewProfile(clientId, req.params.id);

    if (req.userType === 'vessel') {
      const ownVessel = String(req.user.vessel?._id || req.user.vessel || '');
      const crewVessel = String(crew.vesselId || crew.currentVessel?._id || crew.currentVessel || '');
      if (ownVessel && crewVessel && crewVessel !== ownVessel) {
        return forbidden(res, 'Access denied');
      }
    }

    res.json({
      ok: true,
      success: true,
      data: crew,
      crew,
    });
  } catch (error) {
    console.error('[shared-crew] GET /:id error:', error);
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to load crew profile',
      message: error.message || 'Failed to load crew profile',
    });
  }
});

module.exports = router;
