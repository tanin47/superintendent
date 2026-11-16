import type { QueryResult } from '../common/types';

export type TabKind = 'chat' | 'query' | 'csv' | 'result';
type TabInit = { result?: QueryResult; sql?: string; queryName?: string };

export class Tab {
  title = $state('');
  result = $state.raw<QueryResult | undefined>();
  sql: string;
  queryName: string | null;

  constructor(
    readonly id: number,
    readonly kind: TabKind,
    title: string,
    init: TabInit = {},
  ) {
    this.title = title;
    this.result = init.result;
    this.sql = init.sql ?? '';
    this.queryName = init.queryName ?? null;
  }
}

let nextId = 1;
let chatCount = 0;

export class TabStore {
  tabs = $state<Tab[]>([]);
  activeId = $state<number | null>(null);

  create(kind: 'chat' | 'query'): void {
    this.add(kind, kind === 'query' ? 'New query' : `Chat ${++chatCount}`);
  }

  has(kind: TabKind, title: string): boolean {
    return this.find(kind, title) !== undefined;
  }

  find(kind: TabKind, title: string): Tab | undefined {
    return this.tabs.find((tab) => tab.kind === kind && tab.title === title);
  }

  open(kind: TabKind, title: string, result: QueryResult | null): void {
    const existing = this.find(kind, title);
    if (existing) {
      if (result) existing.result = result;
      this.activeId = existing.id;
    } else if (result) {
      this.add(kind, title, { result });
    }
  }

  close(id: number): void {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    this.tabs.splice(index, 1);
    if (this.activeId === id) {
      this.activeId = this.tabs.length > 0 ? this.tabs[Math.min(index, this.tabs.length - 1)].id : null;
    }
  }

  add(kind: TabKind, title: string, init: TabInit = {}): Tab {
    const tab = new Tab(nextId++, kind, title, init);
    this.tabs.push(tab);
    this.activeId = tab.id;
    return tab;
  }
}

export const topTabs = new TabStore();
topTabs.create('query');

export const bottomTabs = new TabStore();
