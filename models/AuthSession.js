const mongoose = require('mongoose');

/**
 * Tracks active issued JWT sessions by unique `jti` so logout, password change,
 * and re-login immediately invalidate superseded tokens across REST and sockets.
 */
const authSessionSchema = new mongoose.Schema(
  {
    jti: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    subjectId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    subjectType: {
      type: String,
      enum: ['admin', 'client', 'operation', 'vessel'],
      required: true,
      index: true,
    },
    staffId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    sessionId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
      index: true,
    },
    revokedReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
authSessionSchema.index({ subjectType: 1, subjectId: 1, staffId: 1, revokedAt: 1 });

module.exports = mongoose.model('AuthSession', authSessionSchema);
