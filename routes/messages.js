/**
 * F05 — Communications & Inbox
 * Mounted at /api/messages
 *
 *   GET   /api/messages           Shared message list
 *   GET   /api/messages/:id       Single message
 *   POST  /api/messages           Create message
 *   PATCH /api/messages/:id/read  Mark read (recipient)
 *   DELETE /api/messages/:id      Delete message
 */

const express = require('express');
const multer = require('multer');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  MESSAGE_ACCESS_ROLES,
  MESSAGE_WRITE_ROLES,
  roleAllowed,
  canAccessMessages,
  canWriteMessages,
  listMessages,
  getMessageById,
  createMessage,
  uploadMessageAttachment,
  markMessageRead,
  deleteMessage,
} = require('../services/messageService');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') {
      return vessel.client || null;
    }
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function buildActor(req) {
  const vessel = req.user?.vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || req.user?._id || null,
    staffName: req.user?.staffName || req.user?.fullName || '',
    vesselId: vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel,
    vessel,
  };
}

function designationAllows(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /crewing|crew\s*manager|crew\s*sup|coordinator|officer|director|manager|superintendent|master|hr|fleet|dpa|ops|port\s*captain|tech/.test(
      d
    )
  );
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

function assertPortalUser(req, res) {
  if (
    req.userType === 'admin'
    || req.userType === 'client'
    || req.userType === 'operation'
    || req.userType === 'vessel'
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Access denied',
    message: 'Access denied',
  });
  return null;
}

function assertReadAccess(req, res) {
  if (req.userType === 'admin') return true;
  if (
    req.userType === 'client'
    || req.userType === 'operation'
    || req.userType === 'vessel'
  ) {
    const role = getRole(req);
    if (
      canAccessMessages(role)
      || roleAllowed(role, MESSAGE_ACCESS_ROLES)
      || designationAllows(req)
      || !role
    ) {
      return true;
    }
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Communication Hub',
    message: 'Not authorized to view Communication Hub',
    requiredRoles: MESSAGE_ACCESS_ROLES,
    yourRole: getRole(req) || null,
  });
  return null;
}

function assertWriteAccess(req, res) {
  if (req.userType === 'admin' || req.userType === 'client') return true;
  const role = getRole(req);
  if (canWriteMessages(role) || designationAllows(req)) return true;
  res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    message: 'Role not permitted for this action',
    requiredRoles: MESSAGE_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(auth);
router.use(attachPortalRole);

router.get('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertReadAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await listMessages(clientId, req.query || {}, buildActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[messages] GET / error:', error);
    return sendError(res, error, 'Failed to load messages');
  }
});

router.post('/', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWriteAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await createMessage(clientId, req.body || {}, buildActor(req));
    const status = result.statusCode || (result.duplicate ? 200 : 201);
    return res.status(status).json(result);
  } catch (error) {
    console.error('[messages] POST / error:', error);
    return sendError(res, error, 'Failed to create message');
  }
});

router.post('/attachments', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'File is too large. Maximum size is 10 MB.'
          : err.message || 'File upload failed';
      return res.status(400).json({ ok: false, error: message, message });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWriteAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await uploadMessageAttachment(clientId, req.file, buildActor(req));
    return res.status(201).json(result);
  } catch (error) {
    console.error('[messages] POST /attachments error:', error);
    return sendError(res, error, 'Failed to upload attachment');
  }
});

router.get('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertReadAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await getMessageById(clientId, req.params.id, buildActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[messages] GET /:id error:', error);
    return sendError(res, error, 'Failed to load message');
  }
});

router.delete('/:id', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertWriteAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await deleteMessage(clientId, req.params.id, buildActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[messages] DELETE /:id error:', error);
    return sendError(res, error, 'Failed to delete message');
  }
});

router.patch('/:id/read', async (req, res) => {
  try {
    if (assertPortalUser(req, res) !== true) return;
    if (assertReadAccess(req, res) !== true) return;

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const result = await markMessageRead(clientId, req.params.id, buildActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[messages] PATCH /:id/read error:', error);
    return sendError(res, error, 'Failed to mark message read');
  }
});

module.exports = router;
