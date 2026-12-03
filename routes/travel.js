/**
 * STEP 20 — Travel, Visa & Logistics (Phase 1)
 * Mounted at /api/travel
 *
 *   GET  /api/travel                      Overview / Visa & Documents /
 *                                        OTB Letters / Transit Visas /
 *                                        Ticket Approvals / Hotel Approvals /
 *                                        Crew Itinerary Builder
 *   GET  /api/travel?status=active        Active Travel
 *   GET  /api/travel?status=pending       Pending Approvals
 *   GET  /api/travel?page=&limit=         Budget Allocation
 *   GET  /api/travel?includeHistory=true  History
 *   POST /api/travel                      New Booking / Entry Permits /
 *                                        New Application / SkyNav /
 *                                        Issued Itineraries
 *
 * Write: Officer, Coordinator
 * Read:  Crew Superintendent, Crew Manager, Master, Senior Officer,
 *        Officer, Coordinator
 *
 * Same Travel collection for every portal. Response: { ok: true, data }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  TRAVEL_READ_ROLES,
  TRAVEL_WRITE_ROLES,
  canAccessTravel,
  canWriteTravel,
  canUpdateVisa,
  listTravel,
  upsertTravel,
  submitTravel,
  bookTravel,
} = require('../services/travelService');

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId: req.user?.vesselId || req.user?.vessel?._id || (typeof req.user?.vessel === 'string' ? req.user.vessel : null),
    crewId: req.user?.crewId || null,
  };
}

function designationAllows(req, mode = 'read') {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  if (mode === 'write') {
    if (/senior\s*crewing|sr\.?\s*crewing/.test(d)) return false;
    return /crewing\s*officer/.test(d)
      || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d);
  }
  return (
    /crewing\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /\bmaster\b/.test(d)
  );
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
  });
}

function assertPortalUser(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'client' || req.userType === 'operation' || req.userType === 'vessel') {
    return true;
  }
  res.status(403).json({ ok: false, error: 'Access denied' });
  return null;
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (canAccessTravel(role) || designationAllows(req, 'read')) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Travel, Visa & Logistics',
    requiredRoles: TRAVEL_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertWrite(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  const body = req.body || {};
  const updating = Boolean(body.id || body._id || body.travelId || req.params.id);
  if (canWriteTravel(role) || designationAllows(req, 'write')) return true;
  if (updating && canUpdateVisa(role)) return true;
  res.status(403).json({
    ok: false,
    error: 'Not authorized to write Travel, Visa & Logistics',
    requiredRoles: TRAVEL_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/travel
 * Overview, Visa & Documents, OTB Letters, Transit Visas,
 * Ticket Approvals, Hotel Approvals, Crew Itinerary Builder.
 * Active Travel: ?status=active
 * Pending Approvals: ?status=pending
 * Budget Allocation: ?page=&limit=
 * History: ?includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await listTravel(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /travel]', error);
    return sendError(res, error, 'Failed to load Travel, Visa & Logistics');
  }
});

/**
 * POST /api/travel
 * New Booking, Entry Permits, New Application Form,
 * SkyNav Book Flight, Issued Itineraries.
 */
router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await upsertTravel(clientId, req.body || {}, getActor(req), req.params || {});
    return res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    console.error('[POST /travel]', error);
    return sendError(res, error, 'Failed to save travel record');
  }
});

router.post('/:id/submit', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await submitTravel(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /travel/:id/submit]', error);
    return sendError(res, error, 'Failed to submit travel booking');
  }
});

router.post('/:id/book', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await bookTravel(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /travel/:id/book]', error);
    return sendError(res, error, 'Failed to book travel');
  }
});

module.exports = router;
