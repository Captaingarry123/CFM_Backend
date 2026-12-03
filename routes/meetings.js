const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  listMeetings,
  getMeeting,
  createMeeting,
  updateMeeting,
  publishMinutes,
  updateActionItem,
  completeMeeting,
  closeMeeting,
} = require('../services/meetingService');

function meetingAuth(req, res, next) {
  const token = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Not authenticated',
      message: 'Not authenticated',
    });
  }
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 401) {
      return origJson({
        ok: false,
        error: 'Not authenticated',
        message: 'Not authenticated',
      });
    }
    return origJson(body);
  };
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || req.user?.client || null;
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = req.user?.vesselId
    || (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel)
    || req.user?.activeStaffVesselId
    || null;
  return {
    role: req.portalRole || resolvePortalRole(req.user || {}, req.userType || ''),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId,
    activeStaffVesselId: req.user?.activeStaffVesselId || null,
    assignedVesselIds: req.user?.assignedVesselIds || [],
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = status >= 500 ? fallback : (error.message || fallback);
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

router.use(meetingAuth);
router.use(attachPortalRole);

router.get('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listMeetings(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /meetings]', error);
    return sendError(res, error, 'Failed to list meetings');
  }
});

router.post('/', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await createMeeting(
      clientId,
      req.body || {},
      getActor(req),
      { idempotencyKey: req.get('Idempotency-Key') || '' },
    );
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    console.error('[POST /meetings]', error);
    return sendError(res, error, 'Failed to create meeting');
  }
});

router.get('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await getMeeting(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /meetings/:id]', error);
    return sendError(res, error, 'Failed to load meeting');
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await updateMeeting(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /meetings/:id]', error);
    return sendError(res, error, 'Failed to update meeting');
  }
});

router.post('/:id/minutes/publish', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await publishMinutes(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /meetings/:id/minutes/publish]', error);
    return sendError(res, error, 'Failed to publish minutes');
  }
});

router.patch('/:id/action-items/:ref', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await updateActionItem(
      clientId,
      req.params.id,
      req.params.ref,
      req.body || {},
      getActor(req),
    );
    return res.json(result);
  } catch (error) {
    console.error('[PATCH /meetings/:id/action-items/:ref]', error);
    return sendError(res, error, 'Failed to update action item');
  }
});

router.post('/:id/complete', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await completeMeeting(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /meetings/:id/complete]', error);
    return sendError(res, error, 'Failed to complete meeting');
  }
});

router.post('/:id/close', async (req, res) => {
  try {
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await closeMeeting(clientId, req.params.id, req.body || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[POST /meetings/:id/close]', error);
    return sendError(res, error, 'Failed to close meeting');
  }
});

module.exports = router;
