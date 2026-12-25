# Forms hub

Every form a ship manager uses, per department, filled and saved any time. Each
saved form is a record with a reference number, a review chain and one history
thread from opening to closing that prints on A4 and can be forwarded.

Plan and starter catalogue: https://claude.ai/artifact/41eCQj9rSwN8kXa7XRjPAv

## Why it is built this way

- **Each client's own forms.** Most forms come from the client's ISM Safety
  Management System, which differs per company. They are collected at
  onboarding and entered as templates; the built-in starter library
  (`starter-library.ts`) covers the common ones so the hub works on day one.
- **Templates are versioned.** SMS forms are controlled documents (ISM Code 11).
  Changing a form makes a new version with a reason and an approver. A record
  keeps the version it was filled on, so it always prints as it was.
- **Vessel forms are filled on board only.** Office roles review them; they
  cannot start them. This replaces office portals that let staff fill ship
  reports in the ship's name.
- **MARPOL record books are not kept here as the official book.** MEPC.312(74)
  requires flag approval for electronic record books. The hub holds supporting
  records such as the garbage handover receipt.

## Incidents: one register, each incident once

`incident-report` (filled on board) and `incident-report-office` (QHSE Manager,
Vetting, PSC and Environment) are one register. The rules are in `incidents.ts`.
Submitting either compares it with the reports on the same vessel within 24 hours:

- 409 `possible_duplicate` with `details.matches`: ask the author. To go on, submit
  again with `differentFrom: { recordIds, reason }`. The reason goes in the history
  and nobody is asked about that pair again.
- 409 `incident_already_reported`: same form, vessel, type and minute. There is no
  way past it; the author comments on the existing report instead.

The office report goes to the Safety Manager and then the DPA, who can read it from
the moment it is sent. A shore position nobody holds is passed over, and the history
says so. The offline outbox must keep a report refused with `possible_duplicate` and
put the question to its author; it must never drop it.

## Safety circulars: approved ashore, signed on board

`safety-circular` is an office form. When its last approver closes it, it goes to the
vessel it names or, without one, to every active vessel (`circulars.ts`, table
`circular_receipts`). Everyone on board can then read it, without the office's comments.
It waits in the Master's Live Inbox until `POST /records/:id/acknowledge`. The office
sees in `receipts` which ships have signed. Cancelling a sent circular withdraws it.

`drill-observed-office` and `inspection-record` are plain office forms; answers that
contradict each other are refused (`office-forms.ts`).

## Ship and technical forms

`starter-ship-forms.ts` holds the ship's daily forms (permits, noon reports, work orders,
requisitions, crew and galley), `starter-technical-forms.ts` the technical office's.
Answers that contradict each other are refused in `ship-forms.ts`. `starter-safety-forms.ts`
holds the ship's safety and compliance records.

`rest-hours` is one week of one person. `rest-hours.ts` checks any 24 hours and any 7 days,
with the week before when it was sent. A week below the minimum needs a reason, and the
history tells the Master which rule was not met.

`muster-list` and the two `watch-schedule` forms are lists the ship posts (`posted-lists.ts`).
Once the Master accepts one, everyone on board can read it. A schedule that leaves too little
rest is refused, because it is a plan and not a record of what happened.

`voyage-forms.ts` holds the voyage plan, the checks before arrival and departure, the arrival and
departure reports, the statement of facts, the cargo plan and the cargo watch log. A plan that
breaks its own limits (under-keel clearance, GM, bending moment, draft at the berth) is refused.
The Second and Third Officer read the plans once accepted and the other records once sent.

`standing-orders` and `night-orders` (`orders.ts`) go out when the Master sends them. Each officer of the watch
signs them as read; the signature is an `acknowledged` line in the history. Only the newest orders wait in the inbox.

`ship-operations-forms.ts` holds stability, ballast water, dangerous goods, mooring, anchoring, bunkers, tank
soundings and condition readings. `ballast-water-entry` is a copy, like the oil record entry.

`ship-certificate` (`ship-certificates.ts`) is one record for each new, endorsed or extended certificate, with its scan.
`GET /ship-certificates` gives the newest record of each, which is the list of what the ship holds. One that ends, or whose
survey window closes, within 90 days is in the Live Inbox of the Master, Chief Officer and Technical Superintendent until the
ship sends the renewed or endorsed one.

`stock-*` (`stock-counts.ts`) is one count of one store. The newest accepted count is what is on board; whoever counts
a store reads the counts before theirs. A table holds at most 200 lines, so this is not a full spare parts system.

`psc-readiness`, `vetting-readiness` and `inspection-on-board` (`inspection-forms.ts`): every check answered No needs an
open point with a person. One visit is recorded once: the office form is refused when the ship already sent the same inspection.

`equipment-checks.ts` holds one list for each group of equipment (`equipment-*`) and the calibration register, and
`bridge-forms.ts` compass errors, chart corrections, publications, weather observations and heavy weather reports. The
newest accepted equipment check, chart correction and publications list is what is true now. Weather observations are read by everyone on board. There is no forecast: the server has no source for one.

`machinery-forms.ts` holds what the engineers and the ETO measure and test, and the daily reports. The limits are typed
with the readings, because they come from the maker's manual: the server compares, it does not know them. Readings of a
watch have no review; a value outside its limits needs a remark.

`living-forms.ts` holds the menu and meals, cabins, inspections of the accommodation, welfare, the documents of the crew
and the work plan of the day. Who is on board is not a form: `GET /api/v2/crew/on-board` reads the sign-ons of Crewing.

`monthly-reports.ts` holds the monthly reports. A month is reported once. The server counts the drills, incidents, defects
and permits the ship sent in that month and writes the numbers in the history of the report.

`oil-record-entry` and `log-entry` are copies. Each asks whether the official book on
board is written, because the book itself needs flag approval to be electronic.

An appraisal or a complaint is about a person, and a security log is confidential: on board only its author, the Master and
the rank it waits on can open it (`CONFIDENTIAL` in `access.ts`).

A client that installed the library earlier gets the new forms by running the install again. A form that
DexCentral improved since then gets a new version, unless the client ever changed it: their wording is
part of their SMS.

A `file` question takes uploaded files. Sending the form ties them to the record (`attachFiles`), so
whoever may read the record may open them.

## Tables (migration `100_forms.sql`)

| Table | Holds |
|---|---|
| `form_templates` | The client's catalogue: department, vessel or office side, category, code (the TYPE in reference numbers), title, legal basis |
| `form_template_versions` | Fields, who may fill, review chain. Never changed once written |
| `form_records` | Each saved form: values, status, which role it waits on |
| `form_record_events` | The history thread: created, submitted, accepted, returned, closed, commented, forwarded, raised, voided, sent, acknowledged. Append-only |
| `form_record_participants` | People a record was forwarded to |

## Routes

| Method | Path | Who |
|---|---|---|
| GET | /api/v2/forms/templates[?side&departmentCode&category&startable=true&search] | signed in |
| GET | /api/v2/forms/templates/:id, /:id/versions | signed in |
| POST | /api/v2/forms/templates | DPA, QHSE manager, client admin |
| POST | /api/v2/forms/templates/:id/versions | same, with a reason |
| PATCH | /api/v2/forms/templates/:id | same, with a reason (rename, retire) |
| GET, POST | /api/v2/forms/starter-library, /install | read: signed in; install: as above |
| GET | /api/v2/forms/records[?side&departmentCode&category&templateId&status&vesselId&from&to&search&waitingOnMe&mine&involvesMe&open&starterKeys&sent] | what the user may see |
| GET | /api/v2/forms/ship-certificates[?vesselId] | the newest record of each certificate the user may see |
| POST | /api/v2/forms/records | roles in the version's `filledBy` |
| PATCH | /api/v2/forms/records/:id | author, draft or returned |
| POST | /api/v2/forms/records/:id/submit | author |
| POST | /api/v2/forms/records/:id/accept, /return | the role it waits on |
| POST | /api/v2/forms/records/:id/forward, /comments | anyone who can see it |
| POST | /api/v2/forms/records/:id/acknowledge | Master, a circular sent to their ship |
| POST | /api/v2/forms/records/:id/void | author (unsent), DPA, QHSE manager, admin |
| GET | /api/v2/forms/records/:id | record, its form layout, history, records raised from it |

Who sees which record is written out at the top of `access.ts`.

## Depends on

- Core: identity, `visibleVesselIds`, `nextReference`, `recordAudit`.
- Shipboard users' vessel comes from `app_visible_vessel_ids` today; it will come
  from their crew contract when the crew module lands.
- Threads, work items and approvals (January) attach by
  `entityType = 'form_record'`.

## Test

`npm test` runs `test/*forms.test.ts` and `test/incidents.test.ts` against a real PostgreSQL.

## Filled in offline on board

Ships fill in forms on enrolled computers without a connection; the device outbox
sends the writes when the ship is back online. The forms side of that contract:

- **Create** accepts `id` (UUID v4) made on the device. Sending the same create
  again returns 200 with the record already made, with no second `created` event.
  An id held by another user, or by another client, is refused with 409.
- **`X-Device-Time`** (ISO with offset) on any write is kept next to the server's
  time: `filledAt` on the record (last save or submit by the author) and
  `deviceAt` on each history event. A time without an offset is refused. A time
  ahead of the server is kept as sent, because ship clocks drift; beyond five
  minutes the event carries `deviceAheadSeconds` and the record `clockSuspect`,
  for reviewers and the DPA to see.
- **`Idempotency-Key`** is accepted on every other write. The shared plugin that
  replays a repeated write comes with the sync layer.
- Still to come, with device enrolment: on-board review steps signed offline
  (PIN against the device's offline verifier, separation of duties checked on
  the device and again at sync, failures flagged to the DPA), and vessel
  references taken from the device's number block. Shore steps stay online only.
