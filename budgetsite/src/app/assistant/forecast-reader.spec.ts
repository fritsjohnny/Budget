/// <reference types="jasmine" />
import { HttpClient } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { BudgetTotals } from '../models/budgettotals';
import { ForecastReader, forecastMonth, formatForecast } from './forecast-reader';

function totals(overrides: Partial<BudgetTotals> = {}): BudgetTotals {
  return {
    myExpenses: 1000, myExpensesPerc: 0, othersExpenses: 900, othersExpensesPerc: 0,
    myIncomes: 1150, myIncomesPerc: 0, othersIncomes: 900, othersIncomesPerc: 0,
    myYields: 50, myYieldsPerc: 0, myIncomesWithoutYields: 1100,
    myIncomesWithoutYieldsPerc: 0, ...overrides
  };
}

describe('ForecastReader', () => {
  it('usa apenas valores próprios e não soma rendimentos duas vezes', () => {
    const month = forecastMonth('202612', totals());
    expect(month.balanceWithoutYield).toBe(100);
    expect(month.balanceWithYield).toBe(150);
    expect(month.yieldAmount).toBe(50);
    expect(month.margin).toBe('ok');
  });

  it('avalia déficit e margem sem usar rendimento para cobrir despesas', () => {
    const month = forecastMonth('202612', totals({
      myIncomesWithoutYields: 950, myIncomes: 1000, myYields: 50
    }));
    expect(month.balanceWithYield).toBe(0);
    expect(month.balanceWithoutYield).toBe(-50);
    expect(month.margin).toBe('negative');
    expect(forecastMonth('202612', totals({ myIncomesWithoutYields: 1050, myIncomes: 1100 })).margin).toBe('low');
  });

  it('consulta referências consecutivas incluindo mudança de ano', async () => {
    const urls: string[] = [];
    const http = { get: (url: string) => { urls.push(url); return of(totals()); } } as unknown as HttpClient;
    const result = await new ForecastReader(http).read('202612', 2);
    expect(result.map(m => m.reference)).toEqual(['202612', '202701']);
    expect(urls[0]).toContain('reference=202612');
    expect(urls[1]).toContain('reference=202701');
  });

  it('não transforma falha ou totais ausentes em saldo zero', async () => {
    const http = { get: () => throwError(() => new Error('offline')) } as unknown as HttpClient;
    await expectAsync(new ForecastReader(http).read('202612', 2)).toBeRejected();
    expect(() => forecastMonth('202612', totals({ myYields: NaN }))).toThrow();
    await expectAsync(new ForecastReader(http).read('202613', 1)).toBeRejected();
    await expectAsync(new ForecastReader(http).read('202612', 13)).toBeRejected();
  });

  it('apresenta diretamente os números verificados e explicita as limitações', () => {
    const text = formatForecast([forecastMonth('202612', totals())]);
    expect(text).toContain('12/2026');
    expect(text).toContain('Saldo mensal sem rendimento');
    expect(text).toContain('com rendimento');
    expect(text).toContain('150,00');
    expect(text).toContain('sem saldo bancário inicial');
    expect(text).toContain('não extrapola CDI futuro');
    expect(() => formatForecast([])).toThrow();
    expect(() => formatForecast([{ ...forecastMonth('202612', totals()), yieldAmount: NaN }])).toThrow();
  });
});
