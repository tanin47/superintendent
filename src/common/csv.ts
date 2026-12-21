export const CSV_DELIMITERS = [
  { label: 'Comma (,)', value: ',' },
  { label: 'Tab', value: '\t' },
  { label: 'Pipe (|)', value: '|' },
  { label: 'Semicolon (;)', value: ';' },
  { label: 'Colon (:)', value: ':' },
  { label: 'Tilde (~)', value: '~' },
];

function countFields(text: string, delimiter: string): number {
  let fields = 1;
  let quoted = false;
  let atFieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') continue;
      if (text[i + 1] === '"') i++;
      else quoted = false;
    } else if (char === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (char === delimiter) {
      fields++;
      atFieldStart = true;
    } else if (char === '\n' || char === '\r') {
      break;
    } else {
      atFieldStart = false;
    }
  }
  return fields;
}

export function detectDelimiter(text: string): string | null {
  let best: string | null = null;
  let bestCount = 1;
  let tied = false;
  for (const {value} of CSV_DELIMITERS) {
    const count = countFields(text, value);
    if (count > bestCount) {
      best = value;
      bestCount = count;
      tied = false;
    } else if (count === bestCount && best !== null) {
      tied = true;
    }
  }
  return tied ? null : best;
}

export function delimiterLabel(delimiter: string): string {
  return CSV_DELIMITERS.find((option) => option.value === delimiter)?.label ?? delimiter;
}

export type CsvImportOptions = {
  path: string;
  withHeader: boolean;
  autoDetectTypes: boolean;
  delimiter: string;
  replaceTableName: string | null;
};

export function isParquetFile(path: string): boolean {
  return /\.parquet$/i.test(path);
}

export function formatCsv(rows: string[][], delimiter: string): string {
  const field = (text: string): string =>
    /["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replaceAll('"', '""')}"` : text;
  return rows.map((row) => row.map(field).join(delimiter)).join('\n') + '\n';
}

export type CsvEncoding = 'utf-8' | 'utf-16' | 'latin-1';

export const NOT_A_CSV = "This file isn't a CSV. It looks like a spreadsheet, a compressed file or another binary file. Save or export it as CSV, then import that file.";

const BINARY_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0xd0, 0xcf, 0x11, 0xe0],
  [0x25, 0x50, 0x44, 0x46],
  [0x1f, 0x8b],
];

const TEXT_CONTROL_CHARACTERS = new Set([0x09, 0x0a, 0x0c, 0x0d, 0x1a]);

function controlCharacterCount(sample: Uint8Array): number {
  return sample.reduce((count, byte) => (byte < 0x20 && !TEXT_CONTROL_CHARACTERS.has(byte) ? count + 1 : count), 0);
}

export function detectEncoding(sample: Uint8Array): CsvEncoding | null {
  if (sample[0] === 0xff && sample[1] === 0xfe) return 'utf-16';
  if (BINARY_SIGNATURES.some((signature) => signature.every((byte, index) => sample[index] === byte))) return null;
  if (sample.includes(0) || controlCharacterCount(sample) > Math.max(8, sample.length / 100)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return 'utf-8';
  } catch {
    return 'latin-1';
  }
}

export function decodeSample(sample: Uint8Array, encoding: CsvEncoding): string {
  return new TextDecoder(encoding === 'utf-16' ? 'utf-16le' : encoding === 'latin-1' ? 'latin1' : 'utf-8').decode(sample);
}
