import { BudgetTotals } from '../models/budgettotals';

export interface ProjectionMonth {
  reference: string;
  income: number;
  expenses: number;
  recordedYield: number;
  scenario: number;
  balanceWithoutYield: number;
  balanceWithYield: number;
  margin: 'negative' | 'low' | 'ok';
}

export function monthReference(start: string, offset: number): string {
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(start)) throw new Error('Referência inválida');
  const date = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(4)) - 1 + offset, 1));
  return String(date.getUTCFullYear()) + String(date.getUTCMonth() + 1).padStart(2, '0');
}

export function projectMonths(start: string, totals: BudgetTotals[], initial: number, cost = 0, installments = 1): ProjectionMonth[] {
  if (![initial, cost, installments].every(Number.isFinite) || cost < 0 || !Number.isInteger(installments) || installments < 1 || installments > 360)
    throw new Error('Simulação inválida');
  let without = Math.round(initial * 100), withYield = without;
  const cents = Math.round(cost * 100);
  const base = Math.floor(cents / installments), remainder = cents % installments;
  return totals.map((t, i) => {
    if (![t.myIncomesWithoutYields, t.myExpenses, t.myYields].every(Number.isFinite)) throw new Error('Totais inválidos');
    const scenario = i < installments ? base + (i < remainder ? 1 : 0) : 0;
    const net = Math.round(t.myIncomesWithoutYields * 100) - Math.round(t.myExpenses * 100) - scenario;
    without += net;
    withYield += net + Math.round(t.myYields * 100);
    return { reference: monthReference(start, i), income: t.myIncomesWithoutYields, expenses: t.myExpenses,
      recordedYield: t.myYields, scenario: scenario / 100, balanceWithoutYield: without / 100,
      balanceWithYield: withYield / 100, margin: without < 0 ? 'negative' : without < t.myExpenses * 10 ? 'low' : 'ok' };
  });
}
