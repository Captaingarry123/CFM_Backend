const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const ProductPreviewAccess = require('../models/ProductPreviewAccess');
const ProductPreviewAccessRequest = require('../models/ProductPreviewAccessRequest');
const ProductPreviewViewSession = require('../models/ProductPreviewViewSession');
const { resolveProductPreviewRank } = require('../config/productPreviewRoles');
const { emitSocketEvent } = require('./socketService');

const ACCESS_SOCKET_EVENT = 'product_preview:access_updated';
const VIEW_SOCKET_EVENT = 'product_preview:view_updated';
const PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;
const RANK_ACCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LIVE_SESSION_STALE_MS = 3 * 60 * 1000;
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatePassword(length = 8) {
  let value = '';
  for (let i = 0; i < length; i += 1) {
    value += PASSWORD_ALPHABET[crypto.randomInt(0, PASSWORD_ALPHABET.length)];
  }
  return value;
}

function normalizeViewerName(value) {
  const name = String(value || '').trim();
  return name || 'Guest';
}

async function getAccessDoc() {
  return ProductPreviewAccess.findOne().sort({ createdAt: -1 });
}

async function createFreshAccess({ resetBy = null, resetByName = '' } = {}) {
  const password = generatePassword();
  const now = new Date();
  const payload = {
    password,
    passwordVersion: 1,
    expiresAt: new Date(now.getTime() + PASSWORD_TTL_MS),
    lastResetAt: now,
    lastResetBy: resetBy,
    lastResetByName: resetByName || '',
  };

  const existing = await getAccessDoc();
  if (existing) {
    existing.password = password;
    existing.passwordVersion = (existing.passwordVersion || 0) + 1;
    existing.expiresAt = payload.expiresAt;
    existing.lastResetAt = payload.lastResetAt;
    existing.lastResetBy = payload.lastResetBy;
    existing.lastResetByName = payload.lastResetByName;
    await existing.save();
    emitSocketEvent(ACCESS_SOCKET_EVENT, {
      action: 'reset',
      expiresAt: existing.expiresAt,
      passwordVersion: existing.passwordVersion,
    });
    return existing;
  }

  const created = await ProductPreviewAccess.create(payload);
  emitSocketEvent(ACCESS_SOCKET_EVENT, {
    action: 'created',
    expiresAt: created.expiresAt,
    passwordVersion: created.passwordVersion,
  });
  return created;
}

async function ensureFreshAccess() {
  const doc = await getAccessDoc();
  const now = Date.now();
  if (!doc || !doc.expiresAt || doc.expiresAt.getTime() <= now) {
    return createFreshAccess({ resetByName: 'System (24h auto-reset)' });
  }
  return doc;
}

async function rotateProductPreviewPasswordIfDue() {
  const doc = await getAccessDoc();
  if (!doc || !doc.expiresAt || doc.expiresAt.getTime() <= Date.now()) {
    return createFreshAccess({ resetByName: 'System (24h auto-reset)' });
  }
  return doc;
}

function serializeEmailHistory(doc, { limit = 20 } = {}) {
  const rows = Array.isArray(doc?.emailHistory) ? doc.emailHistory : [];
  const mapped = rows.map((row) => ({
    to: row?.to || '',
    sentAt: row?.sentAt ? new Date(row.sentAt).toISOString() : null,
    sentByName: row?.sentByName || '',
    note: row?.note || '',
  }));

  if (mapped.length) {
    return mapped.slice(0, limit);
  }

  if (doc?.lastEmailedTo) {
    return [{
      to: doc.lastEmailedTo,
      sentAt: doc.lastEmailedAt ? new Date(doc.lastEmailedAt).toISOString() : null,
      sentByName: doc.lastEmailedByName || '',
      note: '',
    }];
  }

  return [];
}

function serializeAccess(doc, { includePassword = false } = {}) {
  const now = Date.now();
  const expiresAt = doc?.expiresAt ? new Date(doc.expiresAt) : null;
  const msRemaining = expiresAt ? Math.max(0, expiresAt.getTime() - now) : 0;

  return {
    password: includePassword ? doc?.password || '' : undefined,
    passwordVersion: doc?.passwordVersion || 0,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    lastResetAt: doc?.lastResetAt ? new Date(doc.lastResetAt).toISOString() : null,
    lastResetByName: doc?.lastResetByName || '',
    lastEmailedAt: doc?.lastEmailedAt ? new Date(doc.lastEmailedAt).toISOString() : null,
    lastEmailedTo: doc?.lastEmailedTo || '',
    lastEmailedByName: doc?.lastEmailedByName || '',
    msUntilReset: msRemaining,
    hoursUntilReset: Number((msRemaining / (60 * 60 * 1000)).toFixed(1)),
    autoResetHours: 24,
    isWalkthroughVisible: doc?.isWalkthroughVisible !== false,
  };
}

async function getAccessStatus() {
  const doc = await ensureFreshAccess();
  return serializeAccess(doc, { includePassword: false });
}

async function getAccessForStaff() {
  const doc = await ensureFreshAccess();
  return serializeAccess(doc, { includePassword: true });
}

async function resetAccessPassword(adminUser) {
  const doc = await createFreshAccess({
    resetBy: adminUser?._id || null,
    resetByName: adminUser?.name || adminUser?.email || 'Admin',
  });
  return serializeAccess(doc, { includePassword: true });
}

async function verifyGlobalAccessPassword(password) {
  const doc = await ensureFreshAccess();
  const provided = String(password || '').trim().toUpperCase();
  const current = String(doc.password || '').trim().toUpperCase();
  if (!provided || provided !== current) {
    const error = new Error('Incorrect preview password. Please check with your DexCentral contact.');
    error.statusCode = 401;
    throw error;
  }

  const sessionId = crypto.randomUUID();
  const token = jwt.sign(
    {
      type: 'product_preview_access',
      passwordVersion: doc.passwordVersion,
      sessionId,
    },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );

  return {
    accessToken: token,
    sessionId,
    passwordVersion: doc.passwordVersion,
    expiresAt: doc.expiresAt,
    scoped: false,
  };
}

async function issueRankAccessCode(requestDoc) {
  const code = generatePassword(8);
  const expiresAt = new Date(Date.now() + RANK_ACCESS_TTL_MS);
  requestDoc.accessCode = code;
  requestDoc.accessCodeExpiresAt = expiresAt;
  await requestDoc.save();
  return {
    code,
    expiresAt,
    allowedRank: resolveProductPreviewRank(requestDoc.requestedRank),
  };
}

async function verifyRankAccessPassword(password, rank, existingRequest = null) {
  const provided = String(password || '').trim().toUpperCase();
  if (!provided) {
    const error = new Error('Incorrect preview password. Please check with your DexCentral contact.');
    error.statusCode = 401;
    throw error;
  }

  const request =
    existingRequest
    || (await ProductPreviewAccessRequest.findOne({
      accessCode: provided,
      accessCodeExpiresAt: { $gt: new Date() },
      status: { $in: ['pending', 'contacted', 'granted'] },
    }).select('+accessCode'));

  if (!request) {
    const error = new Error('Incorrect preview password. Please check with your DexCentral contact.');
    error.statusCode = 401;
    throw error;
  }

  const allowedRank = resolveProductPreviewRank(request.requestedRank);
  const selectedRank = rank ? resolveProductPreviewRank(rank) : '';
  if (selectedRank && selectedRank !== allowedRank) {
    const error = new Error(
      `This access code is only valid for the ${allowedRank} product preview.`
    );
    error.statusCode = 403;
    throw error;
  }

  const sessionId = crypto.randomUUID();
  const expiresAt = request.accessCodeExpiresAt;
  const ttlSeconds = Math.max(
    60,
    Math.floor((expiresAt.getTime() - Date.now()) / 1000)
  );

  const token = jwt.sign(
    {
      type: 'product_preview_rank_access',
      sessionId,
      requestId: String(request._id),
      allowedRank,
    },
    process.env.JWT_SECRET,
    { expiresIn: ttlSeconds }
  );

  return {
    accessToken: token,
    sessionId,
    expiresAt,
    allowedRank,
    scoped: true,
    requestId: String(request._id),
  };
}

async function verifyAccessPassword(password, { rank } = {}) {
  const provided = String(password || '').trim().toUpperCase();
  if (!provided) {
    const error = new Error('Incorrect preview password. Please check with your DexCentral contact.');
    error.statusCode = 401;
    throw error;
  }

  const rankRequest = await ProductPreviewAccessRequest.findOne({
    accessCode: provided,
    accessCodeExpiresAt: { $gt: new Date() },
    status: { $in: ['pending', 'contacted', 'granted'] },
  }).select('+accessCode');

  if (rankRequest) {
    return verifyRankAccessPassword(password, rank, rankRequest);
  }

  return verifyGlobalAccessPassword(password);
}

async function assertPreviewAccessToken(token) {
  if (!token) {
    const error = new Error('Preview password required. Enter the access password to view PDFs.');
    error.statusCode = 401;
    throw error;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    const error = new Error('Preview access expired or invalid. Please enter the current password.');
    error.statusCode = 401;
    throw error;
  }

  if (!decoded.sessionId) {
    const error = new Error('Invalid preview access token.');
    error.statusCode = 401;
    throw error;
  }

  if (decoded.type === 'product_preview_rank_access') {
    if (!decoded.allowedRank || !decoded.requestId) {
      const error = new Error('Invalid rank-scoped preview access token.');
      error.statusCode = 401;
      throw error;
    }

    const request = await ProductPreviewAccessRequest.findById(decoded.requestId)
      .select('+accessCode accessCodeExpiresAt status requestedRank')
      .lean();

    if (
      !request
      || !request.accessCodeExpiresAt
      || new Date(request.accessCodeExpiresAt).getTime() <= Date.now()
      || !['pending', 'contacted', 'granted'].includes(request.status)
    ) {
      const error = new Error('This preview access code has expired. Please contact DexCentral for a new code.');
      error.statusCode = 401;
      throw error;
    }

    return {
      decoded: {
        ...decoded,
        allowedRank: resolveProductPreviewRank(decoded.allowedRank),
      },
      accessDoc: null,
      rankScoped: true,
    };
  }

  if (decoded.type !== 'product_preview_access') {
    const error = new Error('Invalid preview access token.');
    error.statusCode = 401;
    throw error;
  }

  const doc = await ensureFreshAccess();
  if (decoded.passwordVersion !== doc.passwordVersion) {
    const error = new Error('This preview password has been reset. Please enter the new password.');
    error.statusCode = 401;
    throw error;
  }

  return { decoded, accessDoc: doc, rankScoped: false };
}

function assertRankAllowedForToken(decoded, rank) {
  if (decoded?.type !== 'product_preview_rank_access') return null;

  const allowedRank = resolveProductPreviewRank(decoded.allowedRank);
  const canonicalRank = resolveProductPreviewRank(rank);
  if (allowedRank !== canonicalRank) {
    const error = new Error(
      `This access code only opens the ${allowedRank} product preview.`
    );
    error.statusCode = 403;
    throw error;
  }

  return allowedRank;
}

async function emitLiveViewsSync() {
  const liveViews = await listLivePreviewViews();
  emitSocketEvent(VIEW_SOCKET_EVENT, {
    action: 'sync',
    liveViews,
  });
  return liveViews;
}

async function pruneStaleViewSessions() {
  const cutoff = new Date(Date.now() - LIVE_SESSION_STALE_MS);
  const staleSessions = await ProductPreviewViewSession.find({
    active: true,
    lastSeenAt: { $lt: cutoff },
  })
    .select('sessionId')
    .lean();

  if (!staleSessions.length) return [];

  await ProductPreviewViewSession.updateMany(
    { active: true, lastSeenAt: { $lt: cutoff } },
    { $set: { active: false } }
  );

  staleSessions.forEach((row) => {
    emitSocketEvent(VIEW_SOCKET_EVENT, {
      action: 'ended',
      sessionId: row.sessionId,
    });
  });

  return staleSessions;
}

async function trackPreviewView({
  sessionId,
  rank,
  viewerName,
  ipAddress = '',
  userAgent = '',
}) {
  await pruneStaleViewSessions();
  const now = new Date();
  const payload = {
    rank: String(rank || '').trim(),
    viewerName: normalizeViewerName(viewerName),
    ipAddress: String(ipAddress || '').trim(),
    userAgent: String(userAgent || '').trim().slice(0, 500),
    lastSeenAt: now,
    active: true,
  };

  const session = await ProductPreviewViewSession.findOneAndUpdate(
    { sessionId },
    {
      $set: payload,
      $setOnInsert: { sessionId, startedAt: now },
    },
    { upsert: true, new: true, lean: true }
  );

  emitSocketEvent(VIEW_SOCKET_EVENT, {
    action: 'updated',
    session,
  });
  await emitLiveViewsSync();

  return session;
}

async function endPreviewView(sessionId) {
  if (!sessionId) return null;
  const session = await ProductPreviewViewSession.findOneAndUpdate(
    { sessionId },
    { $set: { active: false, lastSeenAt: new Date() } },
    { new: true, lean: true }
  );
  if (session) {
    emitSocketEvent(VIEW_SOCKET_EVENT, {
      action: 'ended',
      sessionId,
    });
    await emitLiveViewsSync();
  }
  return session;
}

async function listLivePreviewViews() {
  await pruneStaleViewSessions();
  const cutoff = new Date(Date.now() - LIVE_SESSION_STALE_MS);
  const sessions = await ProductPreviewViewSession.find({
    active: true,
    lastSeenAt: { $gte: cutoff },
  })
    .sort({ lastSeenAt: -1, startedAt: -1 })
    .lean();

  return sessions.map((session) => ({
    id: session._id,
    sessionId: session.sessionId,
    rank: session.rank,
    viewerName: session.viewerName,
    ipAddress: session.ipAddress,
    startedAt: session.startedAt,
    lastSeenAt: session.lastSeenAt,
    active: session.active,
  }));
}

async function recordAccessEmail(doc, { to, byName, note = '' }) {
  const entry = {
    to: String(to || '').trim(),
    sentAt: new Date(),
    sentByName: byName || '',
    note: String(note || '').trim(),
  };

  doc.lastEmailedAt = entry.sentAt;
  doc.lastEmailedTo = entry.to;
  doc.lastEmailedByName = entry.sentByName;
  if (!Array.isArray(doc.emailHistory)) doc.emailHistory = [];
  doc.emailHistory.unshift(entry);
  if (doc.emailHistory.length > 50) {
    doc.emailHistory = doc.emailHistory.slice(0, 50);
  }
  await doc.save();
  emitSocketEvent(ACCESS_SOCKET_EVENT, {
    action: 'emailed',
    lastEmailedTo: doc.lastEmailedTo,
    lastEmailedAt: doc.lastEmailedAt,
    lastEmailedByName: doc.lastEmailedByName,
    emailHistory: serializeEmailHistory(doc),
  });
}

async function setWalkthroughVisibility(isVisible, adminUser) {
  const doc = await ensureFreshAccess();
  doc.isWalkthroughVisible = Boolean(isVisible);
  await doc.save();
  const payload = {
    action: 'walkthrough_visibility_changed',
    isWalkthroughVisible: doc.isWalkthroughVisible,
    updatedByName: adminUser?.name || adminUser?.email || 'Admin',
  };
  emitSocketEvent(ACCESS_SOCKET_EVENT, payload);
  emitSocketEvent('product_preview:walkthrough_visibility', payload);
  emitSocketEvent('product_preview:updated', payload);
  return serializeAccess(doc, { includePassword: true });
}

module.exports = {
  ACCESS_SOCKET_EVENT,
  VIEW_SOCKET_EVENT,
  ensureFreshAccess,
  rotateProductPreviewPasswordIfDue,
  getAccessStatus,
  getAccessForStaff,
  resetAccessPassword,
  setWalkthroughVisibility,
  issueRankAccessCode,
  verifyAccessPassword,
  assertPreviewAccessToken,
  assertRankAllowedForToken,
  trackPreviewView,
  endPreviewView,
  emitLiveViewsSync,
  listLivePreviewViews,
  recordAccessEmail,
  serializeAccess,
  serializeEmailHistory,
};
