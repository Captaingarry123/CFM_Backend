/**
 * Remove duplicate crew rows and repair duplicate CRW codes for a client.
 */
const Crew = require('../models/Crew');
const {
  oid,
  hasDuplicateCrewCodes,
  repairDuplicateCrewCodes,
  backfillMissingCrewCodes,
} = require('./referenceIdService');

function normalizeName(name = '') {
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

function qualityScore(crew) {
  let score = 0;
  const email = String(crew.email || '').trim();
  const rank = String(crew.rank || '').trim();
  const nationality = String(crew.nationality || '').trim();

  if (email && /@/.test(email)) score += 20;
  if (rank.length > 2 && !/^select/i.test(rank)) score += 10;
  if (nationality.length > 2 && !/^[a-z]{1,2}$/i.test(nationality)) score += 5;
  if (crew.phone) score += 3;
  if (crew.dateOfBirth) score += 2;
  if (crew.operationalStatus === 'onboard') score += 1;

  const updated = new Date(crew.lastUpdated || crew.updatedAt || crew.submittedAt || 0).getTime();
  return { score, updated };
}

/**
 * Keep the best record per email, then per normalized full name; delete junk duplicates.
 */
async function removeDuplicateCrewRecords(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) return { removed: 0 };

  const crews = await Crew.find({ clientShortlists: clientOid })
    .select('email fullName phone rank nationality dateOfBirth operationalStatus lastUpdated updatedAt submittedAt')
    .lean();
  if (crews.length < 2) return { removed: 0 };

  crews.sort((a, b) => {
    const qa = qualityScore(a);
    const qb = qualityScore(b);
    if (qb.score !== qa.score) return qb.score - qa.score;
    return qb.updated - qa.updated;
  });

  const seenEmail = new Set();
  const seenName = new Set();
  const toDelete = [];

  crews.forEach((crew) => {
    const email = String(crew.email || '').trim().toLowerCase();
    const name = normalizeName(crew.fullName);
    let isDuplicate = false;

    if (email && /@/.test(email)) {
      if (seenEmail.has(email)) isDuplicate = true;
      else seenEmail.add(email);
    }

    if (!isDuplicate && name.length >= 3) {
      if (seenName.has(name)) isDuplicate = true;
      else seenName.add(name);
    }

    if (isDuplicate) toDelete.push(crew._id);
  });

  if (!toDelete.length) return { removed: 0 };

  const result = await Crew.deleteMany({ _id: { $in: toDelete } });
  return { removed: result.deletedCount || toDelete.length };
}

/**
 * Dedupe rows, repair duplicate CRW codes, backfill any missing codes.
 */
async function syncClientCrewHygiene(clientId, { rows = null } = {}) {
  const deduped = await removeDuplicateCrewRecords(clientId);

  let repaired = 0;
  if (await hasDuplicateCrewCodes(clientId)) {
    const fixed = await repairDuplicateCrewCodes(clientId);
    repaired = fixed.length;
  }

  if (Array.isArray(rows) && rows.length) {
    await backfillMissingCrewCodes(rows, clientId);
  }

  return { deduped: deduped.removed, repaired };
}

const hygieneScheduled = new Map();

/** Run dedupe off the list request so Crew Database can return immediately. */
function scheduleClientCrewHygiene(clientId) {
  const key = String(clientId || '');
  if (!key || hygieneScheduled.has(key)) return;
  hygieneScheduled.set(key, true);
  setImmediate(async () => {
    try {
      await syncClientCrewHygiene(clientId);
    } catch (err) {
      console.warn('[crew-hygiene] background sync failed', err.message);
    } finally {
      setTimeout(() => hygieneScheduled.delete(key), 60 * 1000);
    }
  });
}

module.exports = {
  removeDuplicateCrewRecords,
  syncClientCrewHygiene,
  scheduleClientCrewHygiene,
};
