import type { QueryResult } from '../common/types';

export type TabKind = 'chat' | 'query' | 'csv' | 'result';
export type Tab = { id: number; kind: TabKind; title: string; result?: QueryResult };

type NumberedKind = 'chat' | 'query';

const KIND_LABELS: Record<NumberedKind, string> = { chat: 'Chat', query: 'Query' };

let nextId = 1;
const kindCounts: Record<NumberedKind, number> = { chat: 0, query: 0 };

export class TabStore {
  tabs = $state<Tab[]>([]);
  activeId = $state<number | null>(null);

  create(kind: NumberedKind): void {
    kindCounts[kind] += 1;
    this.add(kind, `${KIND_LABELS[kind]} ${kindCounts[kind]}`);
  }

  open(kind: TabKind, title: string, result?: QueryResult): void {
    const existing = this.tabs.find((tab) => tab.kind === kind && tab.title === title);
    if (existing) {
      if (result) existing.result = result;
      this.activeId = existing.id;
    } else {
      this.add(kind, title, result);
    }
  }

  close(id: number): void {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    this.tabs.splice(index, 1);
    if (this.activeId === id) {
      this.activeId = this.tabs.length > 0 ? this.tabs[Math.min(index, this.tabs.length - 1)].id : null;
    }
  }

  private add(kind: TabKind, title: string, result?: QueryResult): void {
    const tab: Tab = { id: nextId++, kind, title, result };
    this.tabs.push(tab);
    this.activeId = tab.id;
  }
}

export const topTabs = new TabStore();
topTabs.create('query');

export const bottomTabs = new TabStore();
