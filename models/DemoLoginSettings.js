const mongoose = require('mongoose');

const demoLoginSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true, index: true },
    enabled: { type: Boolean, default: false },
    updatedByName: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('DemoLoginSettings', demoLoginSettingsSchema);
