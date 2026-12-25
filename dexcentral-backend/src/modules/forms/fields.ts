/**
 * What a form looks like (its fields) and how a filled form is checked.
 *
 * Kept deliberately small: these field types cover the paper SMS forms seen so
 * far (text, numbers, dates, pick-lists, yes/no, checklists, tables of rows).
 * Add a type here only when a real client form needs it, and add its check in
 * checkValue below in the same change.
 */
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import { MAX_FILES } from '../files/files.service.js';

export const FIELD_TYPES = [
  'text', 'textarea', 'number', 'date', 'datetime', 'time', 'select', 'multiselect', 'yesno', 'checklist', 'table', 'file',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const key = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,49}$/, 'Field keys are camelCase letters and digits, up to 50 characters');

const column = z.object({
  key,
  label: z.string().trim().min(1).max(120),
  type: z.enum(['text', 'number', 'date', 'time', 'select']),
  options: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
});

export const fieldSchema = z.object({
  key,
  label: z.string().trim().min(1).max(200),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false),
  section: z.string().trim().max(120).optional(),
  help: z.string().trim().max(500).optional(),
  /** select, multiselect: the choices. checklist: the items, each answered Yes / No / N/A. */
  options: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  /** table: the columns of each row (e.g. garbage category, quantity in m3). */
  columns: z.array(column).min(1).max(15).optional(),
  unit: z.string().trim().max(20).optional(),
}).superRefine((f, ctx) => {
  if (['select', 'multiselect', 'checklist'].includes(f.type) && !f.options?.length) {
    ctx.addIssue({ code: 'custom', message: `${f.label}: a ${f.type} field needs options` });
  }
  if (f.type === 'table' && !f.columns?.length) ctx.addIssue({ code: 'custom', message: `${f.label}: a table needs columns` });
});
export type FieldDef = z.infer<typeof fieldSchema>;

export const fieldsSchema = z.array(fieldSchema).min(1).max(150).superRefine((fields, ctx) => {
  const seen = new Set<string>();
  for (const f of fields) {
    if (seen.has(f.key)) ctx.addIssue({ code: 'custom', message: `Field key used twice: ${f.key}` });
    seen.add(f.key);
  }
});

/** An answer to a file question names uploaded files. The name and checksum come from the server when the form is sent. */
const fileAnswer = z.array(z.object({ fileId: z.uuid(), name: z.string().max(300), sha256: z.string().max(64).optional() }).strict()).max(MAX_FILES);
export type FileAnswer = z.infer<typeof fileAnswer>;

const CHECK_ANSWERS = ['yes', 'no', 'na'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

function checkValue(f: FieldDef, v: unknown): string | null {
  switch (f.type) {
    case 'text': case 'textarea':
      return typeof v === 'string' && v.length <= 10_000 ? null : 'must be text';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? null : 'must be a number';
    case 'date':
      return typeof v === 'string' && DATE.test(v) ? null : 'must be a date (YYYY-MM-DD)';
    case 'time':
      return typeof v === 'string' && TIME.test(v) ? null : 'must be a time (HH:MM)';
    case 'datetime':
      return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? null : 'must be a date and time';
    case 'select':
      return typeof v === 'string' && f.options!.includes(v) ? null : 'must be one of the listed options';
    case 'multiselect':
      return Array.isArray(v) && v.every((x) => f.options!.includes(x)) ? null : 'must be from the listed options';
    case 'yesno':
      return typeof v === 'boolean' ? null : 'must be yes or no';
    case 'checklist': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return 'must answer the checklist items';
      for (const [item, ans] of Object.entries(v)) {
        if (!f.options!.includes(item)) return `has an unknown item: ${item}`;
        if (!CHECK_ANSWERS.includes(String(ans))) return 'answers must be yes, no or na';
      }
      return null;
    }
    case 'table':
      return Array.isArray(v) && v.length <= 200 && v.every((row) => row && typeof row === 'object' && !Array.isArray(row))
        ? null : 'must be a list of rows';
    case 'file':
      return fileAnswer.safeParse(v).success ? null : `must be up to ${MAX_FILES} uploaded files`;
  }
}

/**
 * Checks filled values against the form's fields.
 * complete = false (saving a draft): only the types of what was filled in.
 * complete = true (submitting): also every required field, and every checklist item answered.
 * Unknown keys are refused, so a record never carries data its form does not show.
 */
export function checkValues(fields: FieldDef[], values: Record<string, unknown>, complete: boolean): void {
  const problems: { field: string; message: string }[] = [];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const k of Object.keys(values)) if (!byKey.has(k)) problems.push({ field: k, message: 'is not a field of this form' });
  for (const f of fields) {
    const v = values[f.key];
    if (isBlank(v)) {
      if (complete && f.required) problems.push({ field: f.key, message: `${f.label} is required` });
      continue;
    }
    const err = checkValue(f, v);
    if (err) { problems.push({ field: f.key, message: `${f.label} ${err}` }); continue; }
    if (complete && f.required && f.type === 'checklist') {
      const answered = v as Record<string, unknown>;
      const missing = f.options!.filter((o) => !(o in answered));
      if (missing.length) problems.push({ field: f.key, message: `${f.label}: ${missing.length} item(s) not answered` });
    }
  }
  if (problems.length) throw badRequest(complete ? 'The form is not complete' : 'Some fields are invalid', problems);
}
