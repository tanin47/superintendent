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
