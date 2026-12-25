# Reporting to management

Reports of every department to the people above it, requests for money, and
vessels that stand still. The three are workflows of the shared engine
(`src/modules/workflow`), so steps, reminders, escalations, the inbox and the
history work as everywhere else.

| Code | Workflow | Raised by | Goes to |
|---|---|---|---|
| DRP | Department report | the position named in `catalogue.ts` | the manager of the sender, who accepts or returns it |
| MAR | Spending request | managers and superintendents | the manager of the sender; above that manager's limit the next position up whose limit covers it |
| OFH | Off-hire or delay | operations and technical | the person who raised it, Operations Manager, then the Technical Director for technical causes |

## Why it is built this way

- **The reporting line comes from the company's positions** (`reporting-line.ts`),
  not from a list in code. A vacant position is skipped, so a report never waits
  on nobody.
- **A copy is not an approval.** The Fleet Director is not above the Technical
  Director in the access rules, so they read the technical, operations and QHSE
  reports but do not accept them. Copies are the `copies` in `catalogue.ts`.
- **A missing report is shown.** `GET /api/v2/department-reports` lists what
  should have come for the last finished period, also when nothing was sent.
- **Unknown is not zero.** A figure may be null and is shown as not known.
- **One report for each period.** A unique index stops a second one.
- **The supplier is a typed name** (`suppliers.ts`), because there is no supplier register
  yet. `null` means not chosen yet. Replace it by an id when Purchasing has its register.
- **A split purchase is questioned** (`split-check.ts`). When similar requests of the last
  30 days are each within a manager's limit but together above it, the answer is 409
  `possible_split` until the sender gives `separateReason`. The approver sees the other
  requests and the reason, and the position that would decide on the total can read the
  request once it is approved. No limit set: nothing to stay under, so no question.
- **Limits belong to the company**, one for each approving position, in and outside the
  budget (`src/modules/approval-rules`). With no limit set, every request goes on to the
  company's approver, by default the Managing Director.

`GET /api/v2/department-reports` returns `items` (each expected report with its
status, sender, receiver and copies), `mine` (the reports this person writes,
with the periods still open) and `asOf`.
