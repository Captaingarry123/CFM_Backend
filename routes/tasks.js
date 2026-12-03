/**
 * STEP 33 — Tasks & Delegation
 * Mounted at /api/tasks
 *
 *   GET  /api/tasks                                      Task Board / My Delegated Tasks / Team Workload
 *   GET  /api/tasks?status=active                        My Tasks / Active Tasks
 *   GET  /api/tasks?status=completed&includeHistory=true Completed History
 *   GET  /api/tasks/:id
 *   POST /api/tasks                                      Create Task (or Update Progress if id present)
 *   PUT  /api/tasks                                      Update Progress / Complete
 *   PUT  /api/tasks/:id                                  Update Progress / Complete
 *
 * Same Task collection for MD, Fleet Director, Crew Manager, Crew Superintendent,
 * Senior Officer, Officer, Coordinator. Update Progress is assignee / creator /
 * oversight only — other users receive HTTP 403.
 * Response: { ok: true, data } | { ok: false, error }
 */

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  TASK_ACCESS_ROLES,
  canAccessTasks,
  listTasks,
  getTaskById,
  createTask,
  updateTask,
  upsertTask,
  listAssignableStaff,
} = require('../services/taskService');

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
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId: vesselId || null,
  };
}

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /crewing|crew\s*manager|crew\s*sup|coordinator|officer|director|manager|superintendent|hr|fleet|dpa|\bmd\b/.test(
      d
    )
  );
}

function assertAccess(req, res) {
  if (req.userType === 'admin') return true;
  if (req.userType !== 'client' && req.userType !== 'operation' && req.userType !== 'vessel') {
    res.status(403).json({ ok: false, error: 'Access denied' });
    return null;
  }
  const role = getRole(req);
  if (canAccessTasks(role) || designationAllows(req) || req.user?.isStaff) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to access Tasks & Delegation',
    requiredRoles: TASK_ACCESS_ROLES,
    yourRole: role || null,
  });
  return null;
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
  });
}

router.use(auth);
router.use(attachPortalRole);

/**
 * GET /api/tasks
 * Task Board, My Delegated Tasks, Team Workload: unfiltered / view=
 * Active Tasks: ?status=active
 * Completed History: ?status=completed&includeHistory=true
 */
router.get('/', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await listTasks(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /tasks]', error);
    return sendError(res, error, 'Failed to list tasks');
  }
});

/**
 * GET /api/tasks/assignees
 * People and roles the current user is allowed to delegate to.
 */
router.get('/assignees', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await listAssignableStaff(clientId, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /tasks/assignees]', error);
    return sendError(res, error, 'Failed to list assignees');
  }
});

/**
 * GET /api/tasks/:id
 */
router.get('/:id', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await getTaskById(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[GET /tasks/:id]', error);
    return sendError(res, error, 'Failed to get task');
  }
});

/**
 * POST /api/tasks
 * Create Task, or Update Progress when id is present (spec allows POST for progress).
 */
router.post('/', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const body = { ...(req.body || {}) };
    if (!body.idempotencyKey && req.get('Idempotency-Key')) {
      body.idempotencyKey = req.get('Idempotency-Key');
    }
    const result = await upsertTask(clientId, body, getActor(req), req.params || {});
    return res.status(result.created ? 201 : 200).json({ ok: true, data: result.data });
  } catch (error) {
    console.error('[POST /tasks]', error);
    return sendError(res, error, 'Failed to save task');
  }
});

/**
 * PUT /api/tasks
 * Update Progress / Complete — id in body.
 */
router.put('/', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateTask(clientId, req.body || {}, getActor(req), req.params || {});
    return res.json(result);
  } catch (error) {
    console.error('[PUT /tasks]', error);
    return sendError(res, error, 'Failed to update task');
  }
});

/**
 * PUT /api/tasks/:id
 */
router.put('/:id', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateTask(clientId, req.body || {}, getActor(req), req.params || {});
    return res.json(result);
  } catch (error) {
    console.error('[PUT /tasks/:id]', error);
    return sendError(res, error, 'Failed to update task');
  }
});

/**
 * POST /api/tasks/:id — same Update Progress contract.
 */
router.post('/:id', async (req, res) => {
  try {
    if (assertAccess(req, res) !== true) return;
    const clientId = await getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Client context required' });
    }
    const result = await updateTask(clientId, req.body || {}, getActor(req), req.params || {});
    return res.json(result);
  } catch (error) {
    console.error('[POST /tasks/:id]', error);
    return sendError(res, error, 'Failed to update task');
  }
});

module.exports = router;
