/**
 * Live reference IDs — same style as CC-2026-0001, AP-2026-0001, EXP-2026-0001.
 * CrewMember record ID: CDX-nnnnnn (also accepts legacy CRW-YYYY-NNNN)
 * Vessel: VSL-YYYY-NNNN
 */
const mongoose = require('mongoose');
const Crew = require('../models/Crew');
const Vessel = require('../models/Vessel');

const LIVE_REF_PATTERN = /^(?:[A-Z]{2,5}-\d{4}-\d{4,6}|CDX-\d{6})$/i;

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function isLiveReferenceCode(value) {
  return LIVE_REF_PATTERN.test(String(value || '').trim());
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function nextSequentialReferenceCode({ model, field, prefix, filter = {} }) {
  const year = new Date().getFullYear();
  const codePrefix = `${prefix}-${year}-`;
  const match = {
    ...filter,
    [field]: new RegExp(`^${escapeRegex(codePrefix)}`, 'i'),
  };

  const [agg] = await model.aggregate([
    { $match: match },
    {
      $project: {
        seqNum: {
          $convert: {
            input: { $arrayElemAt: [{ $split: [`$${field}`, '-'] }, 2] },
            to: 'int',
            onError: 0,
            onNull: 0,
          },
        },
      },
    },
    { $group: { _id: null, maxSeq: { $max: '$seqNum' } } },
  ]);

  const seq = (agg?.maxSeq || 0) + 1;
  return `${codePrefix}${String(seq).padStart(4, '0')}`;
}

async function nextCrewCode(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const [agg] = await Crew.aggregate([
    {
      $match: {
        clientShortlists: clientOid,
        crewCode: { $regex: /^CDX-\d{6}$/i },
      },
    },
    {
      $project: {
        seqNum: {
          $convert: {
            input: { $substrCP: ['$crewCode', 4, 6] },
            to: 'int',
            onError: 0,
            onNull: 0,
          },
        },
      },
    },
    { $group: { _id: null, maxSeq: { $max: '$seqNum' } } },
  ]);

  const seq = (agg?.maxSeq || 0) + 1;
  return `CDX-${String(seq).padStart(6, '0')}`;
}

async function nextVesselCode(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }
  return nextSequentialReferenceCode({
    model: Vessel,
    field: 'vesselCode',
    prefix: 'VSL',
    filter: { client: clientOid },
  });
}

async function crewCodeIsDuplicate(crewCode, crewId, clientId) {
  if (!crewCode) return false;
  const clientOid = oid(clientId);
  const filter = {
    crewCode: new RegExp(`^${escapeRegex(crewCode)}$`, 'i'),
    _id: { $ne: crewId instanceof mongoose.Types.ObjectId ? crewId : oid(crewId) },
  };
  if (clientOid) filter.clientShortlists = clientOid;
  const count = await Crew.countDocuments(filter);
  return count > 0;
}

async function ensureCrewCode(crewDoc, clientId) {
  if (!crewDoc) return null;
  const crewId = crewDoc._id || crewDoc;

  const existing = await Crew.findById(crewId).select('crewCode').lean();
  const currentCode = crewDoc.crewCode || existing?.crewCode;
  if (currentCode && !(await crewCodeIsDuplicate(currentCode, crewId, clientId))) {
    return currentCode;
  }

  const code = await nextCrewCode(clientId);
  await Crew.updateOne({ _id: crewId }, { $set: { crewCode: code } });
  return code;
}

async function ensureVesselCode(vesselDoc, clientId) {
  if (!vesselDoc) return null;
  const vesselId = vesselDoc._id || vesselDoc;
  if (vesselDoc.vesselCode) return vesselDoc.vesselCode;

  const existing = await Vessel.findById(vesselId).select('vesselCode').lean();
  if (existing?.vesselCode) return existing.vesselCode;

  const code = await nextVesselCode(clientId);
  await Vessel.updateOne({ _id: vesselId }, { $set: { vesselCode: code } });
  return code;
}

async function resolveCrewMemberId(input, clientId) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const clientOid = oid(clientId);
  if (mongoose.Types.ObjectId.isValid(raw) && String(new mongoose.Types.ObjectId(raw)) === raw) {
    return new mongoose.Types.ObjectId(raw);
  }

  if (isLiveReferenceCode(raw)) {
    const filter = {
      crewCode: new RegExp(`^${escapeRegex(raw)}$`, 'i'),
    };
    if (clientOid) filter.clientShortlists = clientOid;

    const crew = await Crew.findOne(filter).select('_id').lean();
    if (!crew) {
      const err = new Error(`Crew member not found for ID ${raw}`);
      err.status = 404;
      throw err;
    }
    return crew._id;
  }

  return null;
}

async function resolveVesselId(input, clientId) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const clientOid = oid(clientId);
  if (mongoose.Types.ObjectId.isValid(raw) && String(new mongoose.Types.ObjectId(raw)) === raw) {
    return new mongoose.Types.ObjectId(raw);
  }

  if (isLiveReferenceCode(raw)) {
    const filter = {
      vesselCode: new RegExp(`^${escapeRegex(raw)}$`, 'i'),
    };
    if (clientOid) filter.client = clientOid;

    const vessel = await Vessel.findOne(filter).select('_id').lean();
    if (!vessel) {
      const err = new Error(`Vessel not found for ID ${raw}`);
      err.status = 404;
      throw err;
    }
    return vessel._id;
  }

  return null;
}

const crewCodeBackfillLocks = new Map();

async function assignMissingCrewCodes(rows = [], clientId) {
  const missing = rows.filter((row) => row && row._id && !row.crewCode);
  if (!missing.length) return rows;

  const clientOid = oid(clientId);
  if (!clientOid) return rows;

  const [agg] = await Crew.aggregate([
    {
      $match: {
        clientShortlists: clientOid,
        crewCode: { $regex: /^CDX-\d{6}$/i },
      },
    },
    {
      $project: {
        seqNum: {
          $convert: {
            input: { $substrCP: ['$crewCode', 4, 6] },
            to: 'int',
            onError: 0,
            onNull: 0,
          },
        },
      },
    },
    { $group: { _id: null, maxSeq: { $max: '$seqNum' } } },
  ]);

  let seq = agg?.maxSeq || 0;
  const ops = missing.map((row) => {
    seq += 1;
    const code = `CDX-${String(seq).padStart(6, '0')}`;
    row.crewCode = code;
    return {
      updateOne: {
        filter: {
          _id: row._id,
          $or: [{ crewCode: { $exists: false } }, { crewCode: null }, { crewCode: '' }],
        },
        update: { $set: { crewCode: code } },
      },
    };
  });

  if (ops.length) await Crew.bulkWrite(ops, { ordered: false });
  return rows;
}

async function backfillMissingCrewCodes(rows = [], clientId) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  if (!rows.some((row) => row && !row.crewCode)) return rows;

  const key = String(clientId || '');
  const previous = crewCodeBackfillLocks.get(key) || Promise.resolve();
  const run = previous
    .catch(() => {})
    .then(() => assignMissingCrewCodes(rows, clientId));
  crewCodeBackfillLocks.set(key, run);
  try {
    return await run;
  } finally {
    if (crewCodeBackfillLocks.get(key) === run) crewCodeBackfillLocks.delete(key);
  }
}

async function backfillMissingVesselCodes(vessels = [], clientId) {
  if (!Array.isArray(vessels) || !vessels.length) return vessels;
  for (const vessel of vessels) {
    if (!vessel.vesselCode) {
      vessel.vesselCode = await ensureVesselCode(vessel, clientId);
    }
  }
  return vessels;
}

async function hasDuplicateCrewCodes(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) return false;

  const dupes = await Crew.aggregate([
    {
      $match: {
        clientShortlists: clientOid,
        crewCode: { $exists: true, $nin: [null, ''] },
      },
    },
    { $group: { _id: { $toUpper: '$crewCode' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ]);

  return dupes.length > 0;
}

/** Reassign unique CRW codes for every crew on a client (fixes duplicate CRW-2026-0001). */
async function repairDuplicateCrewCodes(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const crews = await Crew.find({ clientShortlists: clientOid })
    .sort({ submittedAt: 1, createdAt: 1, _id: 1 })
    .select('_id fullName email crewCode')
    .lean();

  await Crew.updateMany({ clientShortlists: clientOid }, { $unset: { crewCode: 1 } });

  const repaired = [];
  for (const crew of crews) {
    const crewCode = await nextCrewCode(clientOid);
    await Crew.updateOne({ _id: crew._id }, { $set: { crewCode } });
    repaired.push({
      _id: String(crew._id),
      fullName: crew.fullName || '',
      email: crew.email || '',
      crewCode,
    });
  }
  return repaired;
}

/** Reassign unique VSL codes for every vessel on a client. */
async function repairDuplicateVesselCodes(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) {
    const err = new Error('Client context required');
    err.status = 400;
    throw err;
  }

  const vessels = await Vessel.find({ client: clientOid })
    .sort({ createdAt: 1, _id: 1 })
    .select('_id name vesselCode')
    .lean();

  await Vessel.updateMany({ client: clientOid }, { $unset: { vesselCode: 1 } });

  const repaired = [];
  for (const vessel of vessels) {
    const vesselCode = await nextVesselCode(clientOid);
    await Vessel.updateOne({ _id: vessel._id }, { $set: { vesselCode } });
    repaired.push({
      _id: String(vessel._id),
      name: vessel.name || '',
      vesselCode,
    });
  }
  return repaired;
}

module.exports = {
  LIVE_REF_PATTERN,
  isLiveReferenceCode,
  oid,
  nextSequentialReferenceCode,
  nextCrewCode,
  nextVesselCode,
  ensureCrewCode,
  ensureVesselCode,
  resolveCrewMemberId,
  resolveVesselId,
  backfillMissingCrewCodes,
  backfillMissingVesselCodes,
  hasDuplicateCrewCodes,
  repairDuplicateCrewCodes,
  repairDuplicateVesselCodes,
};
