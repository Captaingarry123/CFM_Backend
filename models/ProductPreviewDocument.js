const mongoose = require('mongoose');

const productPreviewDocumentSchema = new mongoose.Schema(
  {
    rank: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    fileName: { type: String, required: true, trim: true },
    fileUrl: { type: String, required: true, trim: true },
    mimeType: { type: String, default: 'application/pdf', trim: true },
    size: { type: Number, required: true, min: 0 },
    s3Key: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    uploadedByName: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ProductPreviewDocument', productPreviewDocumentSchema);
