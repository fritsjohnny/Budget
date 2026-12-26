import { BudgetTotals } from '../models/budgettotals';

export interface DueExpense { dueDate: string | null; remaining: number; }
export interface LocalInsight { kind: 'due' | 'margin' | 'summary' | 'unusual'; text: string; }
export interface ExpenseSample { categoryId?: number; toPay: number; }

export function localDay(date: Date): string {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

// The caller supplies already authorized Budget data. No writes or model calls.
export function buildInsights(today: string, through: string, due: DueExpense[], totals: BudgetTotals): LocalInsight[] {
  const result: LocalInsight[] = [];
  const brl = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const upcoming = due.filter(x => x.dueDate && x.dueDate.slice(0, 10) >= today &&
    x.dueDate.slice(0, 10) <= through && Number.isFinite(x.remaining) && x.remaining > 0);
  if (upcoming.length) result.push({ kind: 'due', text: upcoming.length + ' conta(s) vencem nos próximos 7 dias, somando ' +
    brl(upcoming.reduce((sum, row) => sum + row.remaining, 0)) + '.' });
  if (Number.isFinite(totals.myIncomesWithoutYields) && Number.isFinite(totals.myExpenses)) {
    const margin = Math.round(totals.myIncomesWithoutYields * 100) - Math.round(totals.myExpenses * 100);
    if (margin < 0) result.push({ kind: 'margin', text: 'A previsão mensal indica déficit sem usar rendimentos.' });
    else if (margin < Math.round(totals.myExpenses * 10))
      result.push({ kind: 'margin', text: 'A margem mensal prevista está abaixo de 10% das despesas.' });
    result.push({ kind: 'summary', text: 'Previsão mensal sem rendimentos: receitas ' + brl(totals.myIncomesWithoutYields) +
      ', despesas ' + brl(totals.myExpenses) + ' e saldo ' + brl(margin / 100) + '.' });
  }
  return result;
}

// Compare monthly amounts within each category against previous individual expenses.
// Insufficient history yields no alert. No description or record ID is included.
export function unusualExpenses(current: ExpenseSample[], history: ExpenseSample[]): LocalInsight[] {
  const amounts = new Map<number, number[]>();
  for (const row of history) {
    if (!Number.isSafeInteger(row.categoryId) || !Number.isFinite(row.toPay) || row.toPay <= 0) continue;
    const values = amounts.get(row.categoryId!) ?? [];
    values.push(row.toPay); amounts.set(row.categoryId!, values);
  }
  let count = 0;
  for (const row of current) {
    const values = amounts.get(row.categoryId!);
    if (!values || values.length < 5 || !Number.isFinite(row.toPay) || row.toPay <= 0) continue;
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    if (row.toPay >= median * 3) count++;
  }
  return count ? [{ kind: 'unusual', text: count + ' despesa(s) estão acima de três vezes o valor mediano da categoria nos meses anteriores.' }] : [];
}
