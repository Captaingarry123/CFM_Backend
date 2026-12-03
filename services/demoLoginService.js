const DemoLoginSettings = require('../models/DemoLoginSettings');
const { emitSocketEvent } = require('./socketService');

/** Demo password kept as UTF-8 binary hex — never stored as plaintext. */
const DEMO_PASSWORD_BIN = Buffer.from('44656d6f403132333435', 'hex');
const EVENT = 'demo_login:updated';

let cache = {
  enabled: false,
  updatedAt: null,
  updatedByName: '',
};

function decodeDemoPassword() {
  return DEMO_PASSWORD_BIN.toString('utf8');
}

function publicStatus() {
  if (!cache.enabled) {
    return { enabled: false };
  }
  const passwordBin = DEMO_PASSWORD_BIN.toString('hex');
  return {
    enabled: true,
    passwordBin,
    vesselPasswordBin: passwordBin,
    updatedAt: cache.updatedAt,
    updatedByName: cache.updatedByName || '',
  };
}

function getCachedDemoLoginStatus() {
  return publicStatus();
}

function isDemoPassword(password) {
  const incoming = String(password || '');
  if (!incoming) return false;

  const asUtf8 = Buffer.from(incoming, 'utf8');
  if (asUtf8.length === DEMO_PASSWORD_BIN.length && asUtf8.equals(DEMO_PASSWORD_BIN)) {
    return true;
  }

  const hex = incoming.trim();
  if (hex.length === DEMO_PASSWORD_BIN.length * 2 && /^[0-9a-f]+$/i.test(hex)) {
    try {
      return Buffer.from(hex, 'hex').equals(DEMO_PASSWORD_BIN);
    } catch {
      return false;
    }
  }

  return false;
}

async function loadDemoLoginSettings() {
  let doc = await DemoLoginSettings.findOne({ key: 'global' });
  if (!doc) {
    doc = await DemoLoginSettings.create({ key: 'global', enabled: false });
  }
  cache = {
    enabled: Boolean(doc.enabled),
    updatedAt: doc.updatedAt,
    updatedByName: doc.updatedByName || '',
  };
  return publicStatus();
}

async function isDemoLoginEnabled() {
  if (cache.updatedAt) return Boolean(cache.enabled);
  await loadDemoLoginSettings();
  return Boolean(cache.enabled);
}

async function isDemoUnlock(password) {
  if (!isDemoPassword(password)) return false;
  return isDemoLoginEnabled();
}

async function setDemoLoginEnabled(enabled, adminUser) {
  const doc = await DemoLoginSettings.findOneAndUpdate(
    { key: 'global' },
    {
      $set: {
        enabled: Boolean(enabled),
        updatedByName: adminUser?.fullName || adminUser?.name || adminUser?.email || adminUser?.username || 'Admin',
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  cache = {
    enabled: Boolean(doc.enabled),
    updatedAt: doc.updatedAt,
    updatedByName: doc.updatedByName || '',
  };
  const payload = publicStatus();
  emitSocketEvent(EVENT, payload);
  return payload;
}

module.exports = {
  EVENT,
  decodeDemoPassword,
  publicStatus,
  getCachedDemoLoginStatus,
  isDemoPassword,
  loadDemoLoginSettings,
  isDemoLoginEnabled,
  isDemoUnlock,
  setDemoLoginEnabled,
};
