const mongoose = require('mongoose');

const dailyCrewListSchema = new mongoose.Schema({
  vessel: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vessel',
    required: true
  },
  date: {
    type: Date,
    required: true
  },
  // IMO FAL Form 5 - Vessel Information Section
  formType: {
    type: String,
    enum: ['Arrival', 'Departure'],
    default: 'Arrival'
  },
  pageNumber: {
    type: Number,
    default: 1
  },
  vesselInfo: {
    name: { type: String, trim: true }, // 1.1 Name of ship
    imoNumber: { type: String, trim: true }, // 1.2 IMO number
    callSign: { type: String, trim: true }, // 1.3 Call sign
    voyageNumber: { type: String, trim: true }, // 1.4 Voyage number
    portOfArrivalDeparture: { type: String, trim: true }, // 2. Port of arrival/departure
    dateOfArrivalDeparture: { type: Date }, // 3. Date of arrival/departure
    flagState: { type: String, trim: true }, // 4. Flag State of ship
    lastPortOfCall: { type: String, trim: true } // 5. Last port of call
  },
  crewList: [{
    crew: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Crew',
      required: false // Optional for manually added crew members
    },
    // IMO FAL Form 5 - Crew Member Details
    sequenceNumber: { type: Number }, // 6. No.
    familyName: { type: String, trim: true }, // 7. Family name
    givenNames: { type: String, trim: true }, // 8. Given names
    rankOrRating: { type: String, trim: true }, // 9. Rank or rating
    nationality: { type: String, trim: true }, // 10. Nationality
    dateOfBirth: { type: Date }, // 11. Date of birth
    placeOfBirth: { type: String, trim: true }, // 12. Place of birth
    gender: { 
      type: String, 
      enum: ['Male', 'Female', 'Other'],
      trim: true,
      default: undefined
    }, // 13. Gender (optional)
    identityDocument: {
      nature: { type: String, trim: true }, // 14. Nature of identity document (Passport, Seaman Book, etc.)
      number: { type: String, trim: true }, // 15. Number of identity document
      issuingState: { type: String, trim: true }, // 16. Issuing State of identity document
      expiryDate: { type: Date } // 17. Expiry date of identity document
    },
    // Additional fields (for internal use)
    onboardStatus: {
      type: String,
      enum: ['Onboard', 'On Leave', 'Signing Off', 'Signing On'],
      default: 'Onboard'
    },
    signingOnDate: {
      type: Date
    },
    signingOffDate: {
      type: Date
    },
    workingHours: {
      type: Number,
      min: 0,
      max: 24
    },
    remarks: {
      type: String,
      trim: true
    }
  }],
  masterSignOff: {
    signed: { type: Boolean, default: false },
    signedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VesselUser'
    },
    signedAt: { type: Date }
  },
  isLocked: { type: Boolean, default: false },
  lockedAt: { type: Date },
  submittedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'VesselUser',
    required: true
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Update updatedAt on save
dailyCrewListSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Index for better query performance
dailyCrewListSchema.index({ vessel: 1, date: 1 });
dailyCrewListSchema.index({ isLocked: 1 });

module.exports = mongoose.model('DailyCrewList', dailyCrewListSchema);
