import { markDirty } from './workspaceStore.svelte';

export type TableOrigin = { database: string; name: string; downloadedAt: Date };
export type CsvTable = { name: string; columns: string[]; origin?: TableOrigin };

export const csvTables = $state<CsvTable[]>([]);

export function saveCsvTable(name: string, columns: string[], origin?: TableOrigin): void {
  const existing = csvTables.find((table) => table.name === name);
  if (existing) {
    existing.columns = columns;
    existing.origin = origin;
  } else {
    csvTables.push({ name, columns, origin });
  }
  markDirty();
}

export function renameCsvTable(from: string, to: string): void {
  const table = csvTables.find((table) => table.name === from);
  if (table) table.name = to;
  markDirty();
}

export function deleteCsvTable(name: string): void {
  const index = csvTables.findIndex((table) => table.name === name);
  if (index !== -1) csvTables.splice(index, 1);
  markDirty();
}
