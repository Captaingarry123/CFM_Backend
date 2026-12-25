/**
 * Comparing supplier names. Capitals, accents, punctuation and the legal form do
 * not count, so "Wärtsilä B.V." and "WARTSILA BV" are one name. Names that are only
 * nearly the same ("Nordic Servise") are found by isLike, and a person decides.
 */
const LEGAL_FORMS = new Set(['ab', 'aps', 'as', 'bv', 'co', 'company', 'corp', 'corporation', 'dmcc', 'fzco', 'fze', 'gmbh', 'inc', 'incorporated', 'kg',
  'limited', 'llc', 'llp', 'ltd', 'nv', 'oy', 'plc', 'private', 'pte', 'pty', 'pvt', 'sa', 'spa', 'srl']);

/** The name to compare by; empty when it holds no letter or digit. */
export function nameKey(name: string): string {
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[.'’]|(?<=\b\p{L})\/(?=\p{L}\b)/gu, '') // "B.V." and "A/S" are one word
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1)!)) words.pop();
  return words.join(' ');
}

const pairs = (key: string) => {
  const s = key.replace(/ /g, '');
  return Array.from({ length: Math.max(s.length - 1, 0) }, (_, i) => s.slice(i, i + 2));
};
/** Share of letter pairs two names must have in common. 0.7 finds one or two wrong letters in a usual name. */
const LIKE = 0.7;

/** Whether two keys may be the same company: a typing mistake, or one name inside the other. */
export function isLike(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && ` ${long} `.includes(` ${short} `)) return true;
  const [one, two] = [pairs(a), pairs(b)];
  const left = [...two];
  const common = one.filter((p) => { const i = left.indexOf(p); if (i < 0) return false; left.splice(i, 1); return true; }).length;
  return one.length + two.length > 0 && (2 * common) / (one.length + two.length) >= LIKE;
}

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
/** Name of a two-letter country code, or null when there is no such country. */
export const countryName = (code: string): string | null => (/^[A-Z]{2}$/.test(code) && code !== 'ZZ' ? regions.of(code) ?? null : null);
