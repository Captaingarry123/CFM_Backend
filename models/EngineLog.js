const mongoose = require('mongoose');

const readingSchema = new mongoose.Schema({
    opening: { type: Number, default: 0 },
    consumed: { type: Number, default: 0 },
    rob: { type: Number, default: 0 }
}, { _id: false });

const lubeReadingSchema = new mongoose.Schema({
    opening: { type: Number, default: 0 },
    consumed: { type: Number, default: 0 },
    added: { type: Number, default: 0 },
    rob: { type: Number, default: 0 }
}, { _id: false });

const wasteReadingSchema = new mongoose.Schema({
    opening: { type: Number, default: 0 },
    generated: { type: Number, default: 0 },
    discharged: { type: Number, default: 0 },
    closing: { type: Number, default: 0 }
}, { _id: false });

const engineLogSchema = new mongoose.Schema({
    vessel: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Vessel',
        required: true
    },
    logDate: {
        type: Date,
        required: true
    },
    // Tab 1 — Main Engine Operations (single-value model)
    runningHours: {
        type: Number,
        required: true
    },
    meTotalRunningHours: {
        type: Number,
        required: true
    },
    oilPressure: {
        type: Number,
        required: true // bar
    },
    exhaustTemp: {
        type: Number,
        required: true // Celsius
    },
    coolingWaterTemp: {
        type: Number,
        required: true // Celsius
    },
    engineRpm: {
        type: Number
    },
    turbochargerRpm: {
        type: Number
    },
    scavengeAirPressure: {
        type: Number
    },
    tab1MainEngine: {
        runningHours: { type: Number, default: 0 },
        meTotalRunningHours: { type: Number, default: 0 },
        oilPressure: { type: Number, default: 0 },
        exhaustTemp: { type: Number, default: 0 },
        coolingWaterTemp: { type: Number, default: 0 },
        engineRpm: { type: Number },
        turbochargerRpm: { type: Number },
        scavengeAirPressure: { type: Number },
        engines: { type: mongoose.Schema.Types.Mixed, default: () => ({}) }
    },
    // Tab 2 — Generators & Boiler (single-value model)
    tab2: {
        generator1: {
            runningHoursToday: { type: Number },
            totalRunningHours: { type: Number }
        },
        generator2: {
            runningHoursToday: { type: Number },
            totalRunningHours: { type: Number }
        },
        generator3: {
            runningHoursToday: { type: Number },
            totalRunningHours: { type: Number }
        },
        boiler: {
            runningHoursToday: { type: Number },
            steamPressure: { type: Number },
            feedWaterTemperature: { type: Number }
        }
    },
    // Tab 3 — Fuel Oil (three-value model)
    tab3FuelOil: {
        hfo: { type: readingSchema, default: () => ({}) },
        mdo: { type: readingSchema, default: () => ({}) },
        vlsfoEnabled: { type: Boolean, default: false },
        vlsfo: { type: readingSchema, default: () => ({}) }
    },
    // Tab 4 — Lube Oil
    tab4LubeOil: {
        meSump: { type: lubeReadingSchema, default: () => ({}) },
        generatorLubeOil: { type: lubeReadingSchema, default: () => ({}) },
        cylinderOilEnabled: { type: Boolean, default: false },
        cylinderOil: { type: readingSchema, default: () => ({}) }
    },
    // Tab 5 — Fresh Water & Boiler Water
    tab5FreshWater: {
        domestic: {
            opening: { type: Number, default: 0 },
            produced: { type: Number, default: 0 },
            consumed: { type: Number, default: 0 },
            rob: { type: Number, default: 0 }
        },
        technical: { type: readingSchema, default: () => ({}) },
        boilerFeed: { type: readingSchema, default: () => ({}) }
    },
    // Tab 6 — Waste & Environmental (reverse model)
    tab6Waste: {
        sludge: { type: wasteReadingSchema, default: () => ({}) },
        bilge: {
            opening: { type: Number, default: 0 },
            accumulated: { type: Number, default: 0 },
            discharged: { type: Number, default: 0 },
            closing: { type: Number, default: 0 },
            owsUsedToday: { type: Boolean, default: false }
        }
    },
    // Tab 7 — Remarks & Sign-off
    tab7Remarks: {
        generalRemarks: { type: String, maxlength: 1000, default: '' },
        weatherSeaState: { type: String, maxlength: 100, default: '' },
        portName: { type: String, maxlength: 100, default: '' },
        inPortToday: { type: Boolean, default: false },
        countersignedBy: { type: String, default: '' }
    },
    // Tab 8 — Voyage Log (deck log)
    tab8VoyageLog: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Tab 9 — Activity Plan (deck log)
    tab9ActivityPlan: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Tab 10 — Drill Records (deck log)
    tab10DrillRecords: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Tab 11 — Position Reports (deck log)
    tab11PositionReports: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Edit request: vessel requests edit → client sees in Downtime and can edit
    editRequested: { type: Boolean, default: false },
    editRequestedAt: { type: Date },
    editRequestedBy: { type: mongoose.Schema.Types.ObjectId },
    editRequestNote: { type: String, maxlength: 500, default: '' },
    // Balance / warning records generated on save
    balanceChecks: [{
        key: { type: String, required: true },
        label: { type: String, required: true },
        formula: { type: String, required: true },
        tolerance: { type: Number, required: true },
        unit: { type: String, required: true },
        expected: { type: Number, required: true },
        actual: { type: Number, required: true },
        difference: { type: Number, required: true },
        mismatch: { type: Boolean, required: true }
    }],
    // Legacy top-level values kept for backward compatibility with existing views/reports
    fuelConsumption: {
        type: Number,
        default: 0 // MT
    },
    lubeOilConsumption: {
        type: Number,
        default: 0 // L
    },
    rpm: {
        type: Number
    },
    notes: {
        type: String,
        maxlength: 1000
    },
    remarks: {
        type: String,
        maxlength: 1000
    },
    enteredBy: {
        type: mongoose.Schema.Types.ObjectId,
        refPath: 'creatorModel',
        required: true
    },
    creatorModel: {
        type: String,
        enum: ['Admin', 'Staff', 'VesselUser'],
        required: true
    },
    alerts: [{
        field: String,
        level: { type: String, enum: ['Warning', 'Critical'] },
        value: Number,
        threshold: Number
    }],
    auditTrail: [{
        changedAt: { type: Date, default: Date.now },
        changedBy: { type: mongoose.Schema.Types.ObjectId },
        changedByModel: { type: String, enum: ['Admin', 'Staff', 'VesselUser'], required: true },
        reason: { type: String, default: 'Post-submission edit' },
        previousValues: { type: mongoose.Schema.Types.Mixed, default: {} }
    }],
    hasBalanceMismatch: {
        type: Boolean,
        default: false
    },
    isLocked: {
        type: Boolean,
        default: true
    },
    lockedAt: {
        type: Date,
        default: Date.now
    },
    submittedAt: {
        type: Date,
        default: Date.now
    }
}, {
    timestamps: true
});

engineLogSchema.pre('save', function setLegacyFields(next) {
    this.tab1MainEngine = this.tab1MainEngine || {};
    this.tab1MainEngine.runningHours = Number(this.tab1MainEngine.runningHours ?? this.runningHours ?? 0);
    this.tab1MainEngine.meTotalRunningHours = Number(this.tab1MainEngine.meTotalRunningHours ?? this.meTotalRunningHours ?? 0);
    this.tab1MainEngine.oilPressure = Number(this.tab1MainEngine.oilPressure ?? this.oilPressure ?? 0);
    this.tab1MainEngine.exhaustTemp = Number(this.tab1MainEngine.exhaustTemp ?? this.exhaustTemp ?? 0);
    this.tab1MainEngine.coolingWaterTemp = Number(this.tab1MainEngine.coolingWaterTemp ?? this.coolingWaterTemp ?? 0);
    this.tab1MainEngine.engineRpm = this.tab1MainEngine.engineRpm ?? this.engineRpm;
    this.tab1MainEngine.turbochargerRpm = this.tab1MainEngine.turbochargerRpm ?? this.turbochargerRpm;
    this.tab1MainEngine.scavengeAirPressure = this.tab1MainEngine.scavengeAirPressure ?? this.scavengeAirPressure;

    this.runningHours = this.tab1MainEngine.runningHours;
    this.meTotalRunningHours = this.tab1MainEngine.meTotalRunningHours;
    this.oilPressure = this.tab1MainEngine.oilPressure;
    this.exhaustTemp = this.tab1MainEngine.exhaustTemp;
    this.coolingWaterTemp = this.tab1MainEngine.coolingWaterTemp;
    this.engineRpm = this.tab1MainEngine.engineRpm;
    this.turbochargerRpm = this.tab1MainEngine.turbochargerRpm;
    this.scavengeAirPressure = this.tab1MainEngine.scavengeAirPressure;

    this.fuelConsumption = Number(this.tab3FuelOil?.hfo?.consumed || 0) + Number(this.tab3FuelOil?.mdo?.consumed || 0) + (this.tab3FuelOil?.vlsfoEnabled ? Number(this.tab3FuelOil?.vlsfo?.consumed || 0) : 0);
    this.lubeOilConsumption = Number(this.tab4LubeOil?.meSump?.consumed || 0) + Number(this.tab4LubeOil?.generatorLubeOil?.consumed || 0) + (this.tab4LubeOil?.cylinderOilEnabled ? Number(this.tab4LubeOil?.cylinderOil?.consumed || 0) : 0);
    this.rpm = this.engineRpm ?? this.rpm;
    this.remarks = this.tab7Remarks?.generalRemarks || this.remarks || '';
    this.notes = this.tab7Remarks?.generalRemarks || this.notes || '';
    next();
});

// Ensure only one log per vessel per date
engineLogSchema.index({ vessel: 1, logDate: 1 }, { unique: true });

module.exports = mongoose.model('EngineLog', engineLogSchema);
