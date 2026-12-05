const { Server } = require('socket.io');
const { POSITION_EVENT } = require('./vesselPositionService');
const { verifyActiveSessionToken } = require('./authSessionService');

let io = null;
const POSITIONS_NAMESPACE = '/positions';
const AGENTS_NAMESPACE = '/agents';
const MANNING_NAMESPACE = '/manning';
const NOTIFICATIONS_NAMESPACE = '/notifications';
const ONBOARDING_NAMESPACE = '/onboarding';
const REPORTS_NAMESPACE = '/reports';
const COMPLIANCE_NAMESPACE = '/compliance';
const TASKS_NAMESPACE = '/tasks';
const TRAVEL_NAMESPACE = '/travel';
const ACCOMMODATIONS_NAMESPACE = '/accommodations';

function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'https://crewdex.com.au',
        'https://dexcentral.net',
        'https://www.dexcentral.net',
      ],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
      credentials: true,
    },
  });

  /**
   * SECURITY (C5): the default namespace used to accept anyone, and every
   * emitSocketEvent() went to every connected socket, so other tenants' crew and
   * crew-change records were pushed to strangers in real time. Now:
   *   - a socket with a valid session token joins its tenant room
   *     (`tenant:<clientId>`) or, for platform admins, `platform:admin`;
   *   - a socket without a token may still connect (public pages listen for
   *     the demo-login status) but joins no room and receives no tenant data;
   *   - client-sent relay events go only to the sender's own tenant room.
   */
  io.use(async (socket, next) => {
    socket.data.rooms = [];
    const token = socket.handshake.auth?.token || '';
    if (!token) return next();
    try {
      const decoded = await verifyActiveSessionToken(String(token));
      socket.data.rooms = await resolveDefaultNamespaceRooms(decoded);
    } catch (error) {
      socket.data.rooms = [];
    }
    return next();
  });

  io.on('connection', (socket) => {
    console.log('⚡ [Socket.IO] Client connected:', socket.id);
    (socket.data.rooms || []).forEach((room) => socket.join(room));
    const tenantRoom = (socket.data.rooms || []).find((r) => r.startsWith('tenant:'));
    const relay = (event, data) => {
      if (!tenantRoom) return; // unauthenticated or admin-only sockets cannot relay
      socket.to(tenantRoom).emit(event, data);
    };
    try {
      const { getCachedDemoLoginStatus, EVENT } = require('./demoLoginService');
      socket.emit(EVENT, getCachedDemoLoginStatus());
    } catch (err) {
      console.warn('Demo login socket handshake skipped:', err.message);
    }

    // Relay Gantt schedule changes (drag & drop / edit) to other users
    socket.on('gantt:update', (data) => {
      relay('gantt:schedule_updated', data);
    });

    // Relay Sign-On / Sign-Off changes
    socket.on('signonoff:change', (data) => {
      relay('crew_change:created', data);
    });

    // Relay record deletion
    socket.on('crew_change:delete', (data) => {
      relay('crew_change:deleted', data);
    });

    socket.on('demo_login:get', () => {
      try {
        const { getCachedDemoLoginStatus, EVENT } = require('./demoLoginService');
        socket.emit(EVENT, getCachedDemoLoginStatus());
      } catch (err) {
        console.warn('Demo login socket get skipped:', err.message);
      }
    });

    socket.on('disconnect', () => {
      console.log('⚡ [Socket.IO] Client disconnected:', socket.id);
    });
  });

  const positions = io.of(POSITIONS_NAMESPACE);
  positions.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveSocketScope } = require('./vesselPositionService');
      socket.positionScope = await resolveSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  positions.on('connection', (socket) => {
    const rooms = socket.positionScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const agents = io.of(AGENTS_NAMESPACE);
  agents.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveAgentSocketScope } = require('./agentSocketScope');
      socket.agentScope = await resolveAgentSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  agents.on('connection', (socket) => {
    const rooms = socket.agentScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const manning = io.of(MANNING_NAMESPACE);
  manning.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveManningSocketScope } = require('./manningSocketScope');
      socket.manningScope = await resolveManningSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  manning.on('connection', (socket) => {
    const rooms = socket.manningScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const notifications = io.of(NOTIFICATIONS_NAMESPACE);
  notifications.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveNotificationSocketScope } = require('./notificationSocketScope');
      socket.notificationScope = await resolveNotificationSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  notifications.on('connection', (socket) => {
    const rooms = socket.notificationScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const onboarding = io.of(ONBOARDING_NAMESPACE);
  onboarding.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveOnboardingSocketScope } = require('./onboardingSocketScope');
      socket.onboardingScope = await resolveOnboardingSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  onboarding.on('connection', (socket) => {
    const rooms = socket.onboardingScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const reports = io.of(REPORTS_NAMESPACE);
  reports.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveReportSocketScope } = require('./reportSocketScope');
      socket.reportScope = await resolveReportSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  reports.on('connection', (socket) => {
    const rooms = socket.reportScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const compliance = io.of(COMPLIANCE_NAMESPACE);
  compliance.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveComplianceSocketScope } = require('./complianceSocketScope');
      socket.complianceScope = await resolveComplianceSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  compliance.on('connection', (socket) => {
    const rooms = socket.complianceScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const tasks = io.of(TASKS_NAMESPACE);
  tasks.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveTaskSocketScope } = require('./taskSocketScope');
      socket.taskScope = await resolveTaskSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  tasks.on('connection', (socket) => {
    const rooms = socket.taskScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const travel = io.of(TRAVEL_NAMESPACE);
  travel.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveTravelSocketScope } = require('./travelSocketScope');
      socket.travelScope = await resolveTravelSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  travel.on('connection', (socket) => {
    const rooms = socket.travelScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  const accommodations = io.of(ACCOMMODATIONS_NAMESPACE);
  accommodations.use(async (socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.query?.token
      || '';
    if (!token) return next(new Error('Not authenticated'));
    let decoded;
    try {
      decoded = await verifyActiveSessionToken(String(token));
    } catch (error) {
      return next(new Error('Not authenticated'));
    }
    try {
      const { resolveAccommodationSocketScope } = require('./accommodationSocketScope');
      socket.accommodationScope = await resolveAccommodationSocketScope(decoded);
      return next();
    } catch (error) {
      return next(new Error(error.status === 403 ? 'Not authorized' : 'Not authenticated'));
    }
  });

  accommodations.on('connection', (socket) => {
    const rooms = socket.accommodationScope?.rooms || [];
    rooms.forEach((room) => socket.join(room));
    socket.on('disconnect', () => {});
  });

  return io;
}

function getIO() {
  return io;
}

async function resolveDefaultNamespaceRooms(decoded) {
  if (!decoded?.type || !decoded?.id) return [];
  if (decoded.type === 'admin') return [PLATFORM_ADMIN_ROOM];
  if (decoded.type === 'client' || decoded.type === 'operation') {
    return [`tenant:${String(decoded.id)}`];
  }
  if (decoded.type === 'vessel') {
    const VesselUser = require('../models/VesselUser');
    const vesselUser = await VesselUser.findById(decoded.id).select('vessel isActive').populate('vessel', 'client').lean();
    const clientId = vesselUser?.isActive !== false ? vesselUser?.vessel?.client : null;
    return clientId ? [`tenant:${String(clientId)}`] : [];
  }
  return [];
}

const PLATFORM_ADMIN_ROOM = 'platform:admin';

function idString(value) {
  if (!value) return '';
  if (typeof value === 'object') return String(value._id || value.id || '');
  return String(value);
}

/** Find which tenant an event belongs to from its payload. */
function tenantIdFromPayload(data) {
  if (!data || typeof data !== 'object') return '';
  const candidates = [
    data.clientId, data.client, data.tenantId,
    data.crewChange?.client, data.crew_change?.client, data.record?.client, data.data?.client,
  ];
  for (const c of candidates) {
    const id = idString(c);
    if (id && /^[a-f0-9]{24}$/i.test(id)) return id;
  }
  return '';
}

/**
 * Emit on the default namespace, scoped (C5). Events go to the owning tenant's
 * room and to platform admins. If the tenant cannot be determined from the
 * payload the event goes to platform admins only: failing closed means some
 * live updates may need a page refresh, which is better than leaking data.
 */
function emitSocketEvent(event, data) {
  if (!io) return;
  try {
    const tenantId = tenantIdFromPayload(data);
    const target = tenantId ? io.to(`tenant:${tenantId}`).to(PLATFORM_ADMIN_ROOM) : io.to(PLATFORM_ADMIN_ROOM);
    target.emit(event, data);
  } catch (e) {
    console.warn('Socket emit failed:', e.message);
  }
}

function emitAgentEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(AGENTS_NAMESPACE);
  const room = `client:${payload.clientId}`;
  try {
    nsp.to(room).emit(event, payload);
  } catch (e) {
    console.warn('Agent emit failed:', e.message);
  }
}

function emitManningEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(MANNING_NAMESPACE);
  const rooms = [`client:${payload.clientId}`];
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Manning emit failed:', e.message);
    }
  });
}

function emitOnboardingEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(ONBOARDING_NAMESPACE);
  const rooms = [`client:${payload.clientId}`];
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Onboarding emit failed:', e.message);
    }
  });
}

function emitNotificationEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(NOTIFICATIONS_NAMESPACE);
  const rooms = [];
  if (payload.targetRole) rooms.push(`role:${payload.clientId}:${payload.targetRole}`);
  if (payload.senderId) rooms.push(`user:${payload.clientId}:${payload.senderId}`);
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Notification emit failed:', e.message);
    }
  });
}

function emitReportEvent(event, payload) {
  if (!io || !payload?.clientId || !payload?.reportId) return;
  const nsp = io.of(REPORTS_NAMESPACE);
  const rooms = [];
  if (payload.financial) {
    rooms.push(`financial:${payload.clientId}`);
    rooms.push('reports:admin');
  } else {
    rooms.push(`client:${payload.clientId}`);
    rooms.push('reports:admin');
    if (Array.isArray(payload.vesselIds)) {
      payload.vesselIds.forEach((id) => {
        if (id) rooms.push(`vessel:${id}`);
      });
    }
  }
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Report emit failed:', e.message);
    }
  });
}

function emitComplianceEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(COMPLIANCE_NAMESPACE);
  const rooms = [`client:${payload.clientId}`, 'compliance:admin'];
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Compliance emit failed:', e.message);
    }
  });
}

function emitTravelEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(TRAVEL_NAMESPACE);
  const rooms = [`client:${payload.clientId}`];
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Travel emit failed:', e.message);
    }
  });
}

function emitAccommodationEvent(event, payload) {
  if (!io || !payload?.clientId) return;
  const nsp = io.of(ACCOMMODATIONS_NAMESPACE);
  const rooms = [`client:${payload.clientId}`];
  if (payload.vesselId) rooms.push(`vessel:${payload.vesselId}`);
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, payload);
    } catch (e) {
      console.warn('Accommodation emit failed:', e.message);
    }
  });
}

function emitTaskEvent(event, payload) {
  if (!io || !payload) return;
  const nsp = io.of(TASKS_NAMESPACE);
  const rooms = Array.isArray(payload.rooms) ? payload.rooms : [];
  const body = { ...payload };
  delete body.rooms;
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(event, body);
    } catch (e) {
      console.warn('Task emit failed:', e.message);
    }
  });
}

function emitVesselPosition(position) {
  if (!io || !position) return;
  const nsp = io.of(POSITIONS_NAMESPACE);
  const payload = { action: 'updated', position };
  const rooms = [];
  if (position.clientId) rooms.push(`client:${position.clientId}`);
  if (position.vesselId) rooms.push(`vessel:${position.vesselId}`);
  rooms.push('positions:admin');
  rooms.forEach((room) => {
    try {
      nsp.to(room).emit(POSITION_EVENT, payload);
    } catch (e) {
      console.warn('Vessel position emit failed:', e.message);
    }
  });
}

module.exports = {
  initSocket,
  getIO,
  emitSocketEvent,
  emitAgentEvent,
  emitManningEvent,
  emitNotificationEvent,
  emitOnboardingEvent,
  emitReportEvent,
  emitComplianceEvent,
  emitTaskEvent,
  emitTravelEvent,
  emitAccommodationEvent,
  emitVesselPosition,
  POSITIONS_NAMESPACE,
  AGENTS_NAMESPACE,
  MANNING_NAMESPACE,
  NOTIFICATIONS_NAMESPACE,
  ONBOARDING_NAMESPACE,
  REPORTS_NAMESPACE,
  COMPLIANCE_NAMESPACE,
  TASKS_NAMESPACE,
  TRAVEL_NAMESPACE,
  ACCOMMODATIONS_NAMESPACE,
};
