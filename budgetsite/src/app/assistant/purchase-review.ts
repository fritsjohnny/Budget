import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export interface AssistantPurchase {
  key: string;
  description: string;
  amount: number;
  date: Date | string;
  cardId?: number;
  cardName?: string;
  categoryId?: number;
}

export interface AssistantCategory { id: number; name: string; }
export interface ReviewItem extends AssistantPurchase { categoryId?: number; }
export type ReviewState = 'idle' | 'categorizing' | 'review' | 'confirmed' | 'cancelled';

export class PurchaseReview {
  state: ReviewState = 'idle';
  items: ReviewItem[] = [];
  categories: AssistantCategory[] = [];

  start(purchases: AssistantPurchase[], categories: AssistantCategory[]): void {
    this.categories = categories;
    const seen = new Set<string>();
    this.items = purchases.filter(p => {
      if (!p.key || !p.cardId || seen.has(p.key)) return false;
      seen.add(p.key);
      return true;
    }).map(p => ({
      ...p,
      categoryId: categories.some(c => c.id === p.categoryId) ? p.categoryId : undefined
    }));
    this.updateState();
  }

  get next(): ReviewItem | undefined { return this.items.find(p => !p.categoryId); }

  choose(id: number): void {
    if (!this.next || !this.categories.some(c => c.id === id)) return;
    this.next.categoryId = id;
    this.updateState();
  }

  skip(): void {
    if (!this.next) return;
    this.items = this.items.filter(p => p !== this.next);
    this.updateState();
  }

  confirm(explicit: boolean): boolean {
    if (!explicit || this.state !== 'review' || !this.items.length) return false;
    this.state = 'confirmed';
    return true;
  }

  cancel(): void { this.items = []; this.state = 'cancelled'; }

  private updateState(): void {
    this.state = !this.items.length ? 'idle' : this.next ? 'categorizing' : 'review';
  }
}

export interface AssistantCardBridge {
  refresh?(): Promise<void>;
  snapshot(): { purchases: AssistantPurchase[]; categories: AssistantCategory[] };
  open(key: string, categoryId: number, done: (success: boolean) => void): void;
}

@Injectable({ providedIn: 'root' })
export class BudgetAssistantService {
  bridge?: AssistantCardBridge;
  readonly ready = new BehaviorSubject<boolean>(false);
  register(bridge: AssistantCardBridge): void { this.bridge = bridge; this.ready.next(true); }
  unregister(bridge: AssistantCardBridge): void {
    if (this.bridge === bridge) { this.bridge = undefined; this.ready.next(false); }
  }
}
