# Planned maintenance (TechDex PMS)

A ship's equipment, running hours, maintenance plans and jobs (`pms_*`, migration 200).

- **A plan always has one open job.** Nobody creates planned jobs. Closing one starts the interval again from the day it was done, and opens the next.
- **Overdue is worked out when read**, from today's date and the last running hours. It is never stored.
- **`policy.ts`** switches three stricter rules on: second-person verification, approval of deferrals, and names from the login. They are off until the product owner decides; the lines below on verifying and names describe them switched on.
- **Whoever closes a job is the person signed in**, on board, holding the rank it is for or a rank above it. No names are typed.
- **Priority A and statutory jobs are verified by somebody else** (workflow `PMV`): the head of department, the Master if the head did it, Technical ashore if nobody else is on board. Statutory jobs need a photo or document.
- **Postponing** is asked by the head of department and decided by the Technical Superintendent (workflow `PMP`). Nothing moves before that decision.
- **Easing a priority A or statutory plan** (longer interval, lower priority, later last date, retiring) is for Technical ashore. Making it stricter is not.
- **Running hours** only go up, at most 24 a day. A replaced counter starts again and `total_hours` goes on. A wrong reading is voided, and only the last one.
- **Not here:** spare parts, requisitions, certificates and defect reports are forms. A job names a requisition or defect report by its number, and the number must exist on that ship.
- **Equipment** is what the ship really has. The classification tree in the portal is only a catalogue; an item is added here when the ship first uses it.
- **Survey windows** of certificates are in the `ship-certificate` form, because they follow the certificate and not the last job.

`access.ts` who may do what, `plans.ts` equipment, hours and plans, `jobs.ts` jobs, `workflows.ts` the two decisions, `maintenance.routes.ts` the API.
