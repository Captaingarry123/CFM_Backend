const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const { createNotification } = require('../services/notificationService');
const { createPortalNotification } = require('../services/portalNotificationService');
const { staffDesignationFilter } = require('../utils/crewChangeRoles');
const { ROLES } = require('../config/roles');

async function findStaffByRole(clientId, roleKey) {
  const filter = staffDesignationFilter(roleKey);
  if (!filter) return [];
  return Staff.find({
    client: clientId,
    isActive: true,
    ...filter,
  }).select('_id fullName email designation');
}

async function findVesselMasters(vesselId) {
  return VesselUser.find({
    vessel: vesselId,
    isActive: true,
    role: 'Vessel Master',
  }).select('_id fullName email vessel role');
}

async function notifyStaff(staffList, payload) {
  const results = [];
  for (const staff of staffList) {
    try {
      const n = await createNotification({
        recipientType: 'staff',
        recipientId: staff._id,
        recipientModel: 'Staff',
        type: payload.type || 'system_alert',
        title: payload.title,
        message: payload.message,
        relatedId: payload.relatedId,
        relatedType: payload.relatedType || 'crew_change',
        priority: payload.priority || 'high',
        actionUrl: payload.actionUrl,
        metadata: payload.metadata || {},
        client: payload.clientId || payload.client,
        channel: payload.channel || 'inbox',
        targetKind: 'user',
        targetRole: payload.targetRole,
        targetUserId: staff._id,
        vessel: payload.vesselId,
        sourcePortal: payload.sourcePortal,
        sourceAction: payload.sourceAction,
        sourceRole: payload.sourceRole,
      });
      results.push(n);
    } catch (err) {
      console.error('[CREW CHANGE NOTIFY] staff failed:', staff._id, err.message);
    }
  }
  return results;
}

async function notifyVesselUsers(users, payload) {
  const results = [];
  for (const user of users) {
    try {
      const n = await createNotification({
        recipientType: 'vessel',
        recipientId: user._id,
        recipientModel: 'VesselUser',
        type: payload.type || 'system_alert',
        title: payload.title,
        message: payload.message,
        relatedId: payload.relatedId,
        relatedType: payload.relatedType || 'crew_change',
        priority: payload.priority || 'high',
        actionUrl: payload.actionUrl,
        metadata: payload.metadata || {},
        client: payload.clientId || payload.client,
        channel: payload.channel || 'inbox',
        targetKind: 'user',
        targetRole: payload.targetRole || ROLES.MASTER,
        targetUserId: user._id,
        vessel: payload.vesselId || user.vessel,
        sourcePortal: payload.sourcePortal,
        sourceAction: payload.sourceAction,
        sourceRole: payload.sourceRole,
      });
      results.push(n);
    } catch (err) {
      console.error('[CREW CHANGE NOTIFY] vessel failed:', user._id, err.message);
    }
  }
  return results;
}

/**
 * On submit: Master of vessel (official STEP 13 interconnection) + Crewing Superintendent
 */
async function notifyCrewChangeSubmitted(crewChange, clientId) {
  const ref = crewChange.referenceCode || String(crewChange._id);
  const payload = {
    type: 'crew_change_submitted',
    title: 'Crew change submitted',
    message: `Crew change ${ref} has been submitted for approval.`,
    relatedId: crewChange._id,
    relatedType: 'crew_change',
    priority: 'high',
    actionUrl: `/crew-changes/${crewChange._id}`,
    clientId,
    channel: 'inbox',
    sourcePortal: 'crewing_officer',
    sourceAction: 'crew_change_submit',
    sourceRole: ROLES.CREWING_OFFICER,
    vesselId: crewChange.vessel,
    metadata: {
      crewChangeId: String(crewChange._id),
      referenceCode: ref,
      status: crewChange.status,
      vesselId: String(crewChange.vessel),
    },
  };

  const masterResult = await createPortalNotification({
    ...payload,
    targetKind: 'vessel',
    targetRole: ROLES.MASTER,
  });

  const suptResult = await createPortalNotification({
    ...payload,
    targetKind: 'role',
    targetRole: ROLES.CREWING_SUPERINTENDENT,
  });

  return {
    notifiedStaff: suptResult.count || 0,
    notifiedMasters: masterResult.count || 0,
    master: masterResult,
    superintendent: suptResult,
  };
}

/**
 * After current step is approved: notify the next role in APPROVAL_CHAIN.
 * Receiver is the role key (e.g. crewing_manager), not a hardcoded user.
 */
async function notifyNextApprover(crewChange, clientId, roleKey) {
  const ref = crewChange.referenceCode || String(crewChange._id);
  return createPortalNotification({
    clientId,
    channel: 'inbox',
    type: 'crew_change_approval',
    title: 'Crew change approval required',
    message: `Crew change ${ref} is waiting for your approval.`,
    relatedId: crewChange._id,
    relatedType: 'crew_change',
    priority: 'high',
    actionUrl: `/approvals`,
    targetKind: 'role',
    targetRole: roleKey,
    vesselId: crewChange.vessel,
    sourcePortal: 'crew_change',
    sourceAction: 'approval_required',
    sourceRole: roleKey,
    metadata: {
      crewChangeId: String(crewChange._id),
      referenceCode: ref,
      roleKey,
    },
  });
}

/**
 * After full approval: notify requester + Master
 */
async function notifyCrewChangeApproved(crewChange, clientId) {
  const ref = crewChange.referenceCode || String(crewChange._id);
  const payload = {
    type: 'crew_change_approved',
    title: 'Crew change approved',
    message: `Crew change ${ref} has been fully approved and is ready for Master completion.`,
    relatedId: crewChange._id,
    relatedType: 'crew_change',
    priority: 'high',
    actionUrl: `/crew-changes/${crewChange._id}`,
    metadata: {
      crewChangeId: String(crewChange._id),
      referenceCode: ref,
      status: 'approved',
    },
  };

  if (crewChange.createdBy) {
    await notifyStaff([{ _id: crewChange.createdBy }], payload);
  }

  const masters = await findVesselMasters(crewChange.vessel);
  await notifyVesselUsers(masters, {
    ...payload,
    title: 'Approved crew change ready',
    message: `Approved crew change ${ref} is ready to complete onboard.`,
  });

  return { notifiedMasters: masters.length };
}

/**
 * After Master completes: notify crewing office (officer, manager, superintendent)
 */
async function notifyCrewChangeCompleted(crewChange, clientId) {
  const ref = crewChange.referenceCode || String(crewChange._id);
  const payload = {
    type: 'crew_change_completed',
    title: 'Crew change completed',
    message: `Crew change ${ref} has been completed by Master. Crew and assignments were updated.`,
    relatedId: crewChange._id,
    relatedType: 'crew_change',
    priority: 'medium',
    actionUrl: `/crew-changes/${crewChange._id}`,
    metadata: {
      crewChangeId: String(crewChange._id),
      referenceCode: ref,
      status: 'completed',
    },
  };

  const [officers, managers, supts] = await Promise.all([
    findStaffByRole(clientId, 'crewing_officer'),
    findStaffByRole(clientId, 'crewing_manager'),
    findStaffByRole(clientId, 'crewing_superintendent'),
  ]);

  const unique = new Map();
  [...officers, ...managers, ...supts].forEach((s) => unique.set(String(s._id), s));

  if (crewChange.createdBy && !unique.has(String(crewChange.createdBy))) {
    unique.set(String(crewChange.createdBy), { _id: crewChange.createdBy });
  }

  await notifyStaff([...unique.values()], payload);
  return { notifiedStaff: unique.size };
}

async function notifyCrewChangeRejected(crewChange, clientId, reason) {
  const ref = crewChange.referenceCode || String(crewChange._id);
  if (!crewChange.createdBy) return;
  await notifyStaff([{ _id: crewChange.createdBy }], {
    type: 'crew_change_rejected',
    title: 'Crew change rejected',
    message: `Crew change ${ref} was rejected.${reason ? ` Reason: ${reason}` : ''}`,
    relatedId: crewChange._id,
    relatedType: 'crew_change',
    priority: 'high',
    actionUrl: `/crew-changes/${crewChange._id}`,
    metadata: {
      crewChangeId: String(crewChange._id),
      referenceCode: ref,
      status: 'rejected',
    },
  });
}

/**
 * Standalone approval submitted (F02) — notify first approver in chain.
 */
async function notifyApprovalSubmitted(approval, clientId, roleKey) {
  const ref = approval.referenceCode || String(approval._id);
  return createPortalNotification({
    clientId,
    channel: 'inbox',
    type: 'approval_submitted',
    title: 'Approval request submitted',
    message: `${approval.title || ref} is waiting for your approval.`,
    relatedId: approval._id,
    relatedType: 'approval',
    priority: approval.priority === 'urgent' ? 'urgent' : 'high',
    actionUrl: '/approvals',
    targetKind: 'role',
    targetRole: roleKey,
    vesselId: approval.vessel,
    sourcePortal: 'approvals',
    sourceAction: 'approval_submit',
    metadata: {
      approvalId: String(approval._id),
      referenceCode: ref,
      roleKey,
    },
  });
}

/**
 * Standalone approval — notify next step holder (no linked crew change).
 */
async function notifyStandaloneNextApprover(approval, clientId, roleKey) {
  const ref = approval.referenceCode || String(approval._id);
  return createPortalNotification({
    clientId,
    channel: 'inbox',
    type: 'approval_required',
    title: 'Approval required',
    message: `${approval.title || ref} is waiting for your approval.`,
    relatedId: approval._id,
    relatedType: 'approval',
    priority: 'high',
    actionUrl: '/approvals',
    targetKind: 'role',
    targetRole: roleKey,
    vesselId: approval.vessel,
    sourcePortal: 'approvals',
    sourceAction: 'approval_required',
    metadata: {
      approvalId: String(approval._id),
      referenceCode: ref,
      roleKey,
    },
  });
}

module.exports = {
  findStaffByRole,
  findVesselMasters,
  notifyCrewChangeSubmitted,
  notifyNextApprover,
  notifyCrewChangeApproved,
  notifyCrewChangeCompleted,
  notifyCrewChangeRejected,
  notifyApprovalSubmitted,
  notifyStandaloneNextApprover,
};
