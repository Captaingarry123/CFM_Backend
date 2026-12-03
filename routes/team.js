const express = require('express');
const router = express.Router();
const TeamRecord = require('../models/TeamRecord');

// The Team Portal is a simple, hardcoded-credential workspace, so these
// endpoints are intentionally open. They only deal with a tiny attendance/OT
// log for the in-house team.

const ATTENDANCE_VALUES = new Set(['present', 'absent', 'holiday', 'overtime', '']);
const STATUS_VALUES = new Set(['draft', 'pending', 'approved']);
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

const sanitizeRecord = (raw = {}) => ({
  attendance: ATTENDANCE_VALUES.has(raw.attendance) ? raw.attendance : '',
  otFrom: typeof raw.otFrom === 'string' ? raw.otFrom : '',
  otTo: typeof raw.otTo === 'string' ? raw.otTo : '',
  notes: typeof raw.notes === 'string' ? raw.notes : '',
  status: STATUS_VALUES.has(raw.status) ? raw.status : 'draft',
  submittedAt: raw.submittedAt || null,
  approvedAt: raw.approvedAt || null,
});

// Build the nested { [employeeId]: { [monthKey]: { [day]: record } } } shape
// the frontend already uses.
const groupRecords = (rows = []) => {
  const out = {};
  rows.forEach((row) => {
    const empId = row.employeeId;
    const month = row.monthKey;
    if (!empId || !month) return;
    if (!out[empId]) out[empId] = {};
    if (!out[empId][month]) out[empId][month] = {};
    out[empId][month][row.day] = sanitizeRecord(row);
  });
  return out;
};

// GET /api/team/records?month=YYYY-MM
// Returns every employee's records for the given month. Used by the team
// dashboard to compute summaries for all employee cards in one round-trip.
router.get('/records', async (req, res) => {
  try {
    const { month, employeeId, status } = req.query;
    const filter = {};
    if (month) {
      if (!MONTH_KEY_RE.test(String(month))) {
        return res.status(400).json({ message: 'Invalid month. Expected YYYY-MM.' });
      }
      filter.monthKey = month;
    }
    if (employeeId) {
      filter.employeeId = String(employeeId);
    }
    if (status) {
      if (!STATUS_VALUES.has(String(status))) {
        return res.status(400).json({ message: 'Invalid status filter.' });
      }
      filter.status = String(status);
    }

    const rows = await TeamRecord.find(filter).lean();
    return res.json({ records: groupRecords(rows) });
  } catch (error) {
    console.error('[TEAM] Failed to fetch team records:', error);
    return res.status(500).json({ message: 'Failed to fetch team records' });
  }
});

// GET /api/team/records/:employeeId/:monthKey
// Returns a single employee's records for a single month, in the shape the
// frontend builds locally: { [day]: { attendance, otFrom, otTo, notes } }.
router.get('/records/:employeeId/:monthKey', async (req, res) => {
  try {
    const { employeeId, monthKey } = req.params;
    if (!MONTH_KEY_RE.test(String(monthKey))) {
      return res.status(400).json({ message: 'Invalid monthKey. Expected YYYY-MM.' });
    }

    const rows = await TeamRecord.find({ employeeId, monthKey }).lean();
    const records = {};
    rows.forEach((row) => {
      records[row.day] = sanitizeRecord(row);
    });
    return res.json({ records });
  } catch (error) {
    console.error('[TEAM] Failed to fetch employee records:', error);
    return res.status(500).json({ message: 'Failed to fetch employee records' });
  }
});

// PUT /api/team/records/:employeeId/:monthKey/:day
// Upserts a single day's record. Body may contain any subset of
// { attendance, otFrom, otTo, notes }; unspecified fields keep their current
// value.
router.put('/records/:employeeId/:monthKey/:day', async (req, res) => {
  try {
    const { employeeId, monthKey } = req.params;
    const day = Number(req.params.day);

    if (!MONTH_KEY_RE.test(String(monthKey))) {
      return res.status(400).json({ message: 'Invalid monthKey. Expected YYYY-MM.' });
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return res.status(400).json({ message: 'Invalid day. Expected 1-31.' });
    }

    const patch = {};
    let touchedDataField = false;
    if (Object.prototype.hasOwnProperty.call(req.body, 'attendance')) {
      const val = req.body.attendance;
      if (!ATTENDANCE_VALUES.has(val)) {
        return res.status(400).json({ message: 'Invalid attendance value.' });
      }
      patch.attendance = val;
      touchedDataField = true;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'otFrom')) {
      patch.otFrom = String(req.body.otFrom || '');
      touchedDataField = true;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'otTo')) {
      patch.otTo = String(req.body.otTo || '');
      touchedDataField = true;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'notes')) {
      patch.notes = String(req.body.notes || '');
      touchedDataField = true;
    }

    // Any data edit moves the record back to "draft" so the team member
    // must resubmit and an admin must re-approve it.
    if (touchedDataField) {
      patch.status = 'draft';
      patch.submittedAt = null;
      patch.approvedAt = null;
    }

    const updated = await TeamRecord.findOneAndUpdate(
      { employeeId, monthKey, day },
      { $set: patch, $setOnInsert: { employeeId, monthKey, day } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();

    return res.json({ record: sanitizeRecord(updated) });
  } catch (error) {
    console.error('[TEAM] Failed to upsert team record:', error);
    return res.status(500).json({ message: 'Failed to save team record' });
  }
});

// POST /api/team/records/:employeeId/:monthKey/:day/submit
// Team member submits a day for admin approval. Requires that the day has
// some attendance recorded so we don't queue empty rows.
router.post('/records/:employeeId/:monthKey/:day/submit', async (req, res) => {
  try {
    const { employeeId, monthKey } = req.params;
    const day = Number(req.params.day);

    if (!MONTH_KEY_RE.test(String(monthKey))) {
      return res.status(400).json({ message: 'Invalid monthKey. Expected YYYY-MM.' });
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return res.status(400).json({ message: 'Invalid day. Expected 1-31.' });
    }

    const existing = await TeamRecord.findOne({ employeeId, monthKey, day }).lean();
    if (!existing || !existing.attendance) {
      return res.status(400).json({
        message: 'Please fill the attendance for this day before submitting.',
      });
    }
    if (existing.status === 'approved') {
      return res.status(400).json({ message: 'This day is already approved.' });
    }

    const updated = await TeamRecord.findOneAndUpdate(
      { employeeId, monthKey, day },
      { $set: { status: 'pending', submittedAt: new Date(), approvedAt: null } },
      { new: true }
    ).lean();

    return res.json({ record: sanitizeRecord(updated) });
  } catch (error) {
    console.error('[TEAM] Failed to submit team record:', error);
    return res.status(500).json({ message: 'Failed to submit team record' });
  }
});

// POST /api/team/records/:employeeId/:monthKey/:day/approve
// Admin approves a pending day. Currently open (matches the rest of the
// hardcoded-credential team endpoints); add real auth when the team portal
// gets a real backend identity.
router.post('/records/:employeeId/:monthKey/:day/approve', async (req, res) => {
  try {
    const { employeeId, monthKey } = req.params;
    const day = Number(req.params.day);

    if (!MONTH_KEY_RE.test(String(monthKey))) {
      return res.status(400).json({ message: 'Invalid monthKey. Expected YYYY-MM.' });
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return res.status(400).json({ message: 'Invalid day. Expected 1-31.' });
    }

    const existing = await TeamRecord.findOne({ employeeId, monthKey, day }).lean();
    if (!existing) {
      return res.status(404).json({ message: 'Record not found.' });
    }
    if (existing.status !== 'pending') {
      return res.status(400).json({
        message: 'Only pending submissions can be approved.',
      });
    }

    const updated = await TeamRecord.findOneAndUpdate(
      { employeeId, monthKey, day },
      { $set: { status: 'approved', approvedAt: new Date() } },
      { new: true }
    ).lean();

    return res.json({ record: sanitizeRecord(updated) });
  } catch (error) {
    console.error('[TEAM] Failed to approve team record:', error);
    return res.status(500).json({ message: 'Failed to approve team record' });
  }
});

// POST /api/team/records/bulk
// Bulk upsert a list of records. Used to migrate any legacy localStorage
// entries to the database the first time the dashboard loads.
// Body: { records: [{ employeeId, monthKey, day, attendance, otFrom, otTo, notes }, ...] }
router.post('/records/bulk', async (req, res) => {
  try {
    const list = Array.isArray(req.body?.records) ? req.body.records : [];
    if (list.length === 0) {
      return res.json({ upserted: 0 });
    }

    const ops = [];
    for (const raw of list) {
      const employeeId = String(raw?.employeeId || '').trim();
      const monthKey = String(raw?.monthKey || '').trim();
      const day = Number(raw?.day);
      if (!employeeId || !MONTH_KEY_RE.test(monthKey)) continue;
      if (!Number.isInteger(day) || day < 1 || day > 31) continue;

      const setDoc = sanitizeRecord(raw);
      ops.push({
        updateOne: {
          filter: { employeeId, monthKey, day },
          update: {
            $set: setDoc,
            $setOnInsert: { employeeId, monthKey, day },
          },
          upsert: true,
        },
      });
    }

    if (ops.length === 0) {
      return res.json({ upserted: 0 });
    }

    const result = await TeamRecord.bulkWrite(ops, { ordered: false });
    return res.json({
      upserted: (result.upsertedCount || 0) + (result.modifiedCount || 0),
    });
  } catch (error) {
    console.error('[TEAM] Bulk upsert failed:', error);
    return res.status(500).json({ message: 'Bulk save failed' });
  }
});

module.exports = router;
