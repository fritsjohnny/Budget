import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { firstValueFrom, forkJoin } from 'rxjs';
import { ApiUrls } from '../common/api-urls';
import { BudgetTotals } from '../models/budgettotals';
import { monthReference } from './projection';

export interface ForecastMonth {
  reference: string;
  incomeWithoutYield: number;
  expenses: number;
  yieldAmount: number;
  balanceWithoutYield: number;
  balanceWithYield: number;
  margin: 'negative' | 'low' | 'ok';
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
    return reference + ' — receitas sem rendimento ' + currency.format(month.incomeWithoutYield) +
      ', despesas ' + currency.format(month.expenses) + ', rendimento informado ' + currency.format(month.yieldAmount) +
      '. Saldo mensal sem rendimento ' + currency.format(month.balanceWithoutYield) +
      ', com rendimento ' + currency.format(month.balanceWithYield) + ' (' + labels[month.margin] + ' sem rendimento).';
  });
  return lines.join('\n') + '\nSão fluxos mensais do Budget, sem saldo bancário inicial. O leitor não extrapola CDI futuro.';
}

@Injectable({ providedIn: 'root' })
export class ForecastReader {
  constructor(private http: HttpClient) {}

  async read(reference: string, count: number): Promise<ForecastMonth[]> {
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new Error('Período inválido');
    const refs = Array.from({ length: count }, (_, i) => monthReference(reference, i));
    const totals = await firstValueFrom(forkJoin(refs.map(ref =>
      this.http.get<BudgetTotals>(ApiUrls.budgetTotals + 'reference=' + ref)
    )));
    return totals.map((total, i) => forecastMonth(refs[i], total));
  }
}
