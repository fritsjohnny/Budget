/// <reference types="jasmine" />

import { ChangeDetectorRef } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatDialogRef } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import { Messenger } from 'src/app/common/messenger';
import { AccountPostingsComponent } from '../accountpostings.component';
import { AccountsPostings } from 'src/app/models/accountspostings.model';
import { AccountPostingsDialog } from './accountpostings-dialog';
import { AccountApplicationsService } from 'src/app/services/accountapplications/accountapplications.service';
import { AccountPostingsService } from 'src/app/services/accountpostings/accountpostings.service';
import { AccountService } from 'src/app/services/account/account.service';
import { YieldService } from 'src/app/services/yield/yield.service';

describe('AccountPostings saldo líquido na edição', () => {
  function createPosting(overrides: Partial<AccountsPostings> = {}): AccountsPostings {
    return {
      id: 12,
      accountId: 1,
      date: new Date('2026-08-18T00:00:00'),
      reference: '202608',
      position: 12,
      description: 'Rendimento',
      amount: 0.98,
      remaining: 0,
      runningAmount: 2032.44,
      note: null,
      type: 'Y',
      totalBalance: 0,
      totalGrossBalance: 2041.84,
      grossAmount: 1.26,
      totalYields: 12.41,
      lastYield: 0.98,
      originalAmount: 0.98,
      originalGrossAmount: 1.26,
      ...overrides,
    };
  }

  it('envia para a edição o mesmo saldo líquido mostrado na lista', () => {
    let dialogData: AccountsPostings | undefined;

    const component = Object.create(AccountPostingsComponent.prototype) as any;
    component.modernLayout = true;
    component.accountId = 1;
    component.cdr = { markForCheck: () => undefined };
    component.reference = '202608';
    component.accountsList = [];
    component.incomes = [];
    component.expenses = [];
    component.accountpostings = [];
    component.totalForYieldsDialog = 0;
    component.totalPreviousYield = 0;
    component.lastYield = 0;
    component.totalBalance = 0;
    component.currentBalance = 0;
    component.currentGrossBalance = 0;
    component.totalGrossBalance = 0;
    component.accountUpdated = { emit: () => undefined };
    component.dialog = {
      open: (_dialogComponent: unknown, config: { data: AccountsPostings }) => {
        dialogData = config.data;
        return { afterClosed: () => of(null) };
      },
    } as unknown as MatDialog;

    component.editOrDelete(createPosting(), null);

    expect(dialogData?.totalBalance).toBe(2032.44);
  });

  it('mantém o saldo calculado no FormControl durante a inclusão', () => {
    const posting = createPosting({ editing: false, totalBalance: 0 });
    const component = new AccountPostingsDialog(
      {} as MatDialog,
      {} as MatDialogRef<AccountPostingsDialog>,
      posting,
      {} as ChangeDetectorRef,
      {} as YieldService,
      { readByAccount: () => of([]) } as unknown as AccountApplicationsService,
      {} as AccountPostingsService,
      {} as AccountService,
      {} as Messenger
    );

    component.applicationDetails = [{
      accountApplicationId: 1,
      amount: 0.98,
      grossAmount: 1.26,
      totalGrossBalance: 2041.84,
      totalBalance: 2032.44,
      totalIOF: 0,
      totalIR: 9.40,
      iofElapsedDays: 0,
    }];

    component.recalculateApplicationTotals();

    expect(component.saldoLiquido).toBe(2032.44);
    expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(2032.44);
  });

  it('calcula o saldo líquido no FormControl durante a inclusão', async () => {
    const posting = createPosting({
      editing: false,
      date: new Date(),
      amount: 0,
      grossAmount: 0,
      totalBalance: 0,
      totalGrossBalance: 0,
      algorithmType: '1',
      currentBalanceForYield: 2031.46,
      currentGrossBalanceForYield: 2040.58,
      accountsList: [{ id: 1, name: 'Conta' }] as any,
    });

    const component = new AccountPostingsDialog(
      {} as MatDialog,
      {} as MatDialogRef<AccountPostingsDialog>,
      posting,
      { detectChanges: () => undefined } as unknown as ChangeDetectorRef,
      {
        suggestYield1: async () => ({
          grossYield: 1.26,
          netYield: 0.98,
          totalGross: 1.26,
          totalNet: 0.98,
          iofTotal: 0,
          irTotal: 0,
          totalAplicado: 0,
        }),
      } as unknown as YieldService,
      { readByAccount: () => of([]) } as unknown as AccountApplicationsService,
      {} as AccountPostingsService,
      {} as AccountService,
      {} as Messenger
    );

    await component.onTypeChange(true);

    expect(component.saldoLiquido).toBe(2032.44);
    expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(2032.44);
  });

  it('preserva a base líquida da conta quando há uma única aplicação', async () => {
    const posting = createPosting({
      editing: false,
      date: new Date(),
      amount: 0,
      grossAmount: 0,
      totalBalance: 0,
      totalGrossBalance: 0,
      algorithmType: '1',
      currentBalanceForYield: 10825.88,
      currentGrossBalanceForYield: 11032.34,
      accountsList: [{ id: 1, name: 'Nubank' }] as any,
    });
    let balancePassedToYield = 0;
    const application = {
      id: 1,
      dateApplied: new Date('2025-01-01T00:00:00'),
      amountApplied: 10000,
      disabled: false,
      maturityDate: null,
    } as any;

    const component = new AccountPostingsDialog(
      {} as MatDialog,
      {} as MatDialogRef<AccountPostingsDialog>,
      posting,
      { detectChanges: () => undefined } as unknown as ChangeDetectorRef,
      {
        suggestYield1: async (account: any) => {
          balancePassedToYield = account.totalBalance;
          return {
            grossYield: 6.73,
            netYield: 5.39,
            totalGross: 11039.07,
            totalNet: 10831.27,
            iofTotal: 0,
            irTotal: 1.34,
            totalAplicado: 10000,
          };
        },
      } as unknown as YieldService,
      { readByAccount: () => of([application]) } as unknown as AccountApplicationsService,
      {} as AccountPostingsService,
      {} as AccountService,
      {} as Messenger
    );
    component.accountApplications = [application];
    spyOn<any>(component, 'getApplicationGrossBalanceBefore').and.resolveTo(11032.34);
    spyOn<any>(component, 'getApplicationNetBalanceBefore').and.resolveTo(10825.87);
    spyOn<any>(component, 'getApplicationIofDaysBefore').and.resolveTo(224);

    await component.onTypeChange(true);

    expect(balancePassedToYield).toBe(10825.88);
    expect(component.saldoLiquido).toBe(10831.27);
    expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(10831.27);
  });

  for (const scenario of ['completo', 'indisponível', 'zerado']) {
    it(`usa o histórico individual de cada aplicação (histórico ${scenario})`, async () => {
      const applications = [
        { id: 1, dateApplied: new Date('2025-01-01T00:00:00'), amountApplied: 5000, disabled: false },
        { id: 2, dateApplied: new Date('2025-02-01T00:00:00'), amountApplied: 5000, disabled: false },
      ] as any[];
      const posting = createPosting({
        editing: false,
        date: new Date(),
        amount: 0,
        grossAmount: 0,
        totalBalance: 0,
        totalGrossBalance: 0,
        algorithmType: '1',
        currentBalanceForYield: 5825.87,
        currentGrossBalanceForYield: 11032.34,
        accountsList: [{ id: 1, name: 'Nubank' }] as any,
      });
      let grossBalancesPassedToYield: number[] = [];
      let netBalancesPassedToYield: number[] = [];
      const close = jasmine.createSpy('close');
      const component = new AccountPostingsDialog(
        {} as MatDialog,
        { close } as unknown as MatDialogRef<AccountPostingsDialog>,
        posting,
        { detectChanges: () => undefined } as unknown as ChangeDetectorRef,
        {
          suggestYieldMultipleApplications: async (_account: any, inputs: any[]) => {
            grossBalancesPassedToYield = inputs.map(item => item.grossBalanceBefore);
            netBalancesPassedToYield = inputs.map(item => item.netBalanceBefore);
            const applicationDetails = inputs.map(item => ({
              accountApplicationId: item.application.id,
              amount: 0.01,
              grossAmount: 0.02,
              totalGrossBalance: item.grossBalanceBefore + 0.02,
              totalBalance: item.netBalanceBefore + 0.01,
              totalIOF: 0,
              totalIR: 0,
              iofElapsedDays: item.iofElapsedDays,
            }));
            return { applicationDetails };
          },
        } as unknown as YieldService,
        { readByAccount: () => of(applications) } as unknown as AccountApplicationsService,
        {
          getHistoricalApplicationBalance: (id: number) => {
            if (id === 2) return of({ grossBalance: 5532.33, balance: 5825.87, iofElapsedDays: 224 });
            if (scenario === 'indisponível') return throwError(() => new Error('Sem histórico'));
            return of({ grossBalance: 5500, balance: scenario === 'zerado' ? 0 : 5000, iofElapsedDays: 224 });
          }
        } as unknown as AccountPostingsService,
        {} as AccountService,
        {} as Messenger
      );
      component.accountApplications = applications;
      await component.onTypeChange(true);

      if (scenario === 'completo') {
        expect(grossBalancesPassedToYield).toEqual([5532.33, 5500]);
        expect(netBalancesPassedToYield).toEqual([5825.87, 5000]);
        expect(component.consolidatedAmount).toBe(0.02);
        expect(component.saldoLiquido).toBe(10825.89);
        expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(10825.89);
        expect(component.hasIncompleteApplicationYield).toBeFalse();
      } else {
        expect(netBalancesPassedToYield).toEqual([5825.87]);
        expect(component.needsManualApplicationYield).toBeTrue();
        const missing = component.applicationDetails.find(detail => detail.accountApplicationId === 1)!;
        expect(missing.amount).toBeNull();
        expect(missing.totalBalance).toBeNull();
        expect(component.hasIncompleteApplicationYield).toBeTrue();

        await component.save();

        expect(close).not.toHaveBeenCalled();

        Object.assign(missing, {
          grossAmount: 0.03,
          amount: 0.02,
          totalGrossBalance: 5500.03,
          totalBalance: 5000.02,
          totalIR: 500.01,
          totalIOF: 0,
        });
        component.onApplicationAmountChanged(missing);
        expect(component.hasIncompleteApplicationYield).toBeFalse();

        await component.save();

        expect(close).toHaveBeenCalledTimes(1);
        expect(posting.amount).toBe(0.03);
        expect(posting.totalBalance).toBe(10825.90);
      }
    });
  }

  it('lê o saldo persistido na edição e só recalcula após interação', async () => {
    const posting = createPosting({ editing: true, totalBalance: 2032.44, accountsList: [{ id: 1, name: 'Conta' }] as any });

    const component = new AccountPostingsDialog(
      {} as MatDialog,
      {} as MatDialogRef<AccountPostingsDialog>,
      posting,
      {} as ChangeDetectorRef,
      {} as YieldService,
      { readByAccount: () => of([]) } as unknown as AccountApplicationsService,
      {} as AccountPostingsService,
      {} as AccountService,
      {} as Messenger
    );

    await component.onTypeChange(true);

    expect(component.saldoLiquido).toBe(2032.44);
    expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(2032.44);

    component.onInitialEditInteraction();
    component.accountPosting.amount = 1;
    component.onValorChanged(1);

    expect(component.accountPostingFormGroup.get('totalBalanceFormControl')?.value).toBe(2032.46);
  });
});
