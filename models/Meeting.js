const mongoose = require('mongoose');

const REVIEW_PERIODS = ['Q2 2026', 'Q3 2026', 'Q4 2026', 'Annual 2026'];

const DPA_LOCATIONS = ['Head Office', 'Virtual / Teams', 'External Venue'];

const EXTRA_LOCATIONS = [
  'Microsoft Teams',
  'Zoom',
  'Conference Room A',
  'Conference Room B',
  'Board Room',
  'Phone',
];

const LOCATIONS = [...DPA_LOCATIONS, ...EXTRA_LOCATIONS];

const CHAIRED_BY = ['MD Director', 'DPA', 'Safety Manager'];

const DPA_ATTENDEES = [
  'DPA',
  'MD Director',
  'Safety Manager',
  'QHSE Manager',
  'Fleet Director',
  'HR Director',
  'Technical Manager',
  'External Auditor',
];

const MEETING_TYPES = [
  'Regular Review',
  'Operations',
  'Safety',
  'HR/Contracts',
  'Management',
  'Executive',
  'Emergency',
  'Training',
  'Audit',
];

const PRIORITIES = ['Normal', 'High', 'Urgent'];

const DURATIONS = ['30 min', '1 hour', '1.5 hours', '2 hours', 'Half day', 'Full day'];

const RECURRING = ['No', 'Daily', 'Weekly', 'Bi-weekly', 'Monthly', 'Quarterly'];

const MEETING_STATUSES = ['scheduled', 'completed', 'closed'];

const ACTION_STATUSES = ['In Progress', 'Started', 'Completed'];

const actionItemSchema = new mongoose.Schema(
  {
    ref: { type: String, trim: true, default: '' },
    title: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    owner: { type: String, trim: true, default: '' },
    dueDate: { type: Date, default: null },
    priority: { type: String, enum: PRIORITIES, default: 'Normal' },
    status: { type: String, enum: ACTION_STATUSES, default: 'In Progress' },
  },
  { _id: false }
);

const meetingSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    referenceCode: { type: String, trim: true, default: '' },
    title: { type: String, trim: true, required: true },
    reviewPeriod: { type: String, trim: true, default: '' },
    date: { type: Date, required: true },
    time: { type: String, trim: true, default: '' },
    location: { type: String, trim: true, default: '' },
    chairedBy: { type: String, trim: true, default: '' },
    attendees: { type: [String], default: [] },
    invitedRoles: { type: [String], default: [] },
    agenda: { type: String, trim: true, default: '' },
    minutes: { type: String, trim: true, default: '' },
    decisions: { type: String, trim: true, default: '' },
    additionalNotes: { type: String, trim: true, default: '' },
    actionItems: { type: [actionItemSchema], default: [] },
    meetingType: { type: String, trim: true, default: 'Management' },
    priority: { type: String, trim: true, default: 'Normal' },
    duration: { type: String, trim: true, default: '' },
    recurring: { type: String, trim: true, default: 'No' },
    preMeetingMaterials: { type: String, trim: true, default: '' },
    vessel: { type: mongoose.Schema.Types.ObjectId, ref: 'Vessel' },
    vesselName: { type: String, trim: true, default: 'Fleet' },
    businessKey: { type: String, trim: true, default: '' },
    idempotencyKey: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: MEETING_STATUSES,
      default: 'scheduled',
      index: true,
    },
    verified: { type: Boolean, default: false },
    minutesPublished: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Staff' },
    createdByName: { type: String, trim: true, default: '' },
    history: [{
      action: { type: String, trim: true, default: '' },
      notes: { type: String, trim: true, default: '' },
      actedByName: { type: String, trim: true, default: '' },
      actedByRole: { type: String, trim: true, default: '' },
      createdAt: { type: Date, default: Date.now },
    }],
  },
  { timestamps: true }
);

meetingSchema.index({ client: 1, status: 1, createdAt: -1 });
meetingSchema.index({ client: 1, referenceCode: 1 }, { unique: true });
meetingSchema.index(
  { client: 1, businessKey: 1 },
  { unique: true, partialFilterExpression: { status: 'scheduled', businessKey: { $gt: '' } } }
);
meetingSchema.index(
  { client: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

const Meeting = mongoose.model('Meeting', meetingSchema);

module.exports = Meeting;
module.exports.REVIEW_PERIODS = REVIEW_PERIODS;
module.exports.DPA_LOCATIONS = DPA_LOCATIONS;
module.exports.EXTRA_LOCATIONS = EXTRA_LOCATIONS;
module.exports.LOCATIONS = LOCATIONS;
module.exports.CHAIRED_BY = CHAIRED_BY;
module.exports.DPA_ATTENDEES = DPA_ATTENDEES;
module.exports.MEETING_TYPES = MEETING_TYPES;
module.exports.PRIORITIES = PRIORITIES;
module.exports.DURATIONS = DURATIONS;
module.exports.RECURRING = RECURRING;
module.exports.MEETING_STATUSES = MEETING_STATUSES;
module.exports.ACTION_STATUSES = ACTION_STATUSES;
