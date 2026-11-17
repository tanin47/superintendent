export type CsvTable = { name: string; columns: string[] };

export const csvTables = $state<CsvTable[]>([]);

export function saveCsvTable(name: string, columns: string[]): void {
  const existing = csvTables.find((table) => table.name === name);
  if (existing) {
    existing.columns = columns;
  } else {
    csvTables.push({ name, columns });
  }
}

export function renameCsvTable(from: string, to: string): void {
  const table = csvTables.find((table) => table.name === from);
  if (table) table.name = to;
}

export function deleteCsvTable(name: string): void {
  const index = csvTables.findIndex((table) => table.name === name);
  if (index !== -1) csvTables.splice(index, 1);
}
