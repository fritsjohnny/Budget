import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { catchError, firstValueFrom, forkJoin, of } from 'rxjs';
import { ApiUrls } from '../common/api-urls';
import { BudgetTotals } from '../models/budgettotals';
import { monthReference } from './projection';
import { AccountsYieldsDto } from '../models/accountsyields.model';

export interface ForecastMonth {
  reference: string;
  incomeWithoutYield: number;
  expenses: number;
  yieldAmount: number;
  balanceWithoutYield: number;
  balanceWithYield: number;
  margin: 'negative' | 'low' | 'ok';
  yieldProjection?: YieldProjection;
}

export interface YieldProjection {
  status: 'estimated' | 'unavailable';
  estimatedTotal?: number;
  estimatedBalance?: number;
  reason?: string;
  accounts?: { accountId: number; remaining: number }[];
}

// Calendar dates are UTC day numbers so DST cannot change the day/weekday.
function dayNumber(value: string | Date): number | null {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  const key = typeof value === 'string' ? value.slice(0, 10) :
    [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const date = new Date(key + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key ? date.getTime() / 86400000 : null;
}

function referenceDay(reference: string): number {
  monthReference(reference, 0);
  return dayNumber(reference.slice(0, 4) + '-' + reference.slice(4) + '-01')!;
}

function weekday(day: number): number { return new Date(day * 86400000).getUTCDay(); }
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Estimate each account's posted yield by observed weekday, including days with no posting.
 * Budget totals remain authoritative. Never add an estimate to totals when their yield
 * cannot be reconciled with the account postings (which may include other people's funds).
 */
export function projectYield(reference: string, month: ForecastMonth, rows: AccountsYieldsDto[], today: Date): YieldProjection {
  const unavailable = (reason: string): YieldProjection => ({ status: 'unavailable', reason });
  const first = referenceDay(reference), end = referenceDay(monthReference(reference, 1));
  const now = dayNumber(today);
  if (now == null || now >= end) return unavailable('Referência encerrada; o Budget informa o valor realizado.');
  if (!Array.isArray(rows)) return unavailable('Histórico de rendimentos indisponível.');
  const byAccount = new Map<number, Map<number, number>>();
  const currentAccounts = new Set<number>();
  let posted = 0;
  for (const row of rows) {
    const day = dayNumber(row.date), amount = Number(row.amount);
    if (day == null || !Number.isSafeInteger(row.accountId) || !Number.isFinite(amount) || amount < 0)
      return unavailable('Histórico de rendimentos inválido.');
    if (day > now || day >= end) continue;
    const cents = Math.round(amount * 100);
    if (day >= first) { posted += cents; if (cents > 0) currentAccounts.add(row.accountId); }
    let days = byAccount.get(row.accountId);
    if (!days) { days = new Map(); byAccount.set(row.accountId, days); }
    days.set(day, (days.get(day) || 0) + cents);
  }
  if (posted !== Math.round(month.yieldAmount * 100))
    return unavailable('O rendimento do Budget difere dos créditos das contas; não é seguro somar uma estimativa.');
  if (posted === 0)
    return unavailable('Sem créditos na referência para conferir quais contas compõem o rendimento próprio.');
  const accounts: { accountId: number; remaining: number }[] = [];
  let remaining = 0;
  for (const [accountId, days] of byAccount) {
    const dates = [...days.keys()].sort((a, b) => a - b);
    if (!dates.length || now - dates[dates.length - 1] > 14) continue;
    if (!currentAccounts.has(accountId))
      return unavailable('Há contas recentes sem crédito próprio verificável nesta referência.');
    if (dates.filter(day => (days.get(day) || 0) > 0).length < 3)
      return unavailable('Histórico insuficiente para estimar por dia da semana.');
    const start = Math.max(dates[0], now - 55);
    const samples: number[][] = Array.from({ length: 7 }, () => []);
    for (let day = start; day <= now; day++) samples[weekday(day)].push(days.get(day) || 0);
    const next = Math.max(first, now);
    let accountRemaining = 0;
    for (let day = next; day < end; day++) {
      if (day === now && days.has(day)) continue;
      const sample = samples[weekday(day)];
      if (sample.length < 2) return unavailable('Histórico insuficiente para estimar por dia da semana.');
      accountRemaining += median(sample);
    }
    remaining += accountRemaining;
    accounts.push({ accountId, remaining: accountRemaining / 100 });
  }
  if (!accounts.length) return unavailable('Sem histórico recente suficiente por conta.');
  const total = posted + remaining;
  return { status: 'estimated', estimatedTotal: total / 100,
    estimatedBalance: (Math.round(month.balanceWithoutYield * 100) + total) / 100, accounts };
}

// Budget totals already exclude compensated third-party values in the my* fields.
// The SQL function behind BudgetTotals is not versioned here. Treat myYields
// as the yield reported by Budget for that reference, not a CDI extrapolation.
// These are monthly net flows, not account balances.
export function forecastMonth(reference: string, totals: BudgetTotals): ForecastMonth {
  monthReference(reference, 0);
  const { myIncomesWithoutYields, myExpenses, myYields, myIncomes } = totals;
  if (![myIncomesWithoutYields, myExpenses, myYields, myIncomes].every(Number.isFinite)) {
    throw new Error('Totais de orçamento indisponíveis');
  }
  const cents = (n: number) => Math.round(n * 100);
  const without = cents(myIncomesWithoutYields) - cents(myExpenses);
  // Match the Budget screen's final balance, which uses myIncomes.
  const withYield = cents(myIncomes) - cents(myExpenses);
  return {
    reference,
    incomeWithoutYield: cents(myIncomesWithoutYields) / 100,
    expenses: cents(myExpenses) / 100,
    yieldAmount: cents(myYields) / 100,
    balanceWithoutYield: without / 100,
    balanceWithYield: withYield / 100,
    // Assess the margin without using yields to cover a deficit.
    margin: without < 0 ? 'negative' : without < Math.max(0, cents(myExpenses)) * 0.1 ? 'low' : 'ok'
  };
}

// Render the verified API result directly, without asking the model to reproduce amounts.
export function formatForecast(months: ForecastMonth[]): string {
  const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  if (!months.length) throw new Error('Previsão indisponível');
  const labels = { negative: 'déficit', low: 'margem baixa', ok: 'margem positiva' };
  const lines = months.map(month => {
    monthReference(month.reference, 0);
    if (![month.incomeWithoutYield, month.expenses, month.yieldAmount,
      month.balanceWithoutYield, month.balanceWithYield].every(Number.isFinite) || !labels[month.margin]) {
      throw new Error('Previsão inválida');
    }
    const reference = month.reference.slice(4) + '/' + month.reference.slice(0, 4);
    let projection = '';
    if (month.yieldProjection?.status === 'estimated') {
      const p = month.yieldProjection;
      if (![p.estimatedTotal, p.estimatedBalance].every(Number.isFinite)) throw new Error('Estimativa inválida');
      projection = ' Estimativa até o fim do mês pelo histórico de cada conta e dia da semana: rendimento ' +
        currency.format(p.estimatedTotal!) + ', saldo ' + currency.format(p.estimatedBalance!) + '. ' +
        'É uma estimativa, sem previsão de feriados, taxas futuras ou mudanças de saldo.';
    } else if (month.yieldProjection) {
      projection = ' Estimativa adicional indisponível. ' + (month.yieldProjection.reason || '');
    }
    return reference + ' — receitas sem rendimento ' + currency.format(month.incomeWithoutYield) +
      ', despesas ' + currency.format(month.expenses) + ', rendimento informado ' + currency.format(month.yieldAmount) +
      '. Saldo mensal sem rendimento ' + currency.format(month.balanceWithoutYield) +
      ', com rendimento informado ' + currency.format(month.balanceWithYield) + ' (' + labels[month.margin] + ' sem rendimento).' + projection;
  });
  return lines.join('\n') + '\nSão fluxos mensais do Budget, sem saldo bancário inicial. O leitor não extrapola CDI futuro.';
}

@Injectable({ providedIn: 'root' })
export class ForecastReader {
  constructor(private http: HttpClient) {}

  async read(reference: string, count: number, today = new Date()): Promise<ForecastMonth[]> {
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new Error('Período inválido');
    const refs = Array.from({ length: count }, (_, i) => monthReference(reference, i));
    const current = String(today.getFullYear()) + String(today.getMonth() + 1).padStart(2, '0');
    const historyRefs = refs.some(ref => ref >= current) ?
      [...new Set([...[-3, -2, -1, 0].map(offset => monthReference(current, offset)), ...refs.filter(ref => ref >= current)])] : [];
    const [totals, history] = await Promise.all([
      firstValueFrom(forkJoin(refs.map(ref => this.http.get<BudgetTotals>(ApiUrls.budgetTotals + 'reference=' + ref)))),
      historyRefs.length ? firstValueFrom(forkJoin(historyRefs.map(ref =>
        this.http.get<AccountsYieldsDto[]>(ApiUrls.accountsyields + '/' + ref)
      )).pipe(catchError(() => of(null)))) : Promise.resolve([] as AccountsYieldsDto[][])
    ]);
    const rows = history?.flat();
    return totals.map((total, i) => {
      const month = forecastMonth(refs[i], total);
      month.yieldProjection = rows ? projectYield(refs[i], month, rows, today) :
        { status: 'unavailable', reason: 'Não foi possível consultar o histórico por conta.' };
      return month;
    });
  }
}
