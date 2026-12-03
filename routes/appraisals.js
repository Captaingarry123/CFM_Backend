/**
 * F35 — Appraisals & Performance Route
 * Mounted at /api/appraisals
 *
 *   GET  /api/appraisals                                      List all appraisals (shared across portals)
 *   GET  /api/appraisals?status=pending                       Pending evaluation / review pipeline
 *   GET  /api/appraisals?status=completed&includeHistory=true Completed & countersigned history
 *   GET  /api/appraisals/:id                                  Single appraisal details
 *   POST /api/appraisals                                      Create draft appraisal (idempotent duplicate prevention)
 *   POST /api/appraisals/:id/assign                           Assign to Vessel / Evaluator
 *   POST /api/appraisals/:id/submit                           Submit completed evaluation from vessel
 *   POST /api/appraisals/:id/request-revision                 Request evaluation revision with remarks
 *   POST /api/appraisals/:id/countersign                      Countersign, verify & lock appraisal
 *   PUT  /api/appraisals/:id                                  Update draft appraisal
 *   DELETE /api/appraisals/:id                                Delete draft appraisal
 *
 * Response format: { ok: true, data, message? } | { ok: false, error }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  APPRAISAL_READ_ROLES,
  canReadAppraisals,
  canShoreWriteAppraisals,
  canVesselWriteAppraisals,
  listAppraisals,
  getAppraisalById,
  createAppraisal,
  assignAppraisal,
  submitAppraisalEvaluation,
  requestAppraisalRevision,
  countersignAppraisal,
  updateAppraisal,
  deleteAppraisal,
} = require('../services/appraisalService');

async function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object' && vessel.client) return vessel.client;
    const vesselId = vessel && typeof vessel === 'object' ? (vessel._id || vessel) : vessel;
    if (!vesselId) return null;
    const Vessel = require('../models/Vessel');
    const doc = await Vessel.findById(vesselId).select('client').lean();
    return doc?.client || null;
  }
  if (req.user?.client) return req.user.client;
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = vessel && typeof vessel === 'object' ? vessel._id : (vessel || req.user?.vesselId || null);
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    name: req.user?.fullName || req.user?.name || req.user?.staffName || '',
    vesselId: vesselId || null,
  };
}

function sendError(res, error, fallback = 'Operation failed') {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
  });
}

// All endpoints require valid JWT authentication
router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/appraisals
 * Fetches appraisals with status filtering & vessel scoping
 */
router.get('/', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await listAppraisals(clientId, req.query || {}, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    console.error('[GET /api/appraisals]', error);
    return sendError(res, error, 'Failed to list appraisals');
  }
});

/**
 * GET /api/appraisals/:id
 * Fetches single appraisal details
 */
router.get('/:id', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await getAppraisalById(clientId, req.params.id, actor);
    return res.json({ ok: true, data });
  } catch (error) {
    console.error('[GET /api/appraisals/:id]', error);
    return sendError(res, error, 'Failed to get appraisal details');
  }
});

/**
 * POST /api/appraisals
 * Create Draft Appraisal (Idempotent: duplicate submissions return existing record)
 */
router.post('/', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const result = await createAppraisal(clientId, req.body || {}, actor);

    if (result.isDuplicate) {
      return res.status(200).json({
        ok: true,
        data: result.record,
        isDuplicate: true,
        message: 'Existing appraisal found for this seafarer and period',
      });
    }

    return res.status(201).json({
      ok: true,
      data: result.record,
      message: 'Appraisal draft created successfully',
    });
  } catch (error) {
    console.error('[POST /api/appraisals]', error);
    return sendError(res, error, 'Failed to create appraisal');
  }
});

/**
 * POST /api/appraisals/:id/assign
 * Assign appraisal to vessel Master / HOD for evaluation
 */
router.post('/:id/assign', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await assignAppraisal(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal assigned to vessel evaluator',
    });
  } catch (error) {
    console.error('[POST /api/appraisals/:id/assign]', error);
    return sendError(res, error, 'Failed to assign appraisal');
  }
});

/**
 * POST /api/appraisals/:id/submit
 * Master / HOD submits completed evaluation scores and signatures
 */
router.post('/:id/submit', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await submitAppraisalEvaluation(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal evaluation submitted to shore',
    });
  } catch (error) {
    console.error('[POST /api/appraisals/:id/submit]', error);
    return sendError(res, error, 'Failed to submit appraisal evaluation');
  }
});

/** Also support PUT /api/appraisals/:id/evaluate for compatibility */
router.put('/:id/evaluate', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await submitAppraisalEvaluation(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal evaluation submitted to shore',
    });
  } catch (error) {
    console.error('[PUT /api/appraisals/:id/evaluate]', error);
    return sendError(res, error, 'Failed to submit appraisal evaluation');
  }
});

/**
 * POST /api/appraisals/:id/request-revision
 * Superintendent requests revision from vessel with remarks
 */
router.post('/:id/request-revision', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await requestAppraisalRevision(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal revision requested from vessel',
    });
  } catch (error) {
    console.error('[POST /api/appraisals/:id/request-revision]', error);
    return sendError(res, error, 'Failed to request appraisal revision');
  }
});

/**
 * POST /api/appraisals/:id/countersign
 * Superintendent / Crewing Manager countersigns, verifies & locks the appraisal
 */
router.post('/:id/countersign', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await countersignAppraisal(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal countersigned, verified, and completed',
    });
  } catch (error) {
    console.error('[POST /api/appraisals/:id/countersign]', error);
    return sendError(res, error, 'Failed to countersign appraisal');
  }
});

/**
 * PUT /api/appraisals/:id
 * Update draft / unlocked appraisal
 */
router.put('/:id', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await updateAppraisal(clientId, req.params.id, req.body || {}, actor);
    return res.json({
      ok: true,
      data,
      message: 'Appraisal updated successfully',
    });
  } catch (error) {
    console.error('[PUT /api/appraisals/:id]', error);
    return sendError(res, error, 'Failed to update appraisal');
  }
});

/**
 * DELETE /api/appraisals/:id
 * Delete draft appraisal
 */
router.delete('/:id', async (req, res) => {
  try {
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const actor = getActor(req);
    const data = await deleteAppraisal(clientId, req.params.id, actor);
    return res.json({
      ok: true,
      data,
      message: 'Draft appraisal deleted successfully',
    });
  } catch (error) {
    console.error('[DELETE /api/appraisals/:id]', error);
    return sendError(res, error, 'Failed to delete appraisal');
  }
});

module.exports = router;
