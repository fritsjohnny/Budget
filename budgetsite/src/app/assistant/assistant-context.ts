import { Injectable } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { Subject } from 'rxjs';
import { UserService } from '../services/user/user.service';

export interface ScreenContext {
  route: string;
  component?: string;
  selection?: { cardId?: number; accountId?: number; reference?: string; recordId?: number; recordType?: 'expense' | 'income' };
}
export interface MemoryEntry { id: string; kind: 'preference' | 'category'; text: string; at: string; merchant?: string; categoryId?: number; }
export interface AssistantMemory { contextEnabled: boolean; learningEnabled: boolean; insightsEnabled?: boolean; apiReadEnabled?: boolean; entries: MemoryEntry[]; }

@Injectable({ providedIn: 'root' })
export class AssistantContext {
  private readonly changes = new Subject<'expense' | 'income' | 'category'>();
  readonly changes$ = this.changes.asObservable();
  notifyChange(kind: 'expense' | 'income' | 'category'): void { this.changes.next(kind); }
  contextEnabled = true;
  learningEnabled = false;
  insightsEnabled = false;
  apiReadEnabled = false;
  entries: MemoryEntry[] = [];
  private events: { event: string; at: string }[] = [];
  private route = '';
  private adapters = new Map<string, () => Omit<ScreenContext, 'route'>>();
  private key?: string;

  constructor(router: Router, private user: UserService) {
    this.setRoute(router.url || '');
    router.events?.subscribe(event => {
      if (event instanceof NavigationEnd) {
        this.setRoute(event.urlAfterRedirects);
        this.events = [];
      }
    });
  }

  private setRoute(url: string): void {
    const path = url.split(/[?#]/)[0].split('/').filter(Boolean)[0] || 'summary';
    this.route = ['summary', 'budget', 'accounts', 'cards', 'reports', 'annual-savings'].includes(path) ? path : '';
  }

  register(name: string, read: () => Omit<ScreenContext, 'route'>): () => void {
    this.adapters.set(name, read);
    return () => { if (this.adapters.get(name) === read) this.adapters.delete(name); };
  }

  snapshot(): ScreenContext | undefined {
    if (!this.contextEnabled) return undefined;
    const allowed: Record<string, string[]> = { budget: ['budget'], accounts: ['accounts'], cards: ['card-notifications'] };
    const adapter = (allowed[this.route] ?? []).map(name => this.adapters.get(name)).find(Boolean);
    return { route: this.route, ...adapter?.() };
  }

  record(event: 'review_started' | 'category_chosen' | 'review_completed' | 'review_cancelled' | 'navigation_requested'): void {
    if (this.contextEnabled) this.events = [...this.events, { event, at: new Date().toISOString() }].slice(-8);
  }

  promptContext(): object | undefined {
    if (!this.contextEnabled && !this.learningEnabled) return undefined;
    return { screen: this.snapshot(), recent: this.contextEnabled ? this.events : [],
      preferences: this.learningEnabled ? this.entries.slice(-4).map(e => e.text.slice(0, 100)) : [] };
  }

  private async storageKey(): Promise<string> {
    // Namespace only. Authorization remains the API's responsibility.
    const raw = await this.user.getUserTokenAsync();
    const payload = raw?.split('.')[1];
    if (!payload) throw new Error('Sessão indisponível');
    const parsed = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    const id = String(parsed.id ?? '');
    if (!/^\d+$/.test(id)) throw new Error('Sessão inválida');
    return 'budget_assistant_memory_v1_' + id;
  }

  async load(): Promise<void> {
    this.key = undefined; this.entries = []; this.learningEnabled = false; this.contextEnabled = true; this.insightsEnabled = false; this.apiReadEnabled = false;
    try {
      const key = await this.storageKey();
      const raw = await SecureStorage.get(key);
      const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as AssistantMemory | undefined;
      this.key = key;
      if (value && Array.isArray(value.entries)) {
        this.entries = value.entries.filter(e => (e.kind === 'preference' || e.kind === 'category') && typeof e.text === 'string').slice(-100);
        this.contextEnabled = value.contextEnabled !== false;
        this.learningEnabled = value.learningEnabled === true;
        this.insightsEnabled = value.insightsEnabled === true;
        this.apiReadEnabled = value.apiReadEnabled === true;
      }
    } catch { /* Memory remains unavailable until an authenticated session exists. */ }
  }

  async ownerId(): Promise<string | undefined> {
    try {
      const current = await this.storageKey();
      return current === this.key ? current.slice('budget_assistant_memory_v1_'.length) : undefined;
    } catch { return undefined; }
  }

  async readChat(): Promise<unknown> {
    const owner = await this.ownerId();
    if (!owner) return [];
    try {
      const raw = await SecureStorage.get('budget_ai_chat_v1_' + owner);
      return typeof raw === 'string' ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  async writeChat(messages: unknown, expectedOwner: string | undefined): Promise<void> {
    const owner = await this.ownerId();
    if (owner && owner === expectedOwner) await SecureStorage.set('budget_ai_chat_v1_' + owner, JSON.stringify(messages));
  }

  async save(): Promise<void> {
    const current = await this.storageKey();
    if (!this.key || current !== this.key) throw new Error('Sessão alterada');
    const value: AssistantMemory = { contextEnabled: this.contextEnabled, learningEnabled: this.learningEnabled,
      insightsEnabled: this.insightsEnabled, apiReadEnabled: this.apiReadEnabled, entries: this.entries.slice(-100) };
    await SecureStorage.set(this.key, JSON.stringify(value));
  }

  async add(kind: MemoryEntry['kind'], text: string): Promise<void> {
    if (!this.learningEnabled || !text.trim() || text.length > 200) return;
    this.entries = [...this.entries, { id: Date.now() + '-' + Math.random().toString(36).slice(2, 8), kind, text: text.trim(), at: new Date().toISOString() }].slice(-100);
    await this.save();
  }

  async rememberCategory(description: string, category: { id: number; name: string }): Promise<void> {
    const merchant = normalizeMerchant(description);
    if (!this.learningEnabled || !merchant || merchant.length > 100 || !Number.isSafeInteger(category.id) || category.id <= 0) return;
    const text = (description.trim() + ' → ' + category.name).slice(0, 200);
    const old = this.entries.filter(e => !(e.kind === 'category' && e.merchant === merchant));
    this.entries = [...old, { id: Date.now() + '-' + Math.random().toString(36).slice(2, 8), kind: 'category' as const,
      text, merchant, categoryId: category.id, at: new Date().toISOString() }].slice(-100);
    await this.save();
  }

  suggestedCategory(description: string, categories: { id: number }[]): number | undefined {
    if (!this.learningEnabled) return undefined;
    const merchant = normalizeMerchant(description);
    const entry = [...this.entries].reverse().find(e => e.kind === 'category' && e.merchant === merchant);
    return entry?.categoryId && categories.some(c => c.id === entry.categoryId) ? entry.categoryId : undefined;
  }

  editMemory(entry: MemoryEntry, text: string): void {
    entry.text = text.slice(0, 200);
    // Edited free text no longer proves the original merchant/category mapping.
    delete entry.merchant;
    delete entry.categoryId;
  }

  async remove(id: string): Promise<void> {
    this.entries = this.entries.filter(entry => entry.id !== id);
    await this.save();
  }
}

export function normalizeMerchant(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g, ' ');
}
