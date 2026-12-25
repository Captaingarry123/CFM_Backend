/**
 * Planned maintenance (TechDex PMS), for the ship and for Technical ashore.
 *
 *   GET   /api/v2/maintenance/summary?vesselId      counts, on-time figures and what I may do
 *   GET   /api/v2/maintenance/equipment?vesselId    with the running hours of today
 *   POST  /api/v2/maintenance/equipment             PATCH /equipment/:id
 *   GET   /api/v2/maintenance/equipment/:id/readings
 *   POST  /api/v2/maintenance/readings              POST /equipment/:id/readings/:readingId/void
 *   GET   /api/v2/maintenance/equipment/:id/daily-readings, POST /daily-readings   temperature, pressure, fuel, oil
 *   GET   /api/v2/maintenance/plans?vesselId        POST /plans, PATCH /plans/:id
 *   GET   /api/v2/maintenance/jobs?vesselId         ?state=open|closed|all &due= &department= &mine=true &dryDock=true &from= &to=
 *                                                 &equipmentId=, or &code= for everything whose code starts with it
 *   GET   /api/v2/maintenance/jobs/:id
 *   POST  /api/v2/maintenance/jobs                  a corrective job
 *   POST  /api/v2/maintenance/jobs/:id/progress, /close-out, /postponement, /cancel
 *   GET   /api/v2/maintenance/ship?vesselId         particulars and dry dock project, PATCH /ship?vesselId
 *   GET   /api/v2/maintenance/dry-dock?vesselId     PATCH /dry-dock/:id, POST /dry-dock/sequence
 *   GET   /api/v2/maintenance/purchases?vesselId    PUT /purchases/:id (a requisition)
 *
 * Verifying a job and deciding on a postponement happen in the Live Inbox
 * (workflows PMV and PMP). Who may do what: access.ts.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { pageQuery, parse, uuid } from '../../shared/validation.js';
import { assertVesselReadable, DEPARTMENTS, mayCloseJob, planDepartments } from './access.js';
import { askPostponement, assertJobReadable, cancelJob, closeJob, noteProgress, raiseJob } from './jobs.js';
import { policy } from './policy.js';
import { changeShip, dockItems, listPurchases, readShip, savePurchase, scopeDockItem, sequenceLanes, vesselBody } from './ship.js';
import { addEquipment, addPlan, changeEquipment, changePlan, loadEquipment, planRights, reportDailyReading, reportHours, voidReading } from './plans.js';

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const TODAY = `(now() at time zone 'utc')::date`;
const LATEST = `left join lateral (select r.id, r.read_on, r.counter_hours, r.total_hours from pms_readings r
    where r.equipment_id = e.id and r.voided_at is null order by r.id desc limit 1) h on true`;
/** Hours a day over the last 90 days, to guess the date a job by running hours falls due. */
const PACE = `left join lateral (select (max(r.total_hours) - min(r.total_hours)) / nullif(max(r.read_on) - min(r.read_on), 0) as per_day from pms_readings r
    where r.equipment_id = e.id and r.voided_at is null and r.read_on >= ${TODAY} - 90) pace on true`;

/** How a job stands today. Due: within 7 days, or within the last tenth of its running hours. */
const STATE = `case when j.status <> 'open' then j.status
    when j.due_on < ${TODAY} or h.total_hours >= j.due_hours then 'overdue'
    when j.due_on <= ${TODAY} + 7 or (j.due_hours is not null and (h.total_hours is null or j.due_hours - h.total_hours <= p.every_hours * 0.1)) then 'due'
    when j.postponed_at is not null then 'postponed'
    else 'scheduled' end`;
const JOBS = `select j.*, j.due_on::text as due_day, j.done_on::text as done_day, ${STATE} as state, e.code as equipment_code, e.name as equipment_name, e.critical as equipment_critical,
    h.total_hours, h.counter_hours, p.every_hours, p.every_count, p.every_unit, p.est_hours, r.name as role_name, v.name as vessel_name,
    d.full_name as done_by_name, vb.full_name as verified_by_name, cb.full_name as created_by_name, wp.ref as postponement_ref, wp.status as postponement_status,
    least(j.due_on, case when j.due_hours > h.total_hours and pace.per_day > 0
      then ${TODAY} + least(ceil((j.due_hours - h.total_hours) / pace.per_day), 36500)::int end)::text as expected_on
  from pms_jobs j join pms_equipment e on e.id = j.equipment_id join vessels v on v.id = j.vessel_id join roles r on r.key = j.role_key
  left join pms_plans p on p.id = j.plan_id left join users d on d.id = j.done_by left join users vb on vb.id = j.verified_by
  left join users cb on cb.id = j.created_by left join workflow_records wp on wp.id = j.postponement_id ${LATEST} ${PACE}`;

const toJob = (j: Record<string, any>) => ({
  id: j.id, ref: j.ref, vesselId: j.vessel_id, vesselName: j.vessel_name, planId: j.plan_id, kind: j.plan_id ? 'planned' : 'corrective',
  equipment: { id: j.equipment_id, code: j.equipment_code, name: j.equipment_name, critical: j.equipment_critical, totalHours: num(j.total_hours), counterHours: num(j.counter_hours) },
  title: j.title, instructions: j.instructions, department: j.department, roleKey: j.role_key, roleName: j.role_name, priority: j.priority,
  statutory: j.statutory, regulation: j.regulation, parts: j.parts, estHours: num(j.est_hours),
  interval: j.plan_id ? { count: j.every_count, unit: j.every_unit, hours: j.every_hours } : null,
  state: j.state, dueOn: j.due_day, dueHours: num(j.due_hours), hoursLeft: j.due_hours !== null && j.total_hours !== null ? num(j.due_hours)! - num(j.total_hours)! : null,
  expectedOn: j.status === 'open' ? j.expected_on : null, dryDock: j.dry_dock, defectRef: j.defect_ref, defectNo: j.defect_no, severity: j.severity, requisitionRef: j.requisition_ref,
  progressNote: j.progress_note, returnedNote: j.returned_note, postponed: !!j.postponed_at,
  postponementAsked: j.postponement_status === 'open' ? j.postponement_ref : null,
  done: j.done_on ? { on: j.done_day, hours: num(j.done_hours), by: j.done_by_name, result: j.result, crewName: j.crew_name, crewNo: j.crew_no, findings: j.findings, partsUsed: j.parts_used, helpers: j.helpers,
    onTime: j.on_time, verifiedBy: j.verified_by_name } : null,
  cancelReason: j.cancel_reason, raisedBy: j.plan_id ? null : j.created_by_name, closedAt: j.closed_at?.toISOString() ?? null, createdAt: j.created_at.toISOString(),
});

const toPlan = (p: Record<string, any>) => ({
  id: p.id, equipment: { id: p.equipment_id, code: p.equipment_code, name: p.equipment_name, totalHours: num(p.total_hours) }, taskCode: p.task_code, task: p.task, procedure: p.procedure,
  everyCount: p.every_count, everyUnit: p.every_unit, everyHours: p.every_hours, department: p.department, roleKey: p.role_key, roleName: p.role_name,
  priority: p.priority, statutory: p.statutory, regulation: p.regulation, estHours: num(p.est_hours), parts: p.parts,
  lastDoneOn: p.last_done_day, lastDoneHours: num(p.last_done_hours), status: p.status,
});

const toEquipment = (e: Record<string, any>) => ({
  id: e.id, code: e.code, name: e.name, maker: e.maker, model: e.model, serialNo: e.serial_no, uid: e.uid, isoTag: e.iso_tag, critical: e.critical, status: e.status,
  hours: e.read_on ? { counter: num(e.counter_hours), total: num(e.total_hours), readOn: e.read_day } : null, plans: e.plans, openJobs: e.open_jobs,
});
const EQUIPMENT = `select e.*, h.read_on, h.read_on::text as read_day, h.counter_hours, h.total_hours,
    (select count(*)::int from pms_plans p where p.equipment_id = e.id and p.status = 'active') as plans,
    (select count(*)::int from pms_jobs j where j.equipment_id = e.id and j.status in ('open', 'awaiting_verification')) as open_jobs
  from pms_equipment e ${LATEST}`;

const ofVessel = pageQuery.extend({ vesselId: uuid, equipmentId: uuid.optional(), code: z.string().max(30).optional() });
const jobQuery = ofVessel.extend({
  state: z.enum(['open', 'closed', 'all']).default('open'), due: z.enum(['partial', 'overdue', 'due', 'postponed', 'scheduled', 'awaiting_verification']).optional(),
  department: z.enum(DEPARTMENTS).optional(), mine: z.enum(['true']).optional(), corrective: z.enum(['true']).optional(), dryDock: z.enum(['true']).optional(), statutory: z.enum(['true']).optional(),
  from: z.string().date().optional(), to: z.string().date().optional(),
});
const LISTED = { open: ['open', 'awaiting_verification'], closed: ['done', 'cancelled'], all: ['open', 'awaiting_verification', 'done'] };
const idParam = z.object({ id: uuid });
const startsWith = (code?: string) => (code ? `${code.replace(/[\\%_]/g, '\\$&')}%` : null);
const like = (s?: string) => (s ? `%${s.replace(/[\\%_]/g, '\\$&')}%` : null);

export function registerMaintenanceRoutes(app: FastifyInstance, db: Db): void {
  const base = '/api/v2/maintenance';

  async function page(tx: Tx, select: string, where: string, order: string, params: unknown[], q: { page: number; pageSize: number }, toItem: (r: any) => unknown) {
    const total = await tx.query(`select count(*)::int as n from (${select} where ${where}) x`, params);
    const { rows } = await tx.query(`${select} where ${where} order by ${order} limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, q.pageSize, (q.page - 1) * q.pageSize]);
    return { items: rows.map(toItem), total: total.rows[0].n as number, page: q.page, pageSize: q.pageSize };
  }

  async function oneJob(tx: Tx, who: RequestIdentity, id: string) {
    await assertJobReadable(tx, who, id);
    const { rows } = await tx.query(`${JOBS} where j.id = $1`, [id]);
    const files = await tx.query(`select id as "fileId", name from files where entity_type = 'maintenance_job' and entity_id = $1 order by attached_at, name`, [id]);
    const j = rows[0];
    const plans = planDepartments(who).includes(j.department);
    const open = j.status === 'open';
    const mine = open && (await mayCloseJob(tx, who, j.role_key));
    return { ...toJob(j), files: files.rows,
      may: { closeOut: mine, noteProgress: mine, postpone: open && plans && who.departmentCode === 'VSL' && j.postponement_status !== 'open', cancel: open && plans && !j.plan_id } };
  }

  app.get(`${base}/summary`, async (req) => {
    const who = req.identity();
    const { vesselId } = parse(z.object({ vesselId: uuid }), req.query);
    return withContext(db, who, async (tx) => {
      await assertVesselReadable(tx, who, vesselId);
      const open = await tx.query(
        `select state, department, (role_key = $2) as mine, statutory, count(*)::int as n from (${JOBS} where j.vessel_id = $1 and j.status in ('open', 'awaiting_verification')) x group by 1, 2, 3, 4`,
        [vesselId, who.roleKey]);
      const done = await tx.query(
        `select department, count(*)::int as done, count(*) filter (where on_time)::int as on_time, count(*) filter (where plan_id is null)::int as corrective
           from pms_jobs where vessel_id = $1 and status = 'done' and done_on > ${TODAY} - 90 group by 1`, [vesselId]);
      const totals = await tx.query(
        `select (select count(*)::int from pms_equipment where vessel_id = $1 and status = 'active') as equipment,
                (select count(*)::int from pms_plans where vessel_id = $1 and status = 'active') as plans`, [vesselId]);
      const figures = await tx.query(
        `select count(*) filter (where due_on = ${TODAY})::int as today, count(*) filter (where due_on between ${TODAY} and ${TODAY} + 7)::int as week,
                count(*) filter (where statutory)::int as compliance, count(*) filter (where due_hours is not null)::int as "runningHours",
                count(*) filter (where dry_dock)::int as "dryDock", count(*) filter (where state = 'overdue' and priority = 'A')::int as "criticalOverdue"
           from (${JOBS} where j.vessel_id = $1 and j.status in ('open', 'awaiting_verification')) x`, [vesselId]);
      const regulations = await tx.query(
        `select coalesce(regulation, '') as regulation, count(*)::int as jobs from pms_jobs where vessel_id = $1 and status in ('open', 'awaiting_verification') group by 1`, [vesselId]);
      const ranks = await tx.query(`select key, name from roles where department_code = 'VSL' order by level, name`);
      const count = (rows: any[]) => rows.reduce((sum, r) => ({ ...sum, [r.state]: (sum[r.state] ?? 0) + r.n }),
        { overdue: 0, due: 0, postponed: 0, scheduled: 0, awaiting_verification: 0 } as Record<string, number>);
      return {
        vesselId, open: count(open.rows), mine: count(open.rows.filter((r) => r.mine)), statutory: count(open.rows.filter((r) => r.statutory)),
        departments: DEPARTMENTS.map((d) => {
          const last = done.rows.find((r) => r.department === d);
          return { department: d, open: count(open.rows.filter((r) => r.department === d)), done90: last?.done ?? 0, onTime90: last?.on_time ?? 0, corrective90: last?.corrective ?? 0 };
        }),
        figures: figures.rows[0], regulations: regulations.rows, ...totals.rows[0], rights: planRights(who), policy, ranks: ranks.rows,
      };
    });
  });

  app.get(`${base}/equipment`, async (req) => {
    const who = req.identity();
    const q = parse(ofVessel, req.query);
    return withContext(db, who, async (tx) => {
      await assertVesselReadable(tx, who, q.vesselId);
      return page(tx, EQUIPMENT, `e.vessel_id = $1 and ($2::text is null or e.name ilike $2 or e.code ilike $2) and ($3::uuid is null or e.id = $3) and ($4::text is null or e.code like $4)`,
        'e.code, e.name', [q.vesselId, like(q.search), q.equipmentId ?? null, startsWith(q.code)], q, toEquipment);
    });
  });
  const oneEquipment = async (tx: Tx, id: string) => toEquipment((await tx.query(`${EQUIPMENT} where e.id = $1`, [id])).rows[0]);

  app.post(`${base}/equipment`, async (req, reply) => {
    const who = req.identity();
    const saved = await withContext(db, who, async (tx) => oneEquipment(tx, await addEquipment(tx, who, req.body)));
    reply.code(201);
    return saved;
  });
  app.patch(`${base}/equipment/:id`, async (req) => {
    const who = req.identity();
    const { id } = parse(idParam, req.params);
    return withContext(db, who, async (tx) => {
      await changeEquipment(tx, who, id, req.body);
      return oneEquipment(tx, id);
    });
  });

  app.get(`${base}/equipment/:id/readings`, async (req) => {
    const who = req.identity();
    const { id } = parse(idParam, req.params);
    const q = parse(pageQuery, req.query);
    return withContext(db, who, async (tx) => {
      await loadEquipment(tx, who, id);
      return page(tx, `select r.*, r.id::text as reading_id, r.read_on::text as read_day, u.full_name from pms_readings r join users u on u.id = r.created_by`, 'r.equipment_id = $1', 'r.id desc', [id], q,
        (r) => ({ id: r.reading_id, readOn: r.read_day, counterHours: num(r.counter_hours), totalHours: num(r.total_hours), counterReplaced: r.counter_replaced, remarks: r.remarks,
          by: r.full_name, at: r.created_at.toISOString(), voidReason: r.void_reason }));
    });
  });
  app.post(`${base}/readings`, async (req, reply) => {
    const who = req.identity();
    await withContext(db, who, (tx) => reportHours(tx, who, req.body));
    reply.code(201);
    return { ok: true };
  });
  app.post(`${base}/equipment/:id/readings/:readingId/void`, async (req) => {
    const who = req.identity();
    const { id, readingId } = parse(z.object({ id: uuid, readingId: z.string().regex(/^\d{1,18}$/) }), req.params);
    await withContext(db, who, (tx) => voidReading(tx, who, id, readingId, req.body));
    return { ok: true };
  });

  app.get(`${base}/equipment/:id/daily-readings`, async (req) => {
    const who = req.identity();
    const { id } = parse(idParam, req.params);
    const q = parse(pageQuery, req.query);
    return withContext(db, who, async (tx) => {
      await loadEquipment(tx, who, id);
      return page(tx, `select r.*, r.id::text as reading_id, r.read_on::text as read_day, u.full_name from pms_daily_readings r join users u on u.id = r.created_by`, 'r.equipment_id = $1',
        'r.read_on desc, r.id desc', [id], q,
        (r) => ({ id: r.reading_id, readOn: r.read_day, kind: r.kind, value: num(r.value), unit: r.unit, remarks: r.remarks, by: r.full_name, at: r.created_at.toISOString() }));
    });
  });
  app.post(`${base}/daily-readings`, async (req, reply) => {
    const who = req.identity();
    await withContext(db, who, (tx) => reportDailyReading(tx, who, req.body));
    reply.code(201);
    return { ok: true };
  });

  const PLANS = `select p.*, p.last_done_on::text as last_done_day, e.code as equipment_code, e.name as equipment_name, h.total_hours, r.name as role_name
    from pms_plans p join pms_equipment e on e.id = p.equipment_id join roles r on r.key = p.role_key ${LATEST}`;
  const onePlan = async (tx: Tx, id: string) => toPlan((await tx.query(`${PLANS} where p.id = $1`, [id])).rows[0]);

  app.get(`${base}/plans`, async (req) => {
    const who = req.identity();
    const q = parse(ofVessel, req.query);
    return withContext(db, who, async (tx) => {
      await assertVesselReadable(tx, who, q.vesselId);
      return page(tx, PLANS, `p.vessel_id = $1 and p.status = 'active' and ($2::text is null or p.task ilike $2 or e.name ilike $2 or e.code ilike $2) and ($3::uuid is null or p.equipment_id = $3)
        and ($4::text is null or e.code like $4)`, 'e.code, e.name, p.task, p.id', [q.vesselId, like(q.search), q.equipmentId ?? null, startsWith(q.code)], q, toPlan);
    });
  });
  app.post(`${base}/plans`, async (req, reply) => {
    const who = req.identity();
    const saved = await withContext(db, who, async (tx) => onePlan(tx, await addPlan(tx, who, req.body)));
    reply.code(201);
    return saved;
  });
  app.patch(`${base}/plans/:id`, async (req) => {
    const who = req.identity();
    const { id } = parse(idParam, req.params);
    return withContext(db, who, async (tx) => {
      await changePlan(tx, who, id, req.body);
      return onePlan(tx, id);
    });
  });

  app.get(`${base}/jobs`, async (req) => {
    const who = req.identity();
    const q = parse(jobQuery, req.query);
    return withContext(db, who, async (tx) => {
      await assertVesselReadable(tx, who, q.vesselId);
      const params = [q.vesselId, LISTED[q.state], q.department ?? null, q.mine ? who.roleKey : null,
        !!q.dryDock, !!q.statutory, q.equipmentId ?? null, like(q.search), q.due ?? null, startsWith(q.code), q.from ?? null, q.to ?? null, !!q.corrective];
      const on = { open: 'j.expected_on', closed: 'coalesce(j.done_day, j.closed_at::date::text)', all: `case when j.status = 'open' then j.expected_on else j.done_day end` }[q.state];
      const where = `j.vessel_id = $1 and j.status = any($2) and ($3::text is null or j.department = $3) and ($4::text is null or j.role_key = $4)
        and (not $5::boolean or j.dry_dock) and (not $6::boolean or j.statutory) and ($7::uuid is null or j.equipment_id = $7)
        and ($8::text is null or j.title ilike $8 or j.ref ilike $8 or j.equipment_name ilike $8 or j.equipment_code ilike $8) and ($9::text is null or j.state = $9 or ($9 = 'partial' and j.status = 'open' and j.progress_note is not null))
        and ($10::text is null or j.equipment_code like $10) and ($11::text is null or ${on} >= $11) and ($12::text is null or ${on} <= $12) and (not $13::boolean or j.plan_id is null)`;
      const order = q.state === 'closed' ? 'j.closed_at desc, j.id' : `array_position(array['overdue', 'awaiting_verification', 'due', 'postponed', 'scheduled', 'done'], j.state), j.expected_on nulls last, j.ref`;
      const list = await page(tx, `select * from (${JOBS}) j`, where, order, params, q, toJob);
      const counts = await tx.query(
        `select count(*) filter (where state = 'overdue')::int as overdue, count(*) filter (where state in ('overdue', 'due'))::int as open,
                count(*) filter (where priority = 'A')::int as critical, count(*) filter (where statutory)::int as compliance, count(*) filter (where status = 'done')::int as closed
           from (select * from (${JOBS}) j where ${where}) x`, params);
      return { ...list, counts: counts.rows[0] };
    });
  });
  app.get(`${base}/jobs/:id`, async (req) => {
    const who = req.identity();
    const { id } = parse(idParam, req.params);
    return withContext(db, who, (tx) => oneJob(tx, who, id));
  });
  app.post(`${base}/jobs`, async (req, reply) => {
    const who = req.identity();
    const saved = await withContext(db, who, async (tx) => oneJob(tx, who, await raiseJob(tx, who, req.body)));
    reply.code(201);
    return saved;
  });
  // --- The ship, its dry dock and its orders ---
  const forVessel = <T>(req: any, run: (tx: Tx, who: RequestIdentity, vesselId: string) => Promise<T>) => {
    const who = req.identity();
    const { vesselId } = parse(vesselBody, req.query);
    return withContext(db, who, (tx) => run(tx, who, vesselId));
  };
  app.get(`${base}/ship`, (req) => forVessel(req, readShip));
  app.patch(`${base}/ship`, (req) => forVessel(req, async (tx, who, vesselId) => {
    await changeShip(tx, who, vesselId, req.body);
    return readShip(tx, who, vesselId);
  }));
  app.get(`${base}/dry-dock`, (req) => forVessel(req, async (tx, who, vesselId) => ({ items: await dockItems(tx, who, vesselId) })));
  app.post(`${base}/dry-dock/sequence`, async (req) => {
    const who = req.identity();
    const { vesselId } = parse(vesselBody, req.body);
    return withContext(db, who, async (tx) => {
      await sequenceLanes(tx, who, vesselId);
      return { items: await dockItems(tx, who, vesselId) };
    });
  });
  app.get(`${base}/purchases`, (req) => forVessel(req, async (tx, who, vesselId) => ({ items: await listPurchases(tx, who, vesselId) })));
  for (const [method, path, save] of [['PATCH', 'dry-dock', scopeDockItem], ['PUT', 'purchases', savePurchase]] as const) {
    app.route({ method, url: `${base}/${path}/:id`, handler: async (req) => {
      const who = req.identity();
      const { id } = parse(idParam, req.params);
      await withContext(db, who, (tx) => save(tx, who, id, req.body));
      return { ok: true };
    } });
  }

  const steps = { progress: noteProgress, 'close-out': closeJob, postponement: askPostponement, cancel: cancelJob };
  for (const [step, take] of Object.entries(steps)) {
    app.post(`${base}/jobs/:id/${step}`, async (req) => {
      const who = req.identity();
      const { id } = parse(idParam, req.params);
      return withContext(db, who, async (tx) => {
        await take(tx, who, id, req.body);
        return oneJob(tx, who, id);
      });
    });
  }
}
