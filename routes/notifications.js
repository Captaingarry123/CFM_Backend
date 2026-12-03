/**
 * STEP 13 — Notifications & Escalation + legacy inbox.
 * Mounted at /api/notifications
 *
 *   GET  /api/notifications?page=&limit=   All Notifications / Escalation Hub
 *   POST /api/notifications                Tasks & Assignments (or legacy message)
 *   PUT  /api/notifications                Tasks & Assignments
 *   POST /api/notifications/escalate       Escalate via ESCALATES_TO (not hardcoded)
 *
 * F11 — Emergency Response (phase 1), same collection, one shared row:
 *   GET  /api/notifications?severity=critical
 *   GET  /api/notifications?severity=critical&status=pending
 *   GET  /api/notifications?severity=critical&status=completed&includeHistory=true
 *   POST /api/notifications?severity=critical
 *   POST /api/notifications/:id/complete?severity=critical
 *
 * Response (portal): { ok: true, data, pagination, unreadCount }
 * Legacy inbox fields (notifications, total, ...) are also returned for the bell.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const router = express.Router();
const Notification = require('../models/Notification');
const { auth, adminAuth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const { isVesselMaster, isHod } = require('../utils/crewChangeRoles');
const {
  NOTIFICATION_ACCESS_ROLES,
  canAccessNotifications,
  listNotifications,
  countUnread,
  assignTask,
  escalateNotification,
} = require('../services/portalNotificationService');
const {
  listEmergencies,
  createEmergency,
  completeEmergency,
} = require('../services/emergencyNotificationService');
const {
  createEscalation,
  markEscalationRead,
  acknowledgeEscalation,
} = require('../services/escalationFlowService');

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

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId: req.user?.activeStaffVesselId || vesselId || null,
    isVesselBound: req.userType === 'vessel',
    boundVesselIds: req.userType === 'vessel' && vesselId ? [String(vesselId)] : [],
  };
}

function portalAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return notAuthenticated(res);
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return notAuthenticated(res);
  }
  return auth(req, res, () => attachPortalRole(req, res, next));
}

function isF15EscalationBody(body = {}) {
  if (body.recipient_id || body.recipientId) return false;
  const channel = String(body.channel || body.section || body.kind || '').toLowerCase();
  if (/escalat/.test(channel)) return true;
  if (body.entityType || body.entityId) return true;
  if (body.type === 'issue_escalated' || body.type === 'escalation') return true;
  if (body.severity && !body.task && !body.assignTask && !body.taskTitle) return true;
  return false;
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

function isPortalNotificationUser(req) {
  return (
    req.userType === 'client'
    || req.userType === 'operation'
    || req.userType === 'vessel'
  );
}

function assertPortalAccess(req, res) {
  if (req.userType === 'admin') return true;
  if (!isPortalNotificationUser(req)) {
    res.status(403).json({ message: 'Access denied' });
    return null;
  }
  const role = getRole(req);
  if (canAccessNotifications(role) || designationAllows(req) || req.user?.isStaff) {
    return true;
  }
  res.status(403).json({
    message: 'Not authorized to access Notifications',
    requiredRoles: NOTIFICATION_ACCESS_ROLES,
    yourRole: role || null,
  });
  return null;
}

function isTaskAssignmentBody(body = {}) {
  if (body.recipient_id || body.recipientId) return false;
  const channel = String(body.channel || body.section || body.kind || '').toLowerCase();
  if (/task|assign/.test(channel)) return true;
  if (body.assignTask || body.task || body.taskTitle) return true;
  if (body.title && body.message) return true;
  if (body.title) return true;
  return false;
}

function sendServiceError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    ok: false,
    error: error.message || fallback,
    message: error.message || fallback,
  });
}

function isCriticalSeverity(req) {
  return String(req.query.severity || '').trim().toLowerCase() === 'critical';
}

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function emergencyAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return notAuthenticated(res);
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return notAuthenticated(res);
  }
  return auth(req, res, () => attachPortalRole(req, res, next));
}

function emergencyActor(req) {
  const role = getRole(req);
  const master = req.userType === 'vessel' && (
    isVesselMaster(req.user, req.userType) || role === ROLES.MASTER
  );
  const hod = isHod(req.user, req.userType) || role === ROLES.HOD;
  const ownVesselId = req.userType === 'vessel'
    ? (req.user?.vessel?._id || req.user?.vessel || null)
    : null;
  const assigned = Array.isArray(req.user?.assignedVesselIds)
    ? req.user.assignedVesselIds
    : [];

  let boundVesselIds = [];
  if (master) boundVesselIds = ownVesselId ? [String(ownVesselId)] : [];
  else if (hod) boundVesselIds = assigned.map((id) => String(id));

  const designation = String(
    req.user?.staffDesignation || req.user?.designation || ''
  ).toLowerCase();

  return {
    role,
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    ownVesselId: ownVesselId ? String(ownVesselId) : null,
    isDpa: role === ROLES.DPA || /\bdpa\b|designated\s*person/.test(designation),
    isMaster: Boolean(master),
    isVesselBound: Boolean(master || hod),
    boundVesselIds,
    designationAllowsRead: (
      /\bdpa\b|designated\s*person/.test(designation)
      || /senior\s*crewing|crewing\s*officer|crewing\s*manager|fleet\s*director|\bmd\b/.test(designation)
      || Boolean(master || hod)
    ),
  };
}

function sendEmergencyError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  if (!error.status || error.status >= 500) {
    console.error('[EMERGENCY]', error);
  }
  return res.status(status).json({ ok: false, error: message, message });
}

/**
 * F11 — GET/POST /api/notifications?severity=critical
 * Registered ahead of the inbox handlers so a critical query never falls through.
 */
router.get('/', (req, res, next) => {
  if (!isCriticalSeverity(req)) return next();
  return emergencyAuth(req, res, async () => {
    try {
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({
          ok: false,
          error: 'Client context required',
          message: 'Client context required',
        });
      }
      const result = await listEmergencies(clientId, req.query || {}, emergencyActor(req));
      return res.json(result);
    } catch (error) {
      return sendEmergencyError(res, error, 'Failed to load emergency notifications');
    }
  });
});

router.post('/:id/complete', (req, res, next) => {
  if (!isCriticalSeverity(req)) return next();
  return emergencyAuth(req, res, async () => {
    try {
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({
          ok: false,
          error: 'Client context required',
          message: 'Client context required',
        });
      }
      const result = await completeEmergency(clientId, req.params.id, emergencyActor(req));
      return res.json(result);
    } catch (error) {
      return sendEmergencyError(res, error, 'Failed to complete emergency');
    }
  });
});

router.post('/', (req, res, next) => {
  if (!isCriticalSeverity(req)) return next();
  return emergencyAuth(req, res, async () => {
    try {
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({
          ok: false,
          error: 'Client context required',
          message: 'Client context required',
        });
      }
      const result = await createEmergency(clientId, req.body || {}, emergencyActor(req));
      return res.status(result.duplicate ? 200 : 201).json({
        ...result,
        message: result.duplicate ? 'Existing emergency returned' : 'Emergency broadcast',
      });
    } catch (error) {
      return sendEmergencyError(res, error, 'Failed to save emergency');
    }
  });
});

// Get notifications for current user (Admin, Client, Staff, or Vessel)
// STEP 13: { ok: true, data } + legacy { notifications, total, unreadCount }
router.get('/', portalAuth, async (req, res) => {
  try {
    const clientId = getClientId(req);
    const portalRole = getRole(req);
    if (
      isPortalNotificationUser(req)
      && clientId
      && (canAccessNotifications(portalRole) || designationAllows(req) || req.user?.isStaff || req.userType === 'vessel')
    ) {
      if (assertPortalAccess(req, res) !== true) return;
      const result = await listNotifications(clientId, req.query || {}, getActor(req));
      return res.json({
        ok: true,
        data: result.data,
        pagination: result.pagination,
        unreadCount: result.unreadCount,
        notifications: result.data,
        total: result.pagination.total,
        totalPages: result.pagination.pages,
        currentPage: result.pagination.page,
      });
    }

    const userType = req.userType; // 'admin' | 'client' | 'operation' | 'vessel'
    const userId = req.user._id;
    const isStaff = req.user.isStaff; // Check if user is staff
    const staffId = req.user.staffId; // Staff ID if user is staff

    console.log('[GET NOTIFICATIONS] Request from:', { 
      userType, 
      userId: userId.toString(), 
      isStaff, 
      staffId: staffId?.toString() 
    });

    const { 
      page = 1, 
      limit = 20, 
      unreadOnly = false,
      type = null 
    } = req.query;

    // Build query: vessel users, staff (client+staff), or plain client/admin
    let baseQuery;
    if (userType === 'vessel') {
      baseQuery = {
        recipientType: 'vessel',
        recipientId: userId
      };
    } else if (isStaff && staffId) {
      // Staff user: get notifications for both client AND staff
      baseQuery = {
        $or: [
          { recipientType: userType, recipientId: userId }, // Client notifications
          { recipientType: 'staff', recipientId: staffId } // Staff notifications
        ]
      };
    } else {
      // Regular client/admin: only get their notifications
      baseQuery = {
        recipientType: userType,
        recipientId: userId
      };
    }

    // Apply filters
    const query = { ...baseQuery };
    if (unreadOnly === 'true') {
      query.isRead = false;
    }

    if (type) {
      query.type = type;
    }

    console.log('[GET NOTIFICATIONS] Query:', JSON.stringify(query, null, 2));

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const notifications = await Notification.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    // Count total and unread with same query structure
    const countQuery = userType === 'vessel'
      ? { recipientType: 'vessel', recipientId: userId }
      : isStaff && staffId
        ? {
            $or: [
              { recipientType: userType, recipientId: userId },
              { recipientType: 'staff', recipientId: staffId }
            ]
          }
        : {
            recipientType: userType,
            recipientId: userId
          };

    const total = await Notification.countDocuments(countQuery);
    const unreadCountQuery = { ...countQuery, isRead: false };
    const unreadCount = await Notification.countDocuments(unreadCountQuery);

    console.log('[GET NOTIFICATIONS] Results:', {
      notificationsCount: notifications.length,
      total,
      unreadCount,
      notificationTypes: notifications.map(n => n.type),
      recipientTypes: notifications.map(n => n.recipientType)
    });

    res.json({
      notifications,
      total,
      unreadCount,
      totalPages: Math.ceil(total / parseInt(limit)),
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('[GET NOTIFICATIONS] Error:', error);
    if (error.status) {
      return sendServiceError(res, error, 'Failed to load notifications');
    }
    res.status(500).json({ message: 'Server error' });
  }
});

// Create notification — STEP 13 Tasks & Assignments (ESCALATES_TO) or legacy message send
router.post('/', portalAuth, async (req, res) => {
  try {
    if (isPortalNotificationUser(req) && isF15EscalationBody(req.body || {})) {
      if (assertPortalAccess(req, res) !== true) return;
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });
      }
      const result = await createEscalation(clientId, req.body || {}, getActor(req));
      return res.status(result.duplicate ? 200 : 201).json(result);
    }

    if (isPortalNotificationUser(req) && isTaskAssignmentBody(req.body || {})) {
      if (assertPortalAccess(req, res) !== true) return;
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({ ok: false, message: 'Client context required' });
      }
      const result = await assignTask(clientId, req.body || {}, getActor(req));
      return res.status(201).json(result);
    }

    const { type, title, message, recipient_id, recipient_type } = req.body;
    const senderId = req.user._id;
    const senderType = req.userType; // 'admin' or 'client'

    // Validate required fields
    if (!type || !title || !message || !recipient_id || !recipient_type) {
      return res.status(400).json({ 
        message: 'Missing required fields: type, title, message, recipient_id, recipient_type' 
      });
    }

    // Map recipient_type to recipientModel
    const recipientModelMap = {
      'staff': 'Staff',
      'crew': 'Crew',
      'client': 'Client',
      'admin': 'Admin'
    };

    const recipientModel = recipientModelMap[recipient_type];
    if (!recipientModel) {
      return res.status(400).json({ 
        message: 'Invalid recipient_type. Must be one of: staff, crew, client, admin' 
      });
    }

    // Validate recipient exists
    const mongoose = require('mongoose');
    if (!mongoose.Types.ObjectId.isValid(recipient_id)) {
      return res.status(400).json({ message: 'Invalid recipient_id format' });
    }

    // Check if recipient exists in database
    const Model = require(`../models/${recipientModel}`);
    const recipient = await Model.findById(recipient_id);
    if (!recipient) {
      return res.status(404).json({ message: `${recipientModel} not found` });
    }

    // Only clients and admins can send messages
    if (senderType !== 'client' && senderType !== 'admin') {
      return res.status(403).json({ 
        message: 'Only clients and admins can send messages' 
      });
    }

    // Create notification
    const notification = new Notification({
      recipientType: recipient_type,
      recipientId: recipient_id,
      recipientModel: recipientModel,
      type: type,
      title: title.trim(),
      message: message.trim(),
      priority: req.body.priority || 'medium',
      actionUrl: req.body.action_url || null,
      metadata: {
        senderId: senderId,
        senderType: senderType,
        senderName: req.user.companyName || req.user.fullName || req.user.email,
        ...(req.body.metadata || {})
      }
    });

    await notification.save();

    console.log('[CREATE NOTIFICATION] Notification created:', {
      id: notification._id,
      type: notification.type,
      recipientType: notification.recipientType,
      recipientId: notification.recipientId
    });

    res.status(201).json({
      message: 'Notification created successfully',
      notification
    });
  } catch (error) {
    if (!error.status || error.status >= 500) {
      console.error('[CREATE NOTIFICATION] Error:', error);
    }

    if (error.status) {
      const status = error.status;
      return res.status(status).json({
        ok: false,
        error: error.message || 'Failed to create notification',
        message: error.message || 'Failed to create notification',
      });
    }
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        message: 'Validation error', 
        errors: error.errors 
      });
    }
    
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// PUT /api/notifications — Tasks & Assignments (same contract as POST)
router.put('/', auth, attachPortalRole, async (req, res) => {
  try {
    if (assertPortalAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await assignTask(clientId, req.body || {}, getActor(req));
    return res.status(201).json(result);
  } catch (error) {
    console.error('[PUT NOTIFICATIONS] Error:', error);
    return sendServiceError(res, error, 'Failed to assign task');
  }
});

/**
 * POST /api/notifications/escalate
 * Receiver is resolved from ESCALATES_TO in config/roles.js — never hardcoded here.
 */
router.post('/escalate', auth, attachPortalRole, async (req, res) => {
  try {
    if (assertPortalAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ ok: false, message: 'Client context required' });
    }
    const result = await escalateNotification(clientId, req.body || {}, getActor(req));
    return res.status(201).json(result);
  } catch (error) {
    console.error('[POST NOTIFICATIONS/escalate] Error:', error);
    return sendServiceError(res, error, 'Failed to escalate');
  }
});

// Get unread count only
router.get('/unread-count', auth, attachPortalRole, async (req, res) => {
  try {
    const clientId = getClientId(req);
    const portalRole = getRole(req);
    if (
      isPortalNotificationUser(req)
      && clientId
      && (canAccessNotifications(portalRole) || designationAllows(req) || req.user?.isStaff || req.userType === 'vessel')
    ) {
      if (assertPortalAccess(req, res) !== true) return;
      const result = await countUnread(clientId, getActor(req));
      return res.json({
        ok: true,
        data: { unreadCount: result.unreadCount },
        unreadCount: result.unreadCount,
      });
    }

    const userType = req.userType;
    const userId = req.user._id;
    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;

    // Build query: vessel, staff (client+staff), or plain client/admin
    let query;
    if (userType === 'vessel') {
      query = {
        recipientType: 'vessel',
        recipientId: userId,
        isRead: false
      };
    } else if (isStaff && staffId) {
      query = {
        $or: [
          { recipientType: userType, recipientId: userId },
          { recipientType: 'staff', recipientId: staffId }
        ],
        isRead: false
      };
    } else {
      query = {
        recipientType: userType,
        recipientId: userId,
        isRead: false
      };
    }

    const unreadCount = await Notification.countDocuments(query);

    res.json({ unreadCount });
  } catch (error) {
    console.error('Get unread count error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/:id/acknowledge', portalAuth, async (req, res) => {
  try {
    if (assertPortalAccess(req, res) !== true) return;
    const clientId = getClientId(req);
    const result = await acknowledgeEscalation(clientId, req.params.id, getActor(req));
    return res.json(result);
  } catch (error) {
    return sendServiceError(res, error, 'Failed to acknowledge notification');
  }
});

// Mark notification as read
router.patch('/:id/read', portalAuth, async (req, res) => {
  try {
    const key = String(req.params.id || '');
    const existing = mongoose.Types.ObjectId.isValid(key) && String(new mongoose.Types.ObjectId(key)) === key
      ? await Notification.findById(key)
      : await Notification.findOne({ notificationCode: key });
    if (existing && existing.channel === 'escalation' && isPortalNotificationUser(req)) {
      const clientId = getClientId(req);
      const result = await markEscalationRead(clientId, req.params.id, getActor(req));
      return res.json(result);
    }

    const notification = existing || await Notification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({ message: 'Notification not found' });
    }

    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;
    const role = resolvePortalRole(req.user || {}, req.userType || '');
    const recId = notification.recipientId ? String(notification.recipientId) : '';
    const targetUser = notification.targetUserId ? String(notification.targetUserId) : '';
    const selfIds = [req.user._id, staffId].filter(Boolean).map(String);

    let hasAccess = false;

    if (req.userType === 'vessel') {
      hasAccess = (
        notification.recipientType === 'vessel' &&
        recId === req.user._id.toString()
      );
    } else if (isStaff && staffId) {
      hasAccess = (
        (notification.recipientType === req.userType && recId === req.user._id.toString()) ||
        (notification.recipientType === 'staff' && recId === staffId.toString())
      );
    } else if (recId) {
      hasAccess = (
        recId === req.user._id.toString() &&
        notification.recipientType === req.userType
      );
    }

    if (!hasAccess && selfIds.includes(recId)) hasAccess = true;
    if (!hasAccess && targetUser && selfIds.includes(targetUser)) hasAccess = true;
    if (!hasAccess && notification.targetKind === 'role' && notification.targetRole === role) {
      hasAccess = true;
    }
    if (!hasAccess && notification.targetKind === 'vessel') {
      const vessel = req.user?.vessel;
      const vesselId = vessel && typeof vessel === 'object' ? vessel._id : vessel;
      if (vesselId && notification.vessel && String(notification.vessel) === String(vesselId)) {
        if (!notification.targetRole || notification.targetRole === role) hasAccess = true;
      }
    }

    if (!hasAccess) {
      return res.status(403).json({ message: 'Unauthorized' });
    }

    notification.isRead = true;
    notification.readAt = new Date();
    await notification.save();

    res.json({ message: 'Notification marked as read', notification });
  } catch (error) {
    if (error.status) return sendServiceError(res, error, 'Failed to mark notification as read');
    console.error('Mark notification as read error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Mark all notifications as read
router.patch('/mark-all-read', auth, async (req, res) => {
  try {
    const userType = req.userType;
    const userId = req.user._id;
    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;

    // Build query: if user is staff, mark both client AND staff notifications as read
    let query;
    if (userType === 'vessel') {
      query = {
        recipientType: 'vessel',
        recipientId: userId,
        isRead: false
      };
    } else if (isStaff && staffId) {
      query = {
        $or: [
          { recipientType: userType, recipientId: userId },
          { recipientType: 'staff', recipientId: staffId }
        ],
        isRead: false
      };
    } else {
      query = {
        recipientType: userType,
        recipientId: userId,
        isRead: false
      };
    }

    const result = await Notification.updateMany(
      query,
      {
        $set: {
          isRead: true,
          readAt: new Date()
        }
      }
    );

    res.json({ 
      message: 'All notifications marked as read', 
      updatedCount: result.modifiedCount 
    });
  } catch (error) {
    console.error('Mark all notifications as read error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete notification
router.delete('/:id', auth, async (req, res) => {
  try {
    const notification = await Notification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({ message: 'Notification not found' });
    }

    // Verify ownership
    if (
      notification.recipientId.toString() !== req.user._id.toString() ||
      notification.recipientType !== req.userType
    ) {
      return res.status(403).json({ message: 'Unauthorized' });
    }

    await notification.deleteOne();

    res.json({ message: 'Notification deleted' });
  } catch (error) {
    console.error('Delete notification error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete all read notifications
router.delete('/read/all', auth, async (req, res) => {
  try {
    const userType = req.userType;
    const userId = req.user._id;
    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;

    const query = isStaff && staffId
      ? {
          $or: [
            { recipientType: userType, recipientId: userId },
            { recipientType: 'staff', recipientId: staffId }
          ],
          isRead: true
        }
      : { recipientType: userType, recipientId: userId, isRead: true };

    const result = await Notification.deleteMany(query);

    res.json({
      message: 'All read notifications deleted',
      deletedCount: result.deletedCount
    });
  } catch (error) {
    console.error('Delete all read notifications error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete all notifications (read + unread) for current user
router.delete('/all', auth, async (req, res) => {
  try {
    const userType = req.userType;
    const userId = req.user._id;
    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;

    const query = isStaff && staffId
      ? {
          $or: [
            { recipientType: userType, recipientId: userId },
            { recipientType: 'staff', recipientId: staffId }
          ]
        }
      : { recipientType: userType, recipientId: userId };

    const result = await Notification.deleteMany(query);

    res.json({
      message: 'All notifications deleted',
      deletedCount: result.deletedCount
    });
  } catch (error) {
    console.error('Delete all notifications error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Reply to a message (for staff to reply to client messages)
router.post('/:id/reply', auth, async (req, res) => {
  try {
    const { message } = req.body;
    const senderId = req.user._id;
    const senderType = req.userType; // Should be 'client' (staff logged in as client)

    if (!message || !message.trim()) {
      return res.status(400).json({ message: 'Message is required' });
    }

    // Find the original message
    const originalMessage = await Notification.findById(req.params.id);
    if (!originalMessage) {
      return res.status(404).json({ message: 'Original message not found' });
    }

    // Verify that the user is the recipient of the original message
    const isStaff = req.user.isStaff;
    const staffId = req.user.staffId;
    
    let hasAccess = false;
    
    if (isStaff && staffId) {
      // Staff user: check if message was sent to client OR staff
      hasAccess = (
        (originalMessage.recipientType === senderType && originalMessage.recipientId.toString() === senderId.toString()) ||
        (originalMessage.recipientType === 'staff' && originalMessage.recipientId.toString() === staffId.toString())
      );
    } else {
      // Regular client: check if message was sent to client
      hasAccess = (
        originalMessage.recipientId.toString() === senderId.toString() &&
        originalMessage.recipientType === senderType
      );
    }
    
    if (!hasAccess) {
      return res.status(403).json({ message: 'You can only reply to messages sent to you' });
    }

    // Verify it's a message type
    if (originalMessage.type !== 'message') {
      return res.status(400).json({ message: 'Can only reply to messages' });
    }

    // Get sender info from original message metadata
    const originalSenderId = originalMessage.metadata?.senderId;
    const originalSenderType = originalMessage.metadata?.senderType;
    const originalSenderName = originalMessage.metadata?.senderName;

    if (!originalSenderId || !originalSenderType) {
      return res.status(400).json({ message: 'Original message sender information not found' });
    }

    // Map sender type to recipient model
    const recipientModelMap = {
      'staff': 'Staff',
      'crew': 'Crew',
      'client': 'Client',
      'admin': 'Admin'
    };

    const recipientModel = recipientModelMap[originalSenderType];
    if (!recipientModel) {
      return res.status(400).json({ message: 'Invalid sender type' });
    }

    // Get sender name for reply metadata
    const Staff = require('../models/Staff');
    const Client = require('../models/Client');
    let senderName = '';
    
    if (senderType === 'client' && req.user.isStaff) {
      // Staff member replying
      const staff = await Staff.findById(req.user.staffId);
      senderName = staff?.fullName || req.user.email || 'Staff';
    } else {
      senderName = req.user.companyName || req.user.fullName || req.user.email;
    }

    // Create reply notification - send to original sender
    const replyNotification = new Notification({
      recipientType: originalSenderType,
      recipientId: originalSenderId,
      recipientModel: recipientModel,
      type: 'message',
      title: `Re: ${originalMessage.title}`,
      message: message.trim(),
      priority: originalMessage.priority || 'medium',
      parentMessageId: originalMessage._id, // Link to original message
      metadata: {
        senderId: senderId,
        senderType: senderType,
        senderName: senderName,
        isReply: true,
        originalMessageId: originalMessage._id,
        originalMessageTitle: originalMessage.title,
        // Store staffId if replying user is staff (for querying replies from specific staff)
        staffId: req.user.isStaff && req.user.staffId ? req.user.staffId : null
      }
    });

    await replyNotification.save();

    console.log('[REPLY MESSAGE] Reply created:', {
      replyId: replyNotification._id,
      originalMessageId: originalMessage._id,
      recipientType: originalSenderType,
      recipientId: originalSenderId
    });

    res.status(201).json({
      message: 'Reply sent successfully',
      notification: replyNotification
    });
  } catch (error) {
    console.error('[REPLY MESSAGE] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get message thread (original message + all replies)
router.get('/:id/thread', auth, async (req, res) => {
  try {
    const messageId = req.params.id;
    const userId = req.user._id;
    const userType = req.userType;

    // Find the root message (could be original or a reply)
    let rootMessage = await Notification.findById(messageId);
    if (!rootMessage) {
      return res.status(404).json({ message: 'Message not found' });
    }

    // If this is a reply, find the root message
    while (rootMessage.parentMessageId) {
      rootMessage = await Notification.findById(rootMessage.parentMessageId);
      if (!rootMessage) break;
    }

    // Verify user has access to this thread
    const isRecipient = rootMessage.recipientId.toString() === userId.toString() && 
                        rootMessage.recipientType === userType;
    const isSender = rootMessage.metadata?.senderId?.toString() === userId.toString() &&
                    rootMessage.metadata?.senderType === userType;

    if (!isRecipient && !isSender) {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Get all messages in thread (root + all replies)
    const threadMessages = await Notification.find({
      $or: [
        { _id: rootMessage._id },
        { parentMessageId: rootMessage._id }
      ]
    }).sort({ createdAt: 1 }); // Sort chronologically

    res.json({
      thread: threadMessages,
      rootMessageId: rootMessage._id
    });
  } catch (error) {
    console.error('[GET MESSAGE THREAD] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

module.exports = router;
