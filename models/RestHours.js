const mongoose = require('mongoose');

/**
 * STEP 11 — STCW / MLC / Flag / PSC Compliance
 *
 * Rest-hour records (MLC 2006). Compliance GET /api/compliance
 * aggregates Certificate + Assignment + RestHours — not isolated dummy data.
 */

const REST_HOUR_STATUSES = ['compliant', 'warning', 'non_compliant', 'submitted', 'unknown'];

const restHoursSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      default: null,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      default: null,
    },
    crewName: { type: String, trim: true, default: '' },
    rank: { type: String, trim: true, default: '' },
    vesselName: { type: String, trim: true, default: '' },
    periodStart: { type: Date, default: null },
    periodEnd: { type: Date, default: null },
    hoursWorked: { type: Number, default: null },
    hoursRest: { type: Number, default: null },
    status: {
      type: String,
      enum: REST_HOUR_STATUSES,
      default: 'unknown',
      index: true,
    },
    notes: { type: String, trim: true, default: '' },
    source: {
      type: String,
      enum: ['resthours', 'timesheet'],
      default: 'resthours',
    },
  },
  { timestamps: true, collection: 'resthours' }
);

restHoursSchema.index({ client: 1, updatedAt: -1 });
restHoursSchema.index({ client: 1, status: 1 });

restHoursSchema.post('save', function onRestHoursSaved() {
  const { publishComplianceChange } = require('../services/complianceService');
  publishComplianceChange(this.client, {
    source: 'resthours',
    vesselId: this.vessel,
    crewMemberId: this.crew,
  }).catch(() => {});
});

module.exports = mongoose.model('RestHours', restHoursSchema);
module.exports.REST_HOUR_STATUSES = REST_HOUR_STATUSES;
