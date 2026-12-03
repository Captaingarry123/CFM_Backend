const mongoose = require('mongoose');

const marpolEntrySchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    entryId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    vessel: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vessel',
      required: true,
      index: true,
    },
    vesselName: {
      type: String,
      default: '',
      trim: true,
    },
    annex: {
      type: String,
      required: true,
      trim: true,
      enum: [
        'Annex I', 'Annex II', 'Annex III', 'Annex IV', 'Annex V', 'Annex VI',
        'Annex I - Oil', 'Annex II - NLS', 'Annex IV - Sewage', 'Annex V - Garbage', 'Annex VI - Air Pollution',
        'Annex I — Prevention of Pollution by Oil',
        'Annex II — Noxious Liquid Substances (NLS)',
        'Annex III — Harmful Packaged Substances',
        'Annex IV — Prevention of Pollution by Sewage',
        'Annex V — Prevention of Pollution by Garbage',
        'Annex VI — Prevention of Air Pollution'
      ],
      default: 'Annex I',
    },
    entryDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    operationCode: {
      type: String,
      default: '',
      trim: true,
    },
    quantity: {
      type: Number,
      default: 0,
    },
    unit: {
      type: String,
      default: 'm3',
      trim: true,
    },
    position: {
      type: String,
      default: '',
      trim: true,
    },
    itemNumber: {
      type: String,
      default: '',
      trim: true,
    },
    recordBook: {
      type: String,
      default: 'Oil Record Book Part I',
      trim: true,
    },
    tankFrom: {
      type: String,
      default: '',
      trim: true,
    },
    tankTo: {
      type: String,
      default: '',
      trim: true,
    },
    retainedOnBoard: {
      type: Number,
      default: 0,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    remarks: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['unsigned', 'draft', 'pending', 'approved', 'completed', 'countersigned'],
      default: 'unsigned',
      index: true,
    },
    // Optional signers for automated crew change cascade if linked/embedded
    onSigners: [
      {
        crew: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew' },
        assignment: { type: mongoose.Schema.Types.ObjectId, ref: 'CrewAssignment' },
        name: { type: String, default: '' },
        rank: { type: String, default: '' },
      },
    ],
    offSigners: [
      {
        crew: { type: mongoose.Schema.Types.ObjectId, ref: 'Crew' },
        assignment: { type: mongoose.Schema.Types.ObjectId, ref: 'CrewAssignment' },
        name: { type: String, default: '' },
        rank: { type: String, default: '' },
      },
    ],
    officerInCharge: {
      type: String,
      default: '',
      trim: true,
    },
    signedBy: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'signedByModel',
      default: null,
    },
    signedByModel: {
      type: String,
      enum: ['Staff', 'VesselUser', 'Admin'],
      default: 'Staff',
    },
    signedByName: {
      type: String,
      default: '',
    },
    signedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'completedByModel',
      default: null,
    },
    completedByModel: {
      type: String,
      enum: ['Staff', 'VesselUser', 'Admin'],
      default: 'VesselUser',
    },
    completedByName: {
      type: String,
      default: '',
    },
    completedAt: {
      type: Date,
      default: null,
    },
    countersigned: {
      type: Boolean,
      default: false,
    },
    countersignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    countersignedByName: {
      type: String,
      default: '',
    },
    countersignedAt: {
      type: Date,
      default: null,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'createdByModel',
      default: null,
    },
    createdByModel: {
      type: String,
      enum: ['Staff', 'VesselUser', 'Admin'],
      default: 'Staff',
    },
    createdByName: {
      type: String,
      default: '',
    },
    createdByRole: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

marpolEntrySchema.index({ client: 1, entryId: 1 }, { unique: true });
marpolEntrySchema.index({ client: 1, vessel: 1, status: 1 });
marpolEntrySchema.index({ client: 1, entryDate: -1 });

module.exports = mongoose.model('MarpolEntry', marpolEntrySchema);
