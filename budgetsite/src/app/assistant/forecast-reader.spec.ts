/// <reference types="jasmine" />
import { HttpClient } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { BudgetTotals } from '../models/budgettotals';
import { ForecastReader, forecastMonth, formatForecast, projectYield } from './forecast-reader';
import { AccountsYieldsDto } from '../models/accountsyields.model';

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
    const http = { get: (url: string) => { urls.push(url); return of(url.includes('accountspostings/yields') ? [] : totals()); } } as unknown as HttpClient;
    const result = await new ForecastReader(http).read('202612', 2, new Date(2026, 11, 14));
    expect(result.map(m => m.reference)).toEqual(['202612', '202701']);
    expect(urls[0]).toContain('reference=202612');
    expect(urls[1]).toContain('reference=202701');
  });

  it('estima separadamente os dias e as contas, sem duplicar o realizado', () => {
    const rows: AccountsYieldsDto[] = [];
    for (let d = new Date('2026-11-16T00:00:00Z'); d <= new Date('2026-12-14T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
      const day = d.getUTCDay(), date = d.toISOString().slice(0, 10);
      const add = (accountId: number, amount: number) => rows.push({ accountId, date, amount } as AccountsYieldsDto);
      if (day !== 0 && day !== 6) add(1, day === 1 ? 20 : 10);
      add(2, 5);
    }
    const month = forecastMonth('202612', totals({ myYields: 190, myIncomes: 1290 }));
    const projection = projectYield('202612', month, rows, new Date(2026, 11, 14));
    expect(projection.status).toBe('estimated');
    expect(projection.accounts).toEqual([{ accountId: 1, remaining: 150 }, { accountId: 2, remaining: 85 }]);
    expect(projection.estimatedTotal).toBe(425);
    expect(projection.estimatedBalance).toBe(525);
    expect(formatForecast([{ ...month, yieldProjection: projection }])).toContain('dia da semana');
  });

  it('não soma projeção sem conciliar terceiros, com histórico inválido ou insuficiente', () => {
    const month = forecastMonth('202612', totals());
    const rows = [{ accountId: 1, date: '2026-12-01', amount: 50 }] as AccountsYieldsDto[];
    expect(projectYield('202612', month, rows, new Date(2026, 11, 14)).status).toBe('unavailable');
    expect(projectYield('202612', month, [{ ...rows[0], amount: 49 }], new Date(2026, 11, 14)).reason).toContain('difere');
    expect(projectYield('202612', month, [{ ...rows[0], date: '2026-02-30' }], new Date(2026, 11, 14)).status).toBe('unavailable');
    expect(projectYield('202612', month, rows, new Date(2027, 0, 1)).reason).toContain('encerrada');
  });

  it('preserva totais se a consulta de histórico falhar e explica a limitação', async () => {
    const http = { get: (url: string) => url.includes('accountspostings/yields') ? throwError(() => new Error('offline')) : of(totals()) } as unknown as HttpClient;
    const result = await new ForecastReader(http).read('202612', 1, new Date(2026, 11, 14));
    expect(result[0].yieldProjection?.status).toBe('unavailable');
    expect(formatForecast(result)).toContain('Não foi possível consultar');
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
