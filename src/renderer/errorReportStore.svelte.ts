export interface PendingErrorReport {
  source: string;
  error: string;
}

export const errorReport = $state<{ pending: PendingErrorReport | null }>({ pending: null });

export function openErrorReport(source: string, error: string): void {
  errorReport.pending = { source, error };
}

export function closeErrorReport(): void {
  errorReport.pending = null;
}
