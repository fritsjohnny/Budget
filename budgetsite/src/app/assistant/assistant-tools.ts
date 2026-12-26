import { backendSources, frontendSources } from './assistant-sources';
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, forkJoin } from 'rxjs';
import { ApiUrls } from '../common/api-urls';
import { AssistantAction } from './local-model';
import sourceIndex from '../../assets/assistant-source.json';
import { DraftCatalog, ImageDraft } from './image-drafts';
import { BudgetTotals } from '../models/budgettotals';
import { monthReference } from './projection';
import { buildInsights, DueExpense, ExpenseSample, localDay, LocalInsight, unusualExpenses } from './insights';
import { ReconciliationPreview, ReconciliationRequest } from './reconciliation';
import { ForecastReader } from './forecast-reader';
import { buildReadCatalog } from './agent-catalog';

@Injectable({ providedIn: 'root' })
export class AssistantTools {
  constructor(private http: HttpClient) {}
  async previewRecord(action: Extract<AssistantAction, { action: 'propose_record' }>): Promise<{
    token: string; state: { kind: string; id: number; reference: string; description: string; amount: number; version: string };
  }> {
    const { action: _, ...request } = action;
    return firstValueFrom(this.http.post<any>(ApiUrls.baseUrl + 'assistant/records/preview', request));
  }
  async confirmRecord(token: string): Promise<{ undoToken: string | null }> {
    return firstValueFrom(this.http.post<{ undoToken: string | null }>(ApiUrls.baseUrl + 'assistant/records/confirm', { token, confirmed: true }));
  }
  async undoRecord(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/records/undo', { token, confirmed: true }));
  }
  async previewReconciliation(request: ReconciliationRequest): Promise<ReconciliationPreview> {
    return firstValueFrom(this.http.post<ReconciliationPreview>(ApiUrls.baseUrl + 'assistant/reconciliation/preview', request));
  }
  async confirmReconciliation(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/reconciliation/confirm', { token, confirmed: true }));
  }
  async previewMovement(action: Extract<AssistantAction, { action: 'propose_movement' }>): Promise<{
    token: string; state: { description: string; remaining: number | null; account: { name: string; balance: number };
      target: { name: string } | null }; grossAmount: number | null;
  }> {
    const { action: _, ...request } = action;
    return firstValueFrom(this.http.post<any>(ApiUrls.baseUrl + 'assistant/movements/preview', request));
  }
  async confirmMovement(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/movements/confirm', { token, confirmed: true }));
  }
  async insights(now = new Date()): Promise<LocalInsight[]> {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    const today = localDay(now), through = localDay(end);
    const reference = today.slice(0, 7).replace('-', '');
    const historyRefs = [1, 2, 3].map(offset => {
      const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      return String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0');
    });
    const result = await firstValueFrom(forkJoin({
      due: this.http.get<DueExpense[]>(ApiUrls.expenses + '/DueDateRange', { params: { initialDate: today, finalDate: through } }),
      totals: this.http.get<BudgetTotals>(ApiUrls.budgetTotals + 'reference=' + reference),
      current: this.http.get<ExpenseSample[]>(ApiUrls.expenses + '/reference2/' + reference),
      history: forkJoin(historyRefs.map(ref => this.http.get<ExpenseSample[]>(ApiUrls.expenses + '/reference2/' + ref)))
    }));
    return [...buildInsights(today, through, result.due, result.totals), ...unusualExpenses(result.current, ([] as ExpenseSample[]).concat(...result.history))];
  }
  async projection(reference: string, count: number): Promise<BudgetTotals[]> {
    if (count < 1 || count > 12) throw new Error('Período inválido');
    return Promise.all(Array.from({ length: count }, (_, i) => firstValueFrom(
      this.http.get<BudgetTotals>(ApiUrls.budgetTotals + 'reference=' + monthReference(reference, i))
    )));
  }
  async previewCategory(action: Extract<AssistantAction, { action: 'propose_category' }>): Promise<{
    token: string; plan: { operation: string; id: number | null; name: string | null; previousName: string | null };
  }> {
    const sql = action.operation === 'insert' ? 'INSERT INTO Categories (Name) VALUES (@name)' :
      action.operation === 'update' ? 'UPDATE Categories SET Name = @name WHERE Id = @id' : 'DELETE FROM Categories WHERE Id = @id';
    return firstValueFrom(this.http.post<any>(ApiUrls.baseUrl + 'assistant/mutations/preview', { sql, id: action.id, name: action.name }));
  }
  async confirmCategory(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/mutations/confirm', { token, confirmed: true }));
  }
  async previewAdjustment(action: Extract<AssistantAction, { action: 'propose_adjustment' }>): Promise<{
    token: string; state: { kind: string; id: number; reference: string; description: string | null; amount: number; settled: number; linkedId: number | null };
    delta: number; newAmount: number;
  }> {
    return firstValueFrom(this.http.post<any>(ApiUrls.baseUrl + 'assistant/adjustments/preview', {
      kind: action.kind, id: action.id, delta: action.delta
    }));
  }
  async confirmAdjustment(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/adjustments/confirm', { token, confirmed: true }));
  }
  async previewEntry(action: Extract<AssistantAction, { action: 'propose_entry' }>): Promise<{ token: string; category: string | null; account: string | null }> {
    const { action: _, ...entry } = action;
    return firstValueFrom(this.http.post<any>(ApiUrls.baseUrl + 'assistant/entries/preview', entry));
  }
  async confirmEntry(token: string): Promise<void> {
    await firstValueFrom(this.http.post(ApiUrls.baseUrl + 'assistant/entries/confirm', { token, confirmed: true }));
  }
  async catalog(): Promise<DraftCatalog> {
    const result = await firstValueFrom(forkJoin({
      cards: this.http.get<{ id: number; name: string }[]>(ApiUrls.cards),
      accounts: this.http.get<{ id: number; name: string }[]>(ApiUrls.accounts),
      categories: this.http.get<{ id: number; name: string }[]>(ApiUrls.categories)
    }));
    const names = (items: { id: number; name: string }[]) => items.map(({ id, name }) => ({ id, name }));
    return { cards: names(result.cards), accounts: names(result.accounts), categories: names(result.categories) };
  }

  async cardCandidates(draft: ImageDraft): Promise<{ description?: string; amount: number; date: string }[]> {
    if (!draft.cardId || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) throw new Error('Data ou cartão inválido');
    const date = new Date(draft.date + 'T12:00:00Z');
    if (Number.isNaN(date.getTime())) throw new Error('Data inválida');
    const ref = (offset: number) => {
      const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
      return String(d.getUTCFullYear()) + String(d.getUTCMonth() + 1).padStart(2, '0');
    };
    const rows = await firstValueFrom(this.http.get<any[]>(ApiUrls.cardspostings + '/references?InitialReference=' +
      ref(-1) + '&FinalReference=' + ref(1) + '&CategoryId=0&Others=false'));
    return rows.filter(row => row.cardId === draft.cardId);
  }
  async execute(action: Extract<AssistantAction, { action: 'tool' }>, advanced = false): Promise<string> {
    if (!buildReadCatalog(true, advanced).some(tool => tool.name === action.name)) throw new Error('Ferramenta indisponível');
    const base = ApiUrls.baseUrl + 'assistant/';
    let result: unknown;
    switch (action.name) {
      case 'forecast':
        if (!action.reference) throw new Error('Referência inválida');
        result = { source: 'Budget totals my*', limitation: 'Fluxos mensais previstos já calculados pelo Budget. Não extrapola CDI nem representa saldo bancário.',
          months: await new ForecastReader(this.http).read(action.reference, action.months ?? 1) }; break;
      case 'budget_records': {
        if (!action.reference || !action.kind) throw new Error('Consulta inválida');
        const endpoint = action.kind === 'expense' ? ApiUrls.expenses : ApiUrls.incomes;
        const rows = await firstValueFrom(this.http.get<any[]>(endpoint + '/reference2/' + action.reference));
        result = { reference: action.reference, kind: action.kind, total: rows.length, records: rows.slice(0, 50).map(r => ({
          id: r.id, description: r.description, reference: r.reference, categoryId: r.categoryId,
          cardId: r.cardId, accountId: r.accountId, amount: action.kind === 'expense' ? r.toPay : r.toReceive,
          remaining: r.remaining, dueDate: r.dueDate, receiptDate: r.receiptDate, parcelNumber: r.parcelNumber, parcels: r.parcels
        })) }; break;
      }
      case 'accounts': {
        const rows = await firstValueFrom(this.http.get<any[]>(ApiUrls.accounts));
        result = rows.filter(r => !r.disabled).map(r => ({ id: r.id, name: r.name, currentBalance: r.currentBalance })); break;
      }
      case 'cards': {
        const rows = await firstValueFrom(this.http.get<any[]>(ApiUrls.cards));
        result = rows.filter(r => !r.disabled).map(r => ({ id: r.id, name: r.name, closingDay: r.closingDay, dueDay: r.dueDay })); break;
      }
      case 'categories': {
        const rows = await firstValueFrom(this.http.get<any[]>(ApiUrls.categories));
        result = rows.map(r => ({ id: r.id, name: r.name })); break;
      }
      case 'yields': {
        if (!action.reference) throw new Error('Referência inválida');
        const rows = await firstValueFrom(this.http.get<any[]>(ApiUrls.accountsyields + '/' + action.reference));
        result = { source: 'Lançamentos de rendimento retornados pelo Budget', reference: action.reference, total: rows.length, records: rows.slice(0, 50).map(r => ({
          accountId: r.accountId, account: r.account, date: r.date, amount: r.amount, dayTotal: r.dayTotal, runningTotal: r.runningTotal
        })) }; break;
      }
      case 'projection':
        if (!action.reference || !action.months) throw new Error('Período inválido');
        result = await this.projection(action.reference, action.months); break;
      case 'front_source': {
        if (!action.source || !frontendSources.includes(action.source)) throw new Error('Fonte inválida');
        const source = (sourceIndex.sources as Record<string, string>)[action.source];
        if (typeof source !== 'string') throw new Error('Fonte inválida');
        const offset = action.offset || 0;
        if (offset > source.length) throw new Error('Posição inválida');
        result = { revision: sourceIndex.revision, offset, nextOffset: offset + 3000 < source.length ? offset + 3000 : null,
          source: source.slice(offset, offset + 3000) }; break;
      }
      case 'tools': result = await firstValueFrom(this.http.get(base + 'tools')); break;
      case 'diagnostics': result = await firstValueFrom(this.http.get(base + 'diagnostics')); break;
      case 'source':
        if (!action.source || !backendSources.includes(action.source)) throw new Error('Fonte inválida');
        result = await firstValueFrom(this.http.get(base + 'source/' + action.source + '?offset=' + (action.offset || 0))); break;
      case 'query': result = await firstValueFrom(this.http.post(base + 'query', { sql: action.sql, parameters: action.parameters })); break;
    }
    const serialized = JSON.stringify(result);
    return serialized.length <= 6000 ? serialized : JSON.stringify({ error: 'Resultado grande. Restrinja a consulta.' });
  }
}

export { technicalReport, makeToolEvidence } from './technical-report';
export { ToolEvidence } from './technical-report';
