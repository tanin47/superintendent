export interface PendingReport {
  source: string;
  error: string | null;
}

export const report = $state<{ pending: PendingReport | null }>({ pending: null });

export function openErrorReport(source: string, error: string): void {
  report.pending = { source, error };
}

export function openFeedback(): void {
  report.pending = { source: 'Feedback', error: null };
}

export function closeReport(): void {
  report.pending = null;
}
