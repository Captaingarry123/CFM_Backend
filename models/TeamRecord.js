const mongoose = require('mongoose');

// One document per (employeeId, monthKey, day) tuple. Stores the attendance,
// overtime times and notes captured by the simple Team Portal.
//
// `monthKey` is a string in the form "YYYY-MM" so the frontend can keep using
// the same month-based shape it already builds for localStorage.
const teamRecordSchema = new mongoose.Schema(
  {
    employeeId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    monthKey: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{4}-\d{2}$/,
    },
    day: {
      type: Number,
      required: true,
      min: 1,
      max: 31,
    },
    attendance: {
      type: String,
      enum: ['present', 'absent', 'holiday', 'overtime', ''],
      default: '',
    },
    otFrom: {
      type: String,
      default: '',
      trim: true,
    },
    otTo: {
      type: String,
      default: '',
      trim: true,
    },
    notes: {
      type: String,
      default: '',
    },
    // Approval workflow:
    //   draft     — team member is still editing (default)
    //   pending   — team member submitted; awaiting admin review
    //   approved  — admin approved the day's entry
    status: {
      type: String,
      enum: ['draft', 'pending', 'approved'],
      default: 'draft',
      index: true,
    },
    submittedAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Each (employee, month, day) is unique so writes upsert cleanly.
teamRecordSchema.index(
  { employeeId: 1, monthKey: 1, day: 1 },
  { unique: true }
);

// Helpful for monthly fetches.
teamRecordSchema.index({ monthKey: 1 });

module.exports = mongoose.model('TeamRecord', teamRecordSchema);
