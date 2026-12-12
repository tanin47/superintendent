export const CSV_DELIMITERS = [
  { label: 'Comma (,)', value: ',' },
  { label: 'Tab', value: '\t' },
  { label: 'Pipe (|)', value: '|' },
  { label: 'Semicolon (;)', value: ';' },
  { label: 'Colon (:)', value: ':' },
  { label: 'Tilde (~)', value: '~' },
];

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
