/**
 * Errors the API returns on purpose. Anything else becomes a 500 with no details
 * sent to the browser (details go to the logs with the request id).
 */
export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly code: string = 'error', public readonly details?: unknown) {
    super(message);
  }
}

export const badRequest = (m: string, details?: unknown) => new HttpError(400, m, 'bad_request', details);
export const unauthorized = (m = 'Not signed in') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = 'Not allowed') => new HttpError(403, m, 'forbidden');
export const notFound = (m = 'Not found') => new HttpError(404, m, 'not_found');
export const conflict = (m: string) => new HttpError(409, m, 'conflict');

/** Map PostgreSQL constraint errors to clear API errors. */
export function fromPgError(err: unknown): HttpError | null {
  const e = err as { code?: string; constraint?: string };
  if (e?.code === '23505') {
    if (e.constraint === 'users_email_unique') return conflict('A user with this email already exists');
    if (e.constraint === 'vessels_imo_unique') return conflict('A vessel with this IMO number already exists');
    if (e.constraint === 'vessels_client_id_code_key') return conflict('This vessel code is already used');
    if (e.constraint === 'supplier_once_per_country') return conflict('This supplier is already on the list');
    if (e.constraint === 'one_report_per_period') return conflict('This report has already been sent for this period');
    return conflict('This record already exists');
  }
  if (e?.code === '23P01') {
    if (e.constraint === 'one_vessel_at_a_time') return conflict('This person is already signed on to a vessel for these dates');
    if (e.constraint === 'one_primary_owner_per_vessel_area') return conflict('This vessel already has an owner in this area for these dates');
    if (e.constraint === 'one_cover_per_vessel_area') return conflict('This vessel already has cover in this area for these dates');
    return conflict('Overlapping dates');
  }
  if (e?.code === '23514') {
    if (/valid|access/.test(String(e.constraint))) return badRequest('The end date must be after the start date', { constraint: e.constraint });
    return badRequest('Invalid value', { constraint: e.constraint });
  }
  if (e?.code === '23503') return badRequest('Referenced record does not exist', { constraint: e.constraint });
  return null;
}
