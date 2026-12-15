import type { QueryResult } from '../common/types';

export type TabKind = 'query' | 'csv' | 'result';
export type SelectionRange = { start: number; end: number };
export type TabSelection = { selectedRowRange: SelectionRange | null; selectedColRange: SelectionRange | null };
type TabInit = { result?: QueryResult; sql?: string; executedSql?: string; queryName?: string; database?: string | null };

export class Tab {
  title = $state('');
  result = $state.raw<QueryResult | undefined>();
  sql = $state('');
  executedSql = $state('');
  historyIds = $state<string[]>([]);
  queryName: string | null;
  database = $state<string | null>(null);
  running = $state(false);
  error = $state<string | null>(null);
  errorHint = $state<string | null>(null);
  startedAt = $state(0);
  selection = $state.raw<TabSelection | null>(null);
  revealSelection = $state(false);
  focusEditor = $state(false);
  pinned = $state(false);
  flashes = $state(0);
  controller: AbortController | null = null;

  constructor(
    readonly id: number,
    readonly kind: TabKind,
    title: string,
    init: TabInit = {},
  ) {
    this.title = title;
    this.result = init.result;
    this.sql = init.sql ?? '';
    this.executedSql = init.executedSql ?? '';
    this.queryName = init.queryName ?? null;
    this.database = init.database ?? null;
  }

  get dirty(): boolean {
    return this.kind === 'query' && this.sql.trim() !== this.executedSql.trim();
  }
}

let nextId = 1;

export class TabStore {
  tabs = $state<Tab[]>([]);
  activeId = $state<number | null>(null);

  create(): void {
    this.add('query', 'New query').focusEditor = true;
  }

  has(kind: TabKind, title: string, database: string | null = null): boolean {
    return this.find(kind, title, database) !== undefined;
  }

  find(kind: TabKind, title: string, database: string | null = null): Tab | undefined {
    return this.tabs.find((tab) => tab.kind === kind && tab.title === title && tab.database === database);
  }

  open(kind: TabKind, title: string, result: QueryResult | null, database: string | null = null, activate = true): void {
    const existing = this.find(kind, title, database);
    if (existing) {
      if (result) existing.result = result;
      if (activate) this.activeId = existing.id;
    } else if (result) {
      this.add(kind, title, { result, database }, activate);
    }
  }

  activate(id: number, activate = true): void {
    if (activate || this.activeId === null) this.activeId = id;
  }

  close(id: number): void {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    this.tabs.splice(index, 1);
    if (this.activeId === id) {
      this.activeId = this.tabs.length > 0 ? this.tabs[Math.min(index, this.tabs.length - 1)].id : null;
    }
  }

  move(id: number, index: number): void {
    const from = this.tabs.findIndex((tab) => tab.id === id);
    if (from === -1) return;
    const [tab] = this.tabs.splice(from, 1);
    const pinned = this.tabs.filter((candidate) => candidate.pinned).length;
    const [first, last] = tab.pinned ? [0, pinned] : [pinned, this.tabs.length];
    this.tabs.splice(Math.max(first, Math.min(index, last)), 0, tab);
  }

  togglePin(id: number): void {
    const from = this.tabs.findIndex((tab) => tab.id === id);
    if (from === -1) return;
    const [tab] = this.tabs.splice(from, 1);
    tab.pinned = !tab.pinned;
    this.tabs.splice(this.tabs.filter((candidate) => candidate.pinned).length, 0, tab);
  }

  add(kind: TabKind, title: string, init: TabInit = {}, activate = true): Tab {
    const tab = new Tab(nextId++, kind, title, init);
    this.tabs.push(tab);
    this.activate(tab.id, activate);
    return tab;
  }
}

export const topTabs = new TabStore();
topTabs.create();

export const bottomTabs = new TabStore();
