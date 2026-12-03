const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const AuthSession = require('../models/AuthSession');

const DEFAULT_EXPIRES_IN = '24h';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const ROTATION_GRACE_MS = 15 * 1000;

function resolveExpiryMs(expiresIn) {
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn)) {
    return expiresIn * 1000;
  }
  const str = String(expiresIn || DEFAULT_EXPIRES_IN).trim().toLowerCase();
  const match = str.match(/^(\d+)\s*([smhd])$/);
  if (!match) return DEFAULT_TTL_MS;
  const val = Number(match[1]);
  const unit = match[2];
  if (unit === 's') return val * 1000;
  if (unit === 'm') return val * 60 * 1000;
  if (unit === 'h') return val * 60 * 60 * 1000;
  if (unit === 'd') return val * 24 * 60 * 60 * 1000;
  return DEFAULT_TTL_MS;
}

function buildSubjectFilter({ subjectId, subjectType, staffId }) {
  const filter = {
    subjectId,
    subjectType,
    revokedAt: null,
  };
  if (staffId) {
    filter.staffId = staffId;
  } else if (subjectType === 'client' || subjectType === 'operation') {
    filter.staffId = null;
  }
  return filter;
}

/**
 * Issue a brand-new JWT tied to an AuthSession (`jti`) record.
 * By default on non-vessel logins, revokes prior active sessions for the same
 * user/staff account so an earlier login's token immediately stops working.
 */
async function issueSessionToken(payload, options = {}) {
  const {
    expiresIn = DEFAULT_EXPIRES_IN,
    revokePriorForSubject = false,
    revokeReason = 'new_login',
    userAgent = null,
    replaceJti = null,
  } = options;

  const jti = crypto.randomUUID();
  const ttlMs = resolveExpiryMs(expiresIn);
  const expiresAt = new Date(Date.now() + ttlMs);
  const subjectId = payload.id;
  const subjectType = payload.type;
  const staffId = payload.staffId || null;

  if (revokePriorForSubject && subjectId && subjectType) {
    await AuthSession.updateMany(
      buildSubjectFilter({ subjectId, subjectType, staffId }),
      {
        $set: {
          revokedAt: new Date(),
          revokedReason: revokeReason,
        },
      }
    );
  }

  await AuthSession.create({
    jti,
    subjectId,
    subjectType,
    staffId,
    sessionId: payload.sessionId || null,
    userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
    expiresAt,
  });

  if (replaceJti) {
    await AuthSession.updateOne(
      { jti: replaceJti, revokedAt: null },
      {
        $set: {
          revokedAt: new Date(),
          revokedReason: 'rotated',
        },
      }
    );
  }

  return jwt.sign({ ...payload, jti }, process.env.JWT_SECRET, { expiresIn });
}

/**
 * Verify JWT signature + active un-revoked AuthSession in MongoDB.
 */
async function verifyActiveSessionToken(token) {
  const decoded = jwt.verify(String(token || ''), process.env.JWT_SECRET);
  if (!decoded?.jti) {
    const err = new Error('Session token missing identifier');
    err.name = 'SessionRevokedError';
    throw err;
  }

  const session = await AuthSession.findOne({ jti: decoded.jti }).lean();
  if (!session) {
    const err = new Error('Session not found or expired');
    err.name = 'SessionRevokedError';
    throw err;
  }

  if (session.expiresAt && new Date(session.expiresAt) <= new Date()) {
    const err = new Error('Token has expired');
    err.name = 'TokenExpiredError';
    throw err;
  }

  if (session.revokedAt) {
    const inRotationGrace =
      session.revokedReason === 'rotated'
      && Date.now() - new Date(session.revokedAt).getTime() < ROTATION_GRACE_MS;
    if (!inRotationGrace) {
      const err = new Error('Session has been logged out or superseded');
      err.name = 'SessionRevokedError';
      throw err;
    }
  }

  return decoded;
}

async function revokeSessionByJti(jti, reason = 'logout') {
  if (!jti) return;
  await AuthSession.updateOne(
    { jti, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } }
  );
}

async function revokeAllSessionsForSubject({
  subjectId,
  subjectType,
  staffId = null,
  reason = 'password_change',
  exceptJti = null,
}) {
  if (!subjectId || !subjectType) return;
  const filter = buildSubjectFilter({ subjectId, subjectType, staffId });
  if (exceptJti) {
    filter.jti = { $ne: exceptJti };
  }
  await AuthSession.updateMany(filter, {
    $set: { revokedAt: new Date(), revokedReason: reason },
  });
}

module.exports = {
  issueSessionToken,
  verifyActiveSessionToken,
  revokeSessionByJti,
  revokeAllSessionsForSubject,
};
