/**
 * Starter risk register and indicators, loaded once per client by R1 (POST
 * /api/v2/risk/register/load-starter) and then owned and edited by the client.
 *
 * Source: the approved Risk & Compliance prototype (R01-R16, K01-K29) and the brief
 * of 24 Dec 2026 (R17, R18, K30-K44). Entries from the brief, and K29 whose limits the
 * brief changed, are "proposed": they count only after R1 approves them, because the
 * brief says their limits need the Risk & Compliance Manager's sign-off.
 * ownerRole null means the role does not exist yet (Logistics Manager); R1 sets it.
 */
export interface StarterRisk {
  code: string; title: string; category: string; cause: string; consequence: string;
  ownerRole: string | null; inherent: number[]; controls: string; residual: number[]; status: 'approved' | 'proposed';
}
export interface StarterIndicator {
  code: string; riskCode: string; name: string; source: string; unit: string;
  amber: number | null; red: number; worseWhen: 'higher' | 'lower'; status: 'approved' | 'proposed';
}

export const STARTER: { risks: StarterRisk[]; indicators: StarterIndicator[] } = {
  "risks": [
    {
      "code": "R01",
      "title": "Vessel operates without critical spares",
      "category": "Operations",
      "cause": "Late requisitions, slow approvals, vendor or logistics delays",
      "consequence": "Off-hire, breakdown, PSC detention, safety incident",
      "ownerRole": "purchasing-manager",
      "inherent": [
        4,
        5
      ],
      "controls": "Requisition SLAs; urgent route; hub stock; expediting by Purchase Assistant",
      "residual": [
        3,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R02",
      "title": "Vessel OPEX budget overrun",
      "category": "Financial",
      "cause": "Unplanned repairs, price increases, no budget check before PO",
      "consequence": "Owner dispute, cash-flow pressure, management fee at risk",
      "ownerRole": "purchasing-manager",
      "inherent": [
        4,
        4
      ],
      "controls": "Budget check at approval; over-budget → Technical; analyst alerts at 80%",
      "residual": [
        3,
        3
      ],
      "status": "approved"
    },
    {
      "code": "R03",
      "title": "Paying more than necessary",
      "category": "Financial",
      "cause": "Off-contract buying, single quotes, urgent air freight",
      "consequence": "Margin loss, audit findings",
      "ownerRole": "purchasing-manager",
      "inherent": [
        4,
        3
      ],
      "controls": "3 quotes rule; frameworks; price queries > 10%; freight approval > $2,500",
      "residual": [
        3,
        2
      ],
      "status": "approved"
    },
    {
      "code": "R04",
      "title": "Over-dependence on few suppliers",
      "category": "Supplier",
      "cause": "Spend concentrated on one vendor; single-source items",
      "consequence": "Supply failure, weak negotiating position",
      "ownerRole": "vendor-manager",
      "inherent": [
        3,
        4
      ],
      "controls": "Vendor evaluation; dual sourcing for critical items",
      "residual": [
        2,
        3
      ],
      "status": "approved"
    },
    {
      "code": "R05",
      "title": "Stock loss and write-off at hubs",
      "category": "Financial",
      "cause": "Poor storage, expiry, counting errors, theft",
      "consequence": "Direct loss, spares not available when needed",
      "ownerRole": "warehouse-manager",
      "inherent": [
        3,
        3
      ],
      "controls": "Blind cycle counts; write-off approval ladder; quarantine",
      "residual": [
        2,
        3
      ],
      "status": "approved"
    },
    {
      "code": "R06",
      "title": "Supplier not compliant (KYC, insurance, sanctions)",
      "category": "Compliance",
      "cause": "Certificates expire, sanctioned or suspended vendor used",
      "consequence": "Legal / sanctions exposure, uninsured loss",
      "ownerRole": "vendor-manager",
      "inherent": [
        3,
        5
      ],
      "controls": "KYC renewal; portal document verification; suspended vendors blocked from RFQs",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R07",
      "title": "Procurement fraud",
      "category": "Fraud",
      "cause": "Fake invoices, bank-detail change fraud, buying without PO",
      "consequence": "Direct financial loss, reputational damage",
      "ownerRole": "accounts-payable",
      "inherent": [
        2,
        5
      ],
      "controls": "3-way match; duplicate block; bank change call-back; no PO no pay",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R08",
      "title": "Invoice errors and late supplier payment",
      "category": "Financial",
      "cause": "Price/quantity mismatches, slow dispute settlement",
      "consequence": "Supplier relationship damage, late fees, credit hold",
      "ownerRole": "accounts-payable",
      "inherent": [
        3,
        3
      ],
      "controls": "±2% tolerance; dispute workflow; payment runs",
      "residual": [
        2,
        2
      ],
      "status": "approved"
    },
    {
      "code": "R09",
      "title": "Process breakdown and bottlenecks",
      "category": "Operations",
      "cause": "Overloaded staff, missed SLAs, escalations not resolved",
      "consequence": "Delays across the chain, errors",
      "ownerRole": "purchasing-manager",
      "inherent": [
        3,
        3
      ],
      "controls": "SLA tracking; escalation ladder; Director workload view",
      "residual": [
        2,
        3
      ],
      "status": "approved"
    },
    {
      "code": "R10",
      "title": "Safety-critical spares not available",
      "category": "Safety",
      "cause": "Strategic hub stock below minimum",
      "consequence": "Delay restoring safety equipment, detention",
      "ownerRole": "inventory-controller",
      "inherent": [
        2,
        5
      ],
      "controls": "Strategic min/max; alerts to Category Manager",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R11",
      "title": "Personal injury / safety incident on board",
      "category": "Safety",
      "cause": "Unsafe acts, missed drills, weak reporting culture",
      "consequence": "Injury, fatality, claims, detention",
      "ownerRole": "dpa",
      "inherent": [
        3,
        5
      ],
      "controls": "SMS, risk assessments, permits, drills, near-miss reporting",
      "residual": [
        2,
        5
      ],
      "status": "approved"
    },
    {
      "code": "R12",
      "title": "ISM / ISO non-compliance",
      "category": "Compliance",
      "cause": "NCRs and corrective actions overdue, audit findings open",
      "consequence": "Loss of DOC/SMC, client audit failure",
      "ownerRole": "dpa",
      "inherent": [
        3,
        4
      ],
      "controls": "Internal audits; CAPA tracking; management review",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R13",
      "title": "Port State Control detention",
      "category": "Compliance",
      "cause": "Deficiencies, expired certificates, poor maintenance",
      "consequence": "Detention cost, blacklisting, charter loss",
      "ownerRole": "dpa",
      "inherent": [
        3,
        5
      ],
      "controls": "Pre-arrival PSC checklists; inspections",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R14",
      "title": "Failed vetting / loss of charter",
      "category": "Commercial",
      "cause": "SIRE / CDI findings open",
      "consequence": "Off-hire, loss of employment for the vessel",
      "ownerRole": "dpa",
      "inherent": [
        3,
        4
      ],
      "controls": "Vetting preparation; observation close-out",
      "residual": [
        2,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R15",
      "title": "Environmental / emissions non-compliance",
      "category": "Environment",
      "cause": "Late or wrong IMO DCS / CII / EU ETS reporting, MARPOL record errors",
      "consequence": "Fines, ETS penalties, reputational damage",
      "ownerRole": "dpa",
      "inherent": [
        2,
        4
      ],
      "controls": "Monthly emissions reporting; record book reviews",
      "residual": [
        2,
        3
      ],
      "status": "approved"
    },
    {
      "code": "R16",
      "title": "Crew competency and certification gaps",
      "category": "People",
      "cause": "Expired certificates, wrong STCW endorsements, fatigue",
      "consequence": "Detention, incidents, MLC breaches",
      "ownerRole": "crewing-manager",
      "inherent": [
        3,
        5
      ],
      "controls": "Crewing certificate tracking (Crewing portals)",
      "residual": [
        3,
        4
      ],
      "status": "approved"
    },
    {
      "code": "R17",
      "title": "Sanctions breach through voyages, cargo or counterparties",
      "category": "Compliance",
      "cause": "Unscreened charterers, port agents, STS or bunker counterparties; calls in sanctioned areas",
      "consequence": "Fines, loss of insurance and banking, criminal liability",
      "ownerRole": "ops-manager",
      "inherent": [
        3,
        5
      ],
      "controls": "Counterparty screening before fixture or nomination; Compliance clearance for high-risk port calls",
      "residual": [
        2,
        5
      ],
      "status": "proposed"
    },
    {
      "code": "R18",
      "title": "Commercial claims and off-hire",
      "category": "Commercial",
      "cause": "Breakdowns, detentions, demurrage, cargo and bunker quality disputes",
      "consequence": "Lost hire, claim payments, charterer dissatisfaction",
      "ownerRole": "ops-manager",
      "inherent": [
        3,
        4
      ],
      "controls": "Maintenance planning; claims handling; off-hire recording",
      "residual": [
        3,
        3
      ],
      "status": "proposed"
    }
  ],
  "indicators": [
    {
      "code": "K01",
      "riskCode": "R01",
      "name": "Requisitions late vs required-on-board date",
      "source": "Purchasing",
      "unit": "",
      "amber": 2,
      "red": 5,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K02",
      "riskCode": "R01",
      "name": "Urgent / critical share of open requisitions",
      "source": "Purchasing",
      "unit": "%",
      "amber": 25,
      "red": 40,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K03",
      "riskCode": "R09",
      "name": "Approvals past SLA (Technical + purchase approval)",
      "source": "Purchasing",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K04",
      "riskCode": "R01",
      "name": "Goods held in quarantine at hubs",
      "source": "Warehouse",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K05",
      "riskCode": "R01",
      "name": "On-time delivery to vessel",
      "source": "Logistics",
      "unit": "%",
      "amber": 90,
      "red": 80,
      "worseWhen": "lower",
      "status": "approved"
    },
    {
      "code": "K06",
      "riskCode": "R02",
      "name": "Vessel budget lines 90% or more used",
      "source": "Analysis",
      "unit": "",
      "amber": 5,
      "red": 15,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K07",
      "riskCode": "R03",
      "name": "PO lines more than 10% above catalogue price",
      "source": "Analysis",
      "unit": "",
      "amber": 2,
      "red": 5,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K08",
      "riskCode": "R03",
      "name": "Freight cost as % of goods value",
      "source": "Logistics",
      "unit": "%",
      "amber": 8,
      "red": 12,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K09",
      "riskCode": "R04",
      "name": "POs placed with fewer than 3 quotes",
      "source": "Purchasing",
      "unit": "%",
      "amber": 20,
      "red": 35,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K10",
      "riskCode": "R04",
      "name": "Largest vendor share of spend",
      "source": "Purchasing",
      "unit": "%",
      "amber": 25,
      "red": 40,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K11",
      "riskCode": "R06",
      "name": "Vendors with licence / insurance expired or due in 30 days",
      "source": "Vendors",
      "unit": "",
      "amber": 2,
      "red": 5,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K12",
      "riskCode": "R06",
      "name": "Open POs with suspended / blacklisted vendors",
      "source": "Vendors",
      "unit": "",
      "amber": 1,
      "red": 2,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K13",
      "riskCode": "R07",
      "name": "Invoices received without a PO",
      "source": "Invoicing",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K14",
      "riskCode": "R07",
      "name": "Vendor bank-detail changes uploaded",
      "source": "Supplier Portal",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K15",
      "riskCode": "R08",
      "name": "Invoice disputes open",
      "source": "Invoicing",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K16",
      "riskCode": "R08",
      "name": "Supplier payments overdue",
      "source": "Invoicing",
      "unit": "$",
      "amber": 1,
      "red": 20000,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K17",
      "riskCode": "R05",
      "name": "Stock written off (value)",
      "source": "Warehouse",
      "unit": "$",
      "amber": 5000,
      "red": 20000,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K18",
      "riskCode": "R05",
      "name": "Stock count accuracy",
      "source": "Warehouse",
      "unit": "%",
      "amber": 95,
      "red": 90,
      "worseWhen": "lower",
      "status": "approved"
    },
    {
      "code": "K19",
      "riskCode": "R10",
      "name": "Strategic (safety) stock lines below minimum",
      "source": "Warehouse",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K20",
      "riskCode": "R09",
      "name": "Escalations open (Purchasing & Warehouse)",
      "source": "All",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K21",
      "riskCode": "R11",
      "name": "Incidents open",
      "source": "QHSE",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K22",
      "riskCode": "R11",
      "name": "Near-miss reports (reporting culture — fewer is worse)",
      "source": "QHSE",
      "unit": "",
      "amber": 3,
      "red": 1,
      "worseWhen": "lower",
      "status": "approved"
    },
    {
      "code": "K23",
      "riskCode": "R12",
      "name": "NCRs and corrective actions open",
      "source": "QHSE",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K24",
      "riskCode": "R13",
      "name": "Port State Control inspections open",
      "source": "QHSE",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K25",
      "riskCode": "R14",
      "name": "Vetting inspections with open findings",
      "source": "QHSE",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K26",
      "riskCode": "R11",
      "name": "Drills open / not yet completed",
      "source": "QHSE",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K27",
      "riskCode": "R15",
      "name": "Emissions reports open (DCS / CII / EU ETS)",
      "source": "QHSE",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K28",
      "riskCode": "R11",
      "name": "Shipboard risk assessments awaiting approval",
      "source": "QHSE",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "approved"
    },
    {
      "code": "K29",
      "riskCode": "R16",
      "name": "Crew certificates expiring within 30 days",
      "source": "Crewing",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K30",
      "riskCode": "R16",
      "name": "Crew on board with an expired certificate",
      "source": "Crewing",
      "unit": "",
      "amber": null,
      "red": 1,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K31",
      "riskCode": "R16",
      "name": "Hours-of-rest breaches, last 30 days",
      "source": "Crewing",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K32",
      "riskCode": "R16",
      "name": "Crew past the maximum contract length (MLC 11 months)",
      "source": "Crewing",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K33",
      "riskCode": "R06",
      "name": "Manning agents with licence expired or screening overdue",
      "source": "Crewing",
      "unit": "",
      "amber": 1,
      "red": 2,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K34",
      "riskCode": "R07",
      "name": "Crew bank / allotment changes waiting for call-back",
      "source": "Crewing",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K35",
      "riskCode": "R01",
      "name": "Critical PMS jobs overdue",
      "source": "Technical",
      "unit": "",
      "amber": 3,
      "red": 6,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K36",
      "riskCode": "R01",
      "name": "Open defects on critical equipment",
      "source": "Technical",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K37",
      "riskCode": "R13",
      "name": "Statutory / class certificates expiring within 30 days",
      "source": "Technical",
      "unit": "",
      "amber": 1,
      "red": 3,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K38",
      "riskCode": "R13",
      "name": "Conditions of class past due",
      "source": "Technical",
      "unit": "",
      "amber": 1,
      "red": 2,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K39",
      "riskCode": "R02",
      "name": "Supplementary budget requests open",
      "source": "Technical",
      "unit": "",
      "amber": 2,
      "red": 4,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K40",
      "riskCode": "R01",
      "name": "Off-hire hours this month",
      "source": "Operations",
      "unit": "h",
      "amber": 12,
      "red": 24,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K41",
      "riskCode": "R17",
      "name": "Counterparties used without valid screening",
      "source": "Operations",
      "unit": "",
      "amber": null,
      "red": 1,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K42",
      "riskCode": "R17",
      "name": "Port calls in sanctioned / high-risk areas without Compliance clearance",
      "source": "Operations",
      "unit": "",
      "amber": null,
      "red": 1,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K43",
      "riskCode": "R15",
      "name": "Vessels with CII rating D or E",
      "source": "Operations",
      "unit": "",
      "amber": 1,
      "red": 2,
      "worseWhen": "higher",
      "status": "proposed"
    },
    {
      "code": "K44",
      "riskCode": "R18",
      "name": "Open claims value",
      "source": "Operations",
      "unit": "$",
      "amber": 50000,
      "red": 150000,
      "worseWhen": "higher",
      "status": "proposed"
    }
  ]
};
