/**
 * What may be uploaded, decided from the content and not from the name or from
 * what the browser says, so that a program renamed to report.pdf is refused.
 * Office files with macros are refused, because a macro runs on the reader's computer.
 */
export interface FileType { mediaType: string; extensions: string[] }

const PDF: FileType = { mediaType: 'application/pdf', extensions: ['pdf'] };
const JPEG: FileType = { mediaType: 'image/jpeg', extensions: ['jpg', 'jpeg'] };
const PNG: FileType = { mediaType: 'image/png', extensions: ['png'] };
const WORD: FileType = { mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extensions: ['docx'] };
const EXCEL: FileType = { mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extensions: ['xlsx'] };

const startsWith = (content: Buffer, hex: string) => content.subarray(0, hex.length / 2).toString('hex') === hex;

export function fileTypeOf(content: Buffer): FileType | null {
  if (startsWith(content, '255044462d')) return PDF; // %PDF-
  if (startsWith(content, 'ffd8ff')) return JPEG;
  if (startsWith(content, '89504e470d0a1a0a')) return PNG;
  // A Word or Excel file is a zip; the names of the parts inside are readable.
  if (startsWith(content, '504b0304') && !content.includes('vbaProject.bin')) {
    if (content.includes('word/document.xml')) return WORD;
    if (content.includes('xl/workbook.xml')) return EXCEL;
  }
  return null;
}

/** The name as the person knows it, without folders and control characters, and with the ending that fits the content. */
export function cleanName(given: string, type: FileType): string {
  // eslint-disable-next-line no-control-regex
  const base = given.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim() || 'document';
  const fits = type.extensions.some((e) => base.toLowerCase().endsWith(`.${e}`));
  const ending = fits ? base.slice(base.lastIndexOf('.')) : `.${type.extensions[0]}`;
  const stem = fits ? base.slice(0, -ending.length) : base;
  return `${[...stem].slice(0, 90).join('') || 'document'}${ending}`;
}
