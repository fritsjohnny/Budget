import {
  Component,
  OnInit,
  AfterViewInit,
  ViewChild,
  Inject,
  ChangeDetectorRef,
  OnDestroy,
} from '@angular/core';
import { FormGroup, FormControl, Validators } from '@angular/forms';
import {
  MatDialogRef,
  MAT_DIALOG_DATA,
  MatDialog,
} from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { Messenger } from 'src/app/common/messenger';
import { AccountsApplications } from 'src/app/models/accountsapplications.model';
import { AccountsPostings, AccountsPostingApplicationDetail } from 'src/app/models/accountspostings.model';
import { AccountApplicationsService } from 'src/app/services/accountapplications/accountapplications.service';
import { AccountHistoricalBalance, AccountPostingsService } from 'src/app/services/accountpostings/accountpostings.service';
import { AccountService } from 'src/app/services/account/account.service';
import { YieldService } from 'src/app/services/yield/yield.service';
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
} from 'src/app/shared/confirm-dialog/confirm-dialog.component';
import { DatepickerinputComponent } from 'src/app/shared/datepickerinput/datepickerinput.component';
import { Accounts } from 'src/app/models/accounts.model';

type ApplicationYieldDraft = Omit<AccountsPostingApplicationDetail, 'amount'> & {
  amount: number | null;
};

@Component({
  selector: 'accountpostings-dialog',
  templateUrl: 'accountpostings-dialog.html',
  styleUrls: ['accountpostings-dialog.scss'],
})
export class AccountPostingsDialog implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('datepickerinput') datepickerinput!: DatepickerinputComponent;

  accountPostingFormGroup = new FormGroup({
    accountIdFormControl: new FormControl('', Validators.required),
    descriptionFormControl: new FormControl('', Validators.required),
    amountFormControl: new FormControl('', Validators.required),
    grossAmountFormControl: new FormControl(''),
    noteFormControl: new FormControl(''),
    typeFormControl: new FormControl(''),
    incomeIdFormControl: new FormControl(''),
    expenseIdFormControl: new FormControl(''),
    totalBalanceFormControl: new FormControl(''),
    totalGrossBalanceFormControl: new FormControl(''),
    previousBusinessDayHolidayFormControl: new FormControl(false),
    noRecalculateFormControl: new FormControl(''),
    algorithmTypeFormControl: new FormControl(''),
    iofElapsedDaysFormControl: new FormControl(''),
    iofTotalFormControl: new FormControl(''),
    irTotalFormControl: new FormControl(''),
    toAccountIdFormControl: new FormControl(''),
  });

  saldoLiquido!: number;
  saldoBruto!: number;
  noRecalculate: boolean = false;
  preserveValuesOnDateChange: boolean = false;
  previousBusinessDayHoliday: boolean = false;
  isCalculating: boolean = true;
  calculationStatus: string = 'Preparando rendimento...';
  diRateFallbackNotice: string | null = null;
  isApplyingSuggestedYield: boolean = false;
  private suppressInitialEditEvents: boolean = false;
  private iofRecalculationTimer?: ReturnType<typeof setTimeout>;
  private pendingIofRecalculation?: Promise<void>;
  private hasUserEditedIofDays = false;
  private initialCurrentBalanceForYield: number = 0;
  private initialCurrentGrossBalanceForYield: number = 0;
  private dateChangeRequestId: number = 0;
  private isHistoricalBalanceForYield: boolean = false;

  yieldBaseCaptured: boolean = false;
  baseGrossAmount: number = 0;
  baseAmount: number = 0;
  baseSaldoBruto: number = 0;
  baseSaldoLiquido: number = 0;
  baseTotalIOF: number = 0;
  baseTotalIR: number = 0;

  iofDaysSub: any;
  accountApplications?: AccountsApplications[];
  applicationDetails: ApplicationYieldDraft[] = [];
  private manualYieldApplicationIds = new Set<number>();

  get needsManualApplicationYield(): boolean {
    return this.accountPosting.type === 'Y' && this.manualYieldApplicationIds.size > 0;
  }

  get hasIncompleteApplicationYield(): boolean {
    return this.needsManualApplicationYield && this.applicationDetails.some(detail =>
      this.manualYieldApplicationIds.has(detail.accountApplicationId)
      && [detail.amount, detail.grossAmount, detail.totalBalance, detail.totalGrossBalance, detail.totalIR, detail.totalIOF]
        .some(value => value == null || !Number.isFinite(value))
    );
  }

  get hasMultipleApplications(): boolean {
    return this.applicationDetails.length > 1
      || (this.accountPosting.applicationDetails?.length ?? 0) > 1
      || this.getYieldApplications().length > 1;
  }

  private getYieldApplications(): AccountsApplications[] {
    const launchDate = new Date(this.accountPosting.date);
    launchDate.setHours(0, 0, 0, 0);

    return (this.accountApplications ?? [])
      .filter(application => {
        if (application.disabled || !application.id || Number(application.amountApplied || 0) <= 0) return false;

        const appliedDate = new Date(application.dateApplied);
        appliedDate.setHours(0, 0, 0, 0);
        if (appliedDate > launchDate) return false;
        if (!application.maturityDate) return true;
        const maturityDate = new Date(application.maturityDate);
        maturityDate.setHours(0, 0, 0, 0);
        return maturityDate >= launchDate;
      })
      .sort((a, b) => {
        const dateDifference = new Date(b.dateApplied).getTime() - new Date(a.dateApplied).getTime();
        return dateDifference || Number(b.id ?? 0) - Number(a.id ?? 0);
      })
      .filter((application, index, applicationsList) =>
        applicationsList.findIndex(item => item.id === application.id) === index
      );
  }

  private applicationDetailsLoadedFromServer = false;
  private initialEditLoadCompleted = false;
  private applicationBaseValues = new Map<number, {
    grossAmount: number;
    amount: number;
    totalGrossBalance: number;
    totalBalance: number;
    totalIOF: number;
    totalIR: number;
  }>();
  private applicationHistoricalBalanceCache = new Map<string, Promise<AccountHistoricalBalance>>();

  get consolidatedGross(): number {
    return this.round2(this.applicationDetails.reduce((sum, detail) => sum + Number(detail.grossAmount ?? 0), 0));
  }

  get consolidatedIOF(): number {
    return this.round2(this.applicationDetails.reduce((sum, detail) => sum + Number(detail.totalIOF ?? 0), 0));
  }

  get consolidatedIR(): number {
    return this.round2(this.applicationDetails.reduce((sum, detail) => sum + Number(detail.totalIR ?? 0), 0));
  }

  get consolidatedAmount(): number {
    return this.round2(this.applicationDetails.reduce((sum, detail) => sum + Number(detail.amount ?? 0), 0));
  }

  get consolidatedNetBalance(): number {
    return this.round2(this.applicationDetails.reduce((sum, detail) => sum + Number(detail.totalBalance ?? 0), 0));
  }

  applicationLabel(id: number): string {
    const app = this.accountApplications?.find(x => x.id === id);
    if (!app) return 'Aplicação ' + id;
    return new Date(app.dateApplied).toLocaleDateString('pt-BR') + ' - ' +
      Number(app.amountApplied).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  recalculateApplicationTotals(): void {
    if (this.applicationDetails.length === 0) return;

    const consolidatedGrossBalance = this.round2(
      this.applicationDetails.reduce((sum, detail) => sum + Number(detail.totalGrossBalance ?? 0), 0)
    );
    const consolidatedNetBalance = this.consolidatedNetBalance;

    this.accountPosting.amount = this.consolidatedAmount;
    this.accountPosting.grossAmount = this.consolidatedGross;
    this.accountPosting.totalIOF = this.consolidatedIOF;
    this.accountPosting.totalIR = this.consolidatedIR;
    this.accountPosting.totalGrossBalance = consolidatedGrossBalance;
    this.accountPosting.totalBalance = consolidatedNetBalance;

    if (this.hasMultipleApplications) {
      // O campo consolidado não representa os dias de IOF de várias aplicações.
      this.accountPosting.iofElapsedDays = null;
      this.setControlValue('iofElapsedDaysFormControl', null);
    }

    this.saldoBruto = consolidatedGrossBalance;
    this.saldoLiquido = consolidatedNetBalance;
    this.setControlValue('totalBalanceFormControl', this.saldoLiquido);
  }
  private captureApplicationBaseValues(): void {
    this.applicationBaseValues.clear();

    for (const detail of this.applicationDetails) {
      this.applicationBaseValues.set(detail.accountApplicationId, {
        grossAmount: this.round2(Number(detail.grossAmount ?? 0)),
        amount: this.round2(Number(detail.amount ?? 0)),
        totalGrossBalance: this.round2(Number(detail.totalGrossBalance ?? 0)),
        totalBalance: this.round2(Number(detail.totalBalance ?? 0)),
        totalIOF: this.round2(Number(detail.totalIOF ?? 0)),
        totalIR: this.round2(Number(detail.totalIR ?? 0)),
      });
    }
  }

  private recalculateApplicationDetail(
    detail: ApplicationYieldDraft,
    changedField: 'grossAmount' | 'amount' | 'totalGrossBalance' | 'totalBalance' | 'totalIOF' | 'totalIR'
  ): void {
    const base = this.applicationBaseValues.get(detail.accountApplicationId);
    if (!base) {
      this.captureApplicationBaseValues();
      return;
    }

    const currentGrossAmount = this.round2(Number(detail.grossAmount ?? 0));
    const currentAmount = this.round2(Number(detail.amount ?? 0));
    const currentGrossBalance = this.round2(Number(detail.totalGrossBalance ?? 0));
    const currentBalance = this.round2(Number(detail.totalBalance ?? 0));
    const currentIOF = this.round2(Number(detail.totalIOF ?? 0));
    const currentIR = this.round2(Number(detail.totalIR ?? 0));

    let grossDelta = this.round2(currentGrossAmount - base.grossAmount);

    if (changedField === 'totalGrossBalance') {
      grossDelta = this.round2(currentGrossBalance - base.totalGrossBalance);
      detail.grossAmount = this.round2(base.grossAmount + grossDelta);
    }
    else if (changedField === 'grossAmount') {
      detail.totalGrossBalance = this.round2(base.totalGrossBalance + grossDelta);
    }

    let calculatedBalance: number;
    if (changedField === 'amount') {
      calculatedBalance = this.round2(base.totalBalance + currentAmount - base.amount);
    }
    else if (changedField === 'totalBalance') {
      calculatedBalance = currentBalance;
    }
    else {
      calculatedBalance = this.round2(
        base.totalBalance
        + grossDelta
        - (currentIOF - base.totalIOF)
        - (currentIR - base.totalIR)
      );
      detail.totalBalance = calculatedBalance;
    }

    if (changedField === 'amount') {
      detail.totalBalance = calculatedBalance;
    }
    else if (changedField === 'totalBalance') {
      detail.amount = this.round2(base.amount + calculatedBalance - base.totalBalance);
    }
    else {
      detail.amount = this.round2(base.amount + calculatedBalance - base.totalBalance);
    }

    this.recalculateApplicationTotals();
  }

  onApplicationGrossAmountChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'grossAmount');
  }

  onApplicationAmountChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'amount');
  }

  onApplicationTotalGrossBalanceChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'totalGrossBalance');
  }

  onApplicationTotalBalanceChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'totalBalance');
  }

  onApplicationTotalIOFChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'totalIOF');
  }

  onApplicationTotalIRChanged(detail: ApplicationYieldDraft): void {
    if (this.noRecalculate || this.manualYieldApplicationIds.has(detail.accountApplicationId)) {
      this.recalculateApplicationTotals();
      return;
    }

    this.recalculateApplicationDetail(detail, 'totalIR');
  }

  changeApplicationDays(detail: ApplicationYieldDraft, delta: number): void {
    this.setApplicationDays(detail, Number(detail.iofElapsedDays ?? 0) + delta);
  }

  onApplicationDaysChanged(detail: ApplicationYieldDraft, value: unknown): void {
    this.setApplicationDays(detail, this.toNonNegativeInt(value));
  }

  private setApplicationDays(detail: ApplicationYieldDraft, days: number): void {
    const previousNetBalance = Number(detail.totalBalance ?? 0);
    detail.iofElapsedDays = this.toNonNegativeInt(days);

    if (this.manualYieldApplicationIds.has(detail.accountApplicationId)) return;

    const application = this.accountApplications?.find(item => item.id === detail.accountApplicationId);
    if (application) {
      const accumulatedGrossYield = Math.max(
        0,
        this.round2(Number(detail.totalGrossBalance ?? 0) - Number(application.amountApplied || 0))
      );
      const account = this.accountPosting.accountsList?.find(item => item.id === this.accountPosting.accountId);
      const iof = account?.isIOFExempt
        ? 0
        : this.round2(accumulatedGrossYield * this.yieldService.iofRateFromApplicationTable(Number(detail.iofElapsedDays || 0)));
      const irBase = Math.max(0, this.round2(accumulatedGrossYield - iof));
      const postingDate = new Date(this.accountPosting.date);
      const appliedDate = new Date(application.dateApplied);
      postingDate.setHours(0, 0, 0, 0);
      appliedDate.setHours(0, 0, 0, 0);
      const applicationDays = Math.max(0, Math.floor((postingDate.getTime() - appliedDate.getTime()) / 86400000));
      const irPercent = this.yieldService.irRateFromApplicationDays(applicationDays);
      const ir = account?.isTaxExempt ? 0 : this.round2(irBase * irPercent / 100);
      const newNetBalance = this.round2(Number(detail.totalGrossBalance ?? 0) - iof - ir);

      detail.totalIOF = iof;
      detail.totalIR = ir;
      detail.totalBalance = newNetBalance;
      detail.amount = this.round2(Number(detail.amount ?? 0) + newNetBalance - previousNetBalance);
    }

    this.persistApplicationIofDays(detail);
    this.recalculateApplicationTotals();
  }

  private updateYieldAmountValidator(): void {
    const amountControl = this.accountPostingFormGroup.get('amountFormControl');
    if (!amountControl) return;

    const requiresAmount = !(this.accountPosting.type === 'Y' && this.hasMultipleApplications);

    if (requiresAmount) {
      amountControl.setValidators(Validators.required);
    } else {
      amountControl.clearValidators();
      amountControl.setValue(this.accountPosting.amount ?? 0, { emitEvent: false });
    }

    amountControl.updateValueAndValidity({ emitEvent: false });
  }

  private prepareApplicationDetails(): void {
    if (this.accountPosting.editing && !this.initialEditLoadCompleted) return;
    if (this.applicationDetailsLoadedFromServer && this.applicationDetails.length > 0) return;

    const saved = this.accountPosting.applicationDetails ?? [];
    if (saved.length > 0) {
      this.applicationDetails = saved.map(detail => ({ ...detail }));
      this.applicationDetailsLoadedFromServer = true;
      this.captureApplicationBaseValues();
      this.recalculateApplicationTotals();
      return;
    }

    const applications = this.getYieldApplications();
    if (applications.length === 0) return;

    this.applicationDetailsLoadedFromServer = false;
    if (this.applicationDetails.length === 0) {
      this.applicationDetails = applications.map(application => ({
        accountApplicationId: application.id!,
        amount: 0,
        grossAmount: 0,
        totalGrossBalance: Number(application.amountApplied || 0),
        totalBalance: Number(application.amountApplied || 0),
        totalIOF: 0,
        totalIR: 0,
        iofElapsedDays: this.getApplicationIofDays(application, new Date(this.accountPosting.date)),
      }));
      this.captureApplicationBaseValues();
    }
  }

  private async getApplicationHistoricalBalanceBefore(
    application: AccountsApplications,
    launchDate: Date
  ): Promise<AccountHistoricalBalance> {
    const applicationAmount = this.round2(Number(application.amountApplied || 0));
    if (!application.id) {
      return { balance: applicationAmount, grossBalance: applicationAmount };
    }

    const normalizedDate = new Date(launchDate);
    normalizedDate.setHours(0, 0, 0, 0);

    const dateKey = [
      normalizedDate.getFullYear(),
      String(normalizedDate.getMonth() + 1).padStart(2, '0'),
      String(normalizedDate.getDate()).padStart(2, '0')
    ].join('-');
    const excludePostingId = this.accountPosting.editing ? this.accountPosting.id : undefined;
    const cacheKey = `${application.id}|${dateKey}|${excludePostingId ?? 0}`;

    let request = this.applicationHistoricalBalanceCache.get(cacheKey);
    if (!request) {
      request = firstValueFrom(
        this.accountPostingsService.getHistoricalApplicationBalance(
          application.id,
          normalizedDate,
          excludePostingId
        )
      ).catch(() => this.getLocalApplicationHistoricalBalance(application, normalizedDate));

      this.applicationHistoricalBalanceCache.set(cacheKey, request);
    }

    return await request;
  }

  private getLocalApplicationHistoricalBalance(
    application: AccountsApplications,
    launchDate: Date
  ): AccountHistoricalBalance {
    const applicationAmount = this.round2(Number(application.amountApplied || 0));
    const yields = (this.accountPosting.accountPostingsYields ?? [])
      .filter(yieldPosting => {
        if (yieldPosting.id && this.accountPosting.id && yieldPosting.id === this.accountPosting.id) return false;

        const yieldDate = new Date(yieldPosting.date);
        yieldDate.setHours(0, 0, 0, 0);
        if (yieldDate < launchDate) return true;
        if (yieldDate > launchDate) return false;

        if (!this.accountPosting.editing || !this.accountPosting.id) return true;

        const currentPosition = Number(this.accountPosting.position ?? Number.MAX_SAFE_INTEGER);
        const yieldPosition = Number(yieldPosting.position ?? Number.MAX_SAFE_INTEGER);

        return yieldPosition < currentPosition ||
          (yieldPosition === currentPosition &&
           Number(yieldPosting.id ?? 0) < Number(this.accountPosting.id));
      })
      .sort((a, b) => {
        const dateDifference = new Date(a.date).getTime() - new Date(b.date).getTime();
        if (dateDifference) return dateDifference;

        const positionDifference = Number(a.position ?? 0) - Number(b.position ?? 0);
        return positionDifference || Number(a.id ?? 0) - Number(b.id ?? 0);
      });

    for (let index = yields.length - 1; index >= 0; index--) {
      const yieldPosting = yields[index];
      const detail = yieldPosting.applicationDetails?.find(
        item => item.accountApplicationId === application.id
      );

      if (!detail) continue;

      return {
        balance: this.round2(Number(
          detail.totalBalance
          ?? (Number(detail.totalGrossBalance ?? applicationAmount)
            - Number(detail.totalIOF ?? 0)
            - Number(detail.totalIR ?? 0))
        )),
        grossBalance: this.round2(Number(detail.totalGrossBalance ?? applicationAmount)),
        totalIOF: detail.totalIOF,
        totalIR: detail.totalIR,
        iofElapsedDays: detail.iofElapsedDays,
        postingDate: yieldPosting.date
      };
    }

    return { balance: applicationAmount, grossBalance: applicationAmount };
  }

  private async getApplicationGrossBalanceBefore(
    application: AccountsApplications,
    launchDate: Date
  ): Promise<number> {
    const historical = await this.getApplicationHistoricalBalanceBefore(application, launchDate);
    return this.round2(Number(historical.grossBalance ?? application.amountApplied ?? 0));
  }

  private async getApplicationNetBalanceBefore(
    application: AccountsApplications,
    launchDate: Date
  ): Promise<number> {
    const historical = await this.getApplicationHistoricalBalanceBefore(application, launchDate);
    return this.round2(Number(historical.balance ?? application.amountApplied ?? 0));
  }

  private async getApplicationIofDaysBefore(
    application: AccountsApplications,
    launchDate: Date
  ): Promise<number> {
    const historical = await this.getApplicationHistoricalBalanceBefore(application, launchDate);
    return this.getApplicationIofDaysFromHistory(application, launchDate, historical);
  }

  private getApplicationIofDaysFromHistory(
    application: AccountsApplications,
    launchDate: Date,
    historical: AccountHistoricalBalance
  ): number {
    if (historical.iofElapsedDays === undefined || historical.iofElapsedDays === null) {
      return this.getApplicationIofDays(application, launchDate);
    }

    const previousDays = this.toNonNegativeInt(historical.iofElapsedDays);
    if (!historical.postingDate) return previousDays;

    const postingDate = new Date(historical.postingDate);
    const normalizedLaunchDate = new Date(launchDate);
    postingDate.setHours(0, 0, 0, 0);
    normalizedLaunchDate.setHours(0, 0, 0, 0);

    const elapsedDays = Math.max(
      0,
      Math.floor((normalizedLaunchDate.getTime() - postingDate.getTime()) / 86400000)
    );

    return previousDays + elapsedDays;
  }

  private async calculateApplicationDetails(account: Accounts): Promise<void> {
    const applications = this.getYieldApplications();
    if (applications.length <= 1 || this.applicationDetailsLoadedFromServer) return;

    const launchDate = new Date(this.accountPosting.date);
    launchDate.setHours(0, 0, 0, 0);
    const excludePostingId = this.accountPosting.editing ? this.accountPosting.id : undefined;

    const inputs = await Promise.all(applications.map(async application => {
      try {
        const historical = await firstValueFrom(
          this.accountPostingsService.getHistoricalApplicationBalance(application.id!, launchDate, excludePostingId)
        );

        // Um saldo líquido zerado com saldo bruto positivo não é uma base válida para rendimento.
        if (!historical
          || !Number.isFinite(historical.balance) || historical.balance <= 0
          || !Number.isFinite(historical.grossBalance) || historical.grossBalance <= 0) {
          return null;
        }

        return {
          application,
          grossBalanceBefore: historical.grossBalance,
          netBalanceBefore: historical.balance,
          iofElapsedDays: this.getApplicationIofDaysFromHistory(application, launchDate, historical),
          referenceDate: launchDate,
        };
      } catch {
        return null;
      }
    }));

    // Uma base pertence apenas à sua aplicação. O saldo consolidado da conta
    // pode estar incompleto e não deve ser reconciliado com o histórico dos lotes.
    const available = inputs.filter((input): input is NonNullable<typeof input> => input !== null);
    const calculation = available.length
      ? await this.yieldService.suggestYieldMultipleApplications(account, available)
      : null;
    if (calculation) this.captureDiRate(calculation);

    this.manualYieldApplicationIds.clear();
    this.applicationDetails = applications.map(application => {
      const calculated = calculation?.applicationDetails.find(
        detail => detail.accountApplicationId === application.id
      );

      if (calculated) return calculated;

      this.manualYieldApplicationIds.add(application.id!);
      return {
        accountApplicationId: application.id!,
        amount: null,
        grossAmount: null,
        totalGrossBalance: null,
        totalBalance: null,
        totalIOF: null,
        totalIR: null,
        iofElapsedDays: this.getApplicationIofDays(application, launchDate),
      };
    });
    this.recalculateApplicationTotals();
    this.captureApplicationBaseValues();
  }

  algorithmTypes = [
    { value: '1', viewValue: 'Nubank' },
    { value: '2', viewValue: 'Neon' },
    { value: '3', viewValue: 'Mercado Pago' },
    { value: '4', viewValue: 'PicPay' },
    { value: '5', viewValue: 'PagBank' },
  ];

  readonly IOF_DAYS_STORAGE_KEY = 'budget.iofElapsedDays';
  readonly IOF_DATE_STORAGE_KEY = 'budget.iofElapsedDate';
  readonly ALGORITHM_STORAGE_KEY = 'budget.algorithmType';

  private getIofDaysKey(accountId?: number): string {
    return `${this.IOF_DAYS_STORAGE_KEY}.${accountId ?? 0}`;
  }

  private getIofDateKey(accountId?: number): string {
    return `${this.IOF_DATE_STORAGE_KEY}.${accountId ?? 0}`;
  }

  private getLegacyIofDaysKey(): string {
    return this.IOF_DAYS_STORAGE_KEY;
  }

  private getLegacyIofDateKey(): string {
    return this.IOF_DATE_STORAGE_KEY;
  }

  private getApplicationIofDaysKey(accountId?: number, applicationId?: number): string {
    return `${this.IOF_DAYS_STORAGE_KEY}.${accountId ?? 0}.${applicationId ?? 0}`;
  }

  private getApplicationIofDateKey(accountId?: number, applicationId?: number): string {
    return `${this.IOF_DATE_STORAGE_KEY}.${accountId ?? 0}.${applicationId ?? 0}`;
  }

  private getAlgorithmKey(accountId?: number): string {
    return `${this.ALGORITHM_STORAGE_KEY}.${accountId ?? 0}`;
  }

  private captureDiRate(result: {
    diRatePercent?: number;
    diRateDate?: Date;
    diRateFallback?: boolean;
  }): void {
    if (result.diRatePercent == null || !result.diRateDate) return;
    this.accountPosting.diRatePercent = result.diRatePercent;
    this.accountPosting.diRateDate = result.diRateDate;
    this.accountPosting.diRateFallback = result.diRateFallback ?? false;
    this.diRateFallbackNotice = result.diRateFallback
      ? `Não foi possível consultar a taxa DI. Usando o fallback da taxa DI do dia ${new Date(result.diRateDate).toLocaleDateString('pt-BR')}.`
      : null;
  }

  private getStoredIofValue(daysKey: string, dateKey: string, fallbackDays: number): number {
    const storedValue = localStorage.getItem(daysKey);
    if (storedValue === null) return fallbackDays;

    const storedDays = this.toNonNegativeInt(Number(storedValue));
    const storedDateText = localStorage.getItem(dateKey);
    if (!storedDateText) return storedDays;

    const storedDate = new Date(storedDateText);
    const today = new Date();
    storedDate.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);

    const elapsedDays = Math.max(
      0,
      Math.floor((today.getTime() - storedDate.getTime()) / 86400000)
    );

    return storedDays + elapsedDays;
  }

  private getApplicationIofDays(application: AccountsApplications, referenceDate: Date): number {
    const appliedDate = new Date(application.dateApplied);
    const normalizedReferenceDate = new Date(referenceDate);
    appliedDate.setHours(0, 0, 0, 0);
    normalizedReferenceDate.setHours(0, 0, 0, 0);

    const calculatedDays = Math.max(
      0,
      Math.floor((normalizedReferenceDate.getTime() - appliedDate.getTime()) / 86400000)
    );

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (normalizedReferenceDate < today) return calculatedDays;

    const storedApplicationDays = this.getStoredIofValue(
      this.getApplicationIofDaysKey(this.accountPosting.accountId, application.id),
      this.getApplicationIofDateKey(this.accountPosting.accountId, application.id),
      calculatedDays
    );

    return Math.max(calculatedDays, storedApplicationDays);
  }

  private persistApplicationIofDays(detail: ApplicationYieldDraft): void {
    if (
      this.accountPosting.editing
      || this.isRetroactiveDate()
      || !this.accountPosting.accountId
      || !detail.accountApplicationId
    ) {
      return;
    }

    localStorage.setItem(
      this.getApplicationIofDaysKey(this.accountPosting.accountId, detail.accountApplicationId),
      String(this.toNonNegativeInt(detail.iofElapsedDays))
    );
    localStorage.setItem(
      this.getApplicationIofDateKey(this.accountPosting.accountId, detail.accountApplicationId),
      new Date().toISOString()
    );
  }

  transferAccountsList: any[] = [];

  constructor(
    public dialog: MatDialog,
    public dialogRef: MatDialogRef<AccountPostingsDialog>,
    @Inject(MAT_DIALOG_DATA) public accountPosting: AccountsPostings,
    private cd: ChangeDetectorRef,
    private yieldService: YieldService,
    private accountApplicationsService: AccountApplicationsService,
    private accountPostingsService: AccountPostingsService,
    private accountService: AccountService,
    private messenger: Messenger,

  ) { }

  ngOnInit(): void {
    this.initialCurrentBalanceForYield = Number(
      this.accountPosting.currentBalanceForYield ?? this.accountPosting.totalBalance ?? 0
    );
    this.initialCurrentGrossBalanceForYield = Number(
      this.accountPosting.currentGrossBalanceForYield
      ?? this.accountPosting.totalGrossBalance
      ?? this.initialCurrentBalanceForYield
    );

    this.algorithmTypes = this.algorithmTypes
      .sort((a, b) => a.viewValue.localeCompare(b.viewValue));

    this.accountPosting.accountsList = [...(this.accountPosting.accountsList || [])]
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' }));

    this.accountService.readAvailable(this.accountPosting.reference).subscribe({
      next: (accounts) => {
        this.accountPosting.accountsList = [...accounts]
          .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' }));

        this.refreshTransferAccountsList();
        if (this.accountPosting.accountId) {
          this.accountApplicationsService.readByAccount(this.accountPosting.accountId).subscribe(apps => {
            this.accountApplications = apps.filter(x => !x.disabled);
            if (this.accountPosting.type === 'Y') this.prepareApplicationDetails();
          });
        }
      },
    });

    const control = this.accountPostingFormGroup.get('iofElapsedDaysFormControl');

    if (!control) return;

    this.iofDaysSub = control.valueChanges.subscribe(value => {
      const days = this.toNonNegativeInt(value);

      if (days !== value) {
        control.setValue(days, { emitEvent: false });
      }

      this.accountPosting.iofElapsedDays = days;

      if (
        !this.accountPosting.editing
        && !this.isRetroactiveDate()
        && (!this.accountApplications || this.getYieldApplications().length <= 1)
      ) {
        const accountId = this.accountPosting.accountId;

        localStorage.setItem(this.getIofDaysKey(accountId), String(days));
        localStorage.setItem(this.getIofDateKey(accountId), new Date().toISOString());
      }
    });

    this.refreshTransferAccountsList();
  }

  ngAfterViewInit(): void {
    this.accountPosting.date = this.datepickerinput.date.value._d;
    this.cd.detectChanges();

    const account = this.accountPosting.accountsList?.find(a => a.id === this.accountPosting.accountId);

    const selectedAlgorithmType = this.algorithmTypes
      .find(a => account?.name?.toLowerCase().includes(a.viewValue.toLowerCase()));

    const storedAlgorithm = localStorage.getItem(this.getAlgorithmKey(account?.id));

    if (storedAlgorithm) {
      this.accountPosting.algorithmType = storedAlgorithm;
    }
    else {
      this.accountPosting.algorithmType = selectedAlgorithmType?.value;
    }

    const control = this.accountPostingFormGroup.get('iofElapsedDaysFormControl');

    const finish = (days: number | null): void => {
      if (days === null && this.hasMultipleApplications) {
        this.accountPosting.iofElapsedDays = null;
        control?.setValue(null, { emitEvent: false });
        this.isCalculating = false;
        this.onTypeChange(true);
        return;
      }

      const normalizedDays = this.toNonNegativeInt(days);

      this.accountPosting.iofElapsedDays = normalizedDays;

      if (control) {
        control.setValue(normalizedDays, { emitEvent: false });
      }

      this.isCalculating = false;
      this.onTypeChange(true);
    };

    if (!control) {
      this.isCalculating = false;
      this.onTypeChange(true); // ✅ garante também aqui
      return;
    }

    if (this.accountPosting.editing && this.accountPosting.iofElapsedDays !== undefined) {
      finish(this.accountPosting.iofElapsedDays);
      return;
    }

    // 1) localStorage legado: conta e, se necessário, a chave global antiga.
    const accountDaysKey = this.getIofDaysKey(account?.id);
    const accountDateKey = this.getIofDateKey(account?.id);
    const stored = localStorage.getItem(accountDaysKey);
    const legacyStored = stored === null
      ? localStorage.getItem(this.getLegacyIofDaysKey())
      : stored;
    const storedDaysKey = stored === null
      ? this.getLegacyIofDaysKey()
      : accountDaysKey;
    const storedDateKey = stored === null
      ? this.getLegacyIofDateKey()
      : accountDateKey;

    if (legacyStored !== null) {
      finish(this.getStoredIofValue(storedDaysKey, storedDateKey, 0));
      return;
    }

    // 2) fallback: readByAccount
    if (!account?.id) {
      finish(0);
      return;
    }

    firstValueFrom(this.accountApplicationsService.readByAccount(account.id))
      .then(apps => {
        if (apps?.length && apps[0]?.dateApplied) {
          this.accountApplications = apps;
          this.prepareApplicationDetails();

          const today = new Date();
          const applied = new Date(apps[0].dateApplied);
          const days = Math.floor((today.getTime() - applied.getTime()) / 86400000);

          finish(days);
          return;
        }

        finish(0);
      })
      .catch(() => finish(0));
  }

  cancel(): void {
    this.dialogRef.close();
  }

  async currentDateChanged(date: Date): Promise<void> {
    date.setHours(0, 0, 0, 0);
    this.accountPosting.date.setHours(0, 0, 0, 0);

    let diff = Math.floor((new Date(date).getTime() - new Date(this.accountPosting.date).getTime()) / 86400000);

    if (this.accountPosting.editing && this.accountPosting.type === 'Y' && this.preserveValuesOnDateChange) {
      this.accountPosting.date = date;
      ++this.dateChangeRequestId;
      return;
    }

    this.hasUserEditedIofDays = false;
    this.changeDays(diff, false, false, false);

    this.accountPosting.date = date;

    const requestId = ++this.dateChangeRequestId;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let balanceForYield = this.initialCurrentBalanceForYield;
    let grossBalanceForYield = this.initialCurrentGrossBalanceForYield;
    let isHistoricalBalance = false;

    if (date < today) {
      const historicalBalance = await firstValueFrom(
        this.accountPostingsService.getHistoricalBalance(
          this.accountPosting.accountId,
          date,
          this.accountPosting.editing ? this.accountPosting.id : undefined
        )
      );

      if (requestId !== this.dateChangeRequestId) return;

      balanceForYield = historicalBalance.balance;
      grossBalanceForYield = historicalBalance.grossBalance;
      isHistoricalBalance = true;
    }

    this.isHistoricalBalanceForYield = isHistoricalBalance;
    this.accountPosting.currentBalanceForYield = this.round2(balanceForYield);
    this.accountPosting.currentGrossBalanceForYield = this.round2(grossBalanceForYield);

    // recalcula total de rendimentos até a data do lançamento
    this.accountPosting.totalYields = this.accountPosting.accountPostingsYields
      ?.filter(ap => new Date(ap.date) < new Date(this.accountPosting.date))
      .reduce((sum, ap) => +(sum + ap.amount).toFixed(2), 0) ?? 0;

    if (this.accountPosting.type === 'Y') {
      this.onTypeChange();
    }
  }

  async save(): Promise<void> {
    if (this.iofRecalculationTimer) {
      clearTimeout(this.iofRecalculationTimer);
      this.iofRecalculationTimer = undefined;
      if (this.accountPosting.type === 'Y' && !this.noRecalculate) {
        await this.runIofRecalculation();
      }
    } else if (this.pendingIofRecalculation) {
      await this.pendingIofRecalculation;
    }

    if (this.isCalculating || this.hasIncompleteApplicationYield) return;

    if (this.isTransferMode()) {
      if (!this.validateTransferMode(true)) return;
    }

    this.prepareApplicationDetails();
    if (this.accountPosting.type !== 'Y') {
      this.accountPosting.diRatePercent = null;
      this.accountPosting.diRateDate = null;
      this.accountPosting.diRateFallback = null;
    }
    if (this.hasMultipleApplications) {
      this.recalculateApplicationTotals();
      this.accountPosting.iofElapsedDays = null;
      this.accountPosting.applicationDetails = this.applicationDetails.map(x => ({ ...x, amount: Number(x.amount ?? 0) }));
    } else {
      const application = this.getYieldApplications()[0];
      const detail = application
        ? this.applicationDetails.find(item => item.accountApplicationId === application.id)
        : (this.applicationDetails.length === 1 ? this.applicationDetails[0] : undefined);

      if (detail) {
        detail.amount = this.round2(Number(this.accountPosting.amount ?? 0));
        detail.grossAmount = this.round2(Number(this.accountPosting.grossAmount ?? 0));
        detail.totalGrossBalance = this.round2(Number(this.accountPosting.totalGrossBalance ?? this.saldoBruto));
        detail.totalBalance = this.round2(Number(this.saldoLiquido));
        detail.totalIOF = this.round2(Number(this.accountPosting.totalIOF ?? 0));
        detail.totalIR = this.round2(Number(this.accountPosting.totalIR ?? 0));
        detail.iofElapsedDays = this.toNonNegativeInt(this.accountPosting.iofElapsedDays);
      }

      this.accountPosting.applicationDetails = this.applicationDetails.map(x => ({ ...x, amount: Number(x.amount ?? 0) }));
      this.accountPosting.totalGrossBalance = this.saldoBruto;
      this.accountPosting.totalBalance = this.saldoLiquido;
    }

    this.dialogRef.close(this.accountPosting);
  }

  delete(): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '400px',
      panelClass: localStorage.getItem('budgetLayout') === 'modern'
        ? 'modern-confirm-dialog-panel'
        : undefined,
      data: <ConfirmDialogData>{
        title: 'Excluir Lançamento',
        message: `Confirma a EXCLUSÃO do lançamento "${this.accountPosting.description}"?`,
        confirmText: 'Sim',
        cancelText: 'Cancelar',
      },
    });

    dialogRef.afterClosed().subscribe((confirmed) => {
      if (confirmed) {
        this.accountPosting.deleting = true;

        this.dialogRef.close(this.accountPosting);
      }
    });
  }

  onAlgorithmTypeChange(value: any) {

    const accountId = this.accountPosting.accountId;

    if (accountId) {
      localStorage.setItem(
        this.getAlgorithmKey(accountId),
        this.accountPosting.algorithmType ?? ''
      );
    }

    this.onTypeChange();
  }

  onPreviousBusinessDayHolidayChanged(): void {
    if (this.accountPosting.type === 'Y' && this.accountPosting.algorithmType === '3') {
      this.onTypeChange();
    }
  }

  changeDays(
    delta: number,
    recalculate: boolean = true,
    persist: boolean = true,
    userEdited: boolean = true
  ): void {
    const control = this.accountPostingFormGroup.get('iofElapsedDaysFormControl');
    const value = Number(control?.value || 0);
    const days = Math.max(0, value + delta);

    control?.setValue(days, { emitEvent: persist });
    this.accountPosting.iofElapsedDays = days;
    if (userEdited) this.hasUserEditedIofDays = true;

    if (recalculate) {
      this.scheduleIofRecalculation();
    }
  }

  onIofElapsedDaysChanged(value: unknown): void {
    const days = this.toNonNegativeInt(value);
    const control = this.accountPostingFormGroup.get('iofElapsedDaysFormControl');
    if (String(days) !== String(value ?? '')) control?.setValue(days, { emitEvent: false });
    this.accountPosting.iofElapsedDays = days;
    this.hasUserEditedIofDays = true;
    this.scheduleIofRecalculation();
  }

  private scheduleIofRecalculation(): void {
    if (this.iofRecalculationTimer) clearTimeout(this.iofRecalculationTimer);

    this.iofRecalculationTimer = setTimeout(() => {
      this.iofRecalculationTimer = undefined;
      if (this.accountPosting.type === 'Y' && !this.noRecalculate) {
        void this.runIofRecalculation();
      }
    }, 700);
  }

  private async runIofRecalculation(): Promise<void> {
    if (this.pendingIofRecalculation) await this.pendingIofRecalculation;
    if (this.accountPosting.type !== 'Y' || this.noRecalculate) return;

    const calculation = this.onTypeChange();
    this.pendingIofRecalculation = calculation;
    try {
      await calculation;
    } finally {
      if (this.pendingIofRecalculation === calculation) this.pendingIofRecalculation = undefined;
    }
  }

  onAccountChanged(): void {
    if (this.isTransferMode()) {
      this.refreshTransferAccountsList();
      this.applyTransferDescription();
    }
  }

  removeValidatorsAndClearFields() {
    // Remove validators temporariamente para evitar erros enquanto limpa os campos
    const amountControl = this.accountPostingFormGroup.get('amountFormControl');
    const descriptionControl = this.accountPostingFormGroup.get('descriptionFormControl');

    amountControl?.clearValidators();
    descriptionControl?.clearValidators();

    // Limpa os campos específicos dos tipos anteriores
    this.accountPosting.description = '';
    amountControl?.setValue(null);
    this.accountPosting.grossAmount = null;
    this.accountPosting.note = null;
    this.accountPosting.totalIOF = undefined;
    this.accountPosting.totalIR = undefined;

    // Restaura os validators para os campos que são obrigatórios em alguns tipos
    amountControl?.setValidators(Validators.required);
    descriptionControl?.setValidators(Validators.required);
  }

  async onTypeChange(firstLoad: boolean = false) {
    this.noRecalculate = false;
    this.manualYieldApplicationIds.clear();
    this.isCalculating = true;

    if (this.accountPosting.type === 'Y') {
      this.calculationStatus = this.accountPosting.algorithmType === '3'
        && this.previousBusinessDayHoliday
        ? 'Calculando rendimento...'
        : 'Buscando taxa DI...';
    }

    try {

      if (!this.accountPosting.editing)
        this.removeValidatorsAndClearFields();

      if (this.accountPosting.type === 'Y') {
        this.accountPosting.description = 'Rendimento';

        const selectedAccount = this.accountPosting.accountsList?.find((a) => a.id === this.accountPosting.accountId);
        const account = selectedAccount ? { ...selectedAccount } : undefined;

        // O tipo pode mudar antes que a lista/conta selecionada esteja disponível.
        // Aguarda a próxima alteração da conta em vez de desreferenciar undefined.
        if (!account) {
          return;
        }

        if (account?.id && !this.accountApplications) {
          try {
            this.accountApplications = await firstValueFrom(this.accountApplicationsService.readByAccount(account.id));
          } catch {
            this.accountApplications = [];
          }
        }

        if (firstLoad && this.accountPosting.editing) {
          this.suppressInitialEditEvents = true;
          const savedApplicationDetails = this.accountPosting.applicationDetails ?? [];

          if (savedApplicationDetails.length > 0) {
            this.applicationDetails = savedApplicationDetails.map(detail => ({ ...detail }));
            this.applicationDetailsLoadedFromServer = true;
            this.captureApplicationBaseValues();
          }

          this.initialEditLoadCompleted = true;
          this.saldoBruto = this.round2(Number(this.accountPosting.totalGrossBalance ?? 0));
          this.saldoLiquido = this.round2(Number(this.accountPosting.totalBalance ?? 0));
          this.setControlValue('totalGrossBalanceFormControl', this.saldoBruto);
          this.setControlValue('totalBalanceFormControl', this.saldoLiquido);
          this.captureYieldBaseValues();
          return;
        }

        // Em inclusão retroativa, usa o saldo histórico anterior à data do lançamento.
        let historicalBalanceForEditing: { balance: number; grossBalance: number } | undefined;
        if (firstLoad && account?.id && !this.hasMultipleApplications && this.isRetroactiveDate()) {
          historicalBalanceForEditing = await firstValueFrom(
            this.accountPostingsService.getHistoricalBalance(
              account.id,
              new Date(this.accountPosting.date),
              this.accountPosting.id
            )
          );
        }

        const referenceBalance = Number(this.accountPosting.totalBalance ?? 0);
        const referenceGrossBalance = Number(this.accountPosting.totalGrossBalance ?? referenceBalance);
        const shouldRemoveOriginalYield = this.accountPosting.editing && !this.isHistoricalBalanceForYield;
        const originalAmount = shouldRemoveOriginalYield
          ? Number(this.accountPosting.originalAmount ?? 0)
          : 0;
        const originalGrossAmount = shouldRemoveOriginalYield
          ? Number(this.accountPosting.originalGrossAmount ?? this.accountPosting.originalAmount ?? 0)
          : 0;
        let currentBalanceForYield = this.round2(
          historicalBalanceForEditing?.balance ?? Number(this.accountPosting.currentBalanceForYield ?? referenceBalance) - originalAmount
        );
        let currentGrossBalanceForYield = this.round2(
          historicalBalanceForEditing?.grossBalance ?? Number(this.accountPosting.currentGrossBalanceForYield ?? referenceGrossBalance) - originalGrossAmount
        );

        const applicationsForYield = this.getYieldApplications();
        if (!this.hasMultipleApplications && applicationsForYield.length > 0) {
          const launchDateForApplications = new Date(this.accountPosting.date);
          launchDateForApplications.setHours(0, 0, 0, 0);

          const applicationBalances = await Promise.all(
            applicationsForYield.map(async application => ({
              grossBalance: await this.getApplicationGrossBalanceBefore(application, launchDateForApplications),
              netBalance: await this.getApplicationNetBalanceBefore(application, launchDateForApplications),
              iofElapsedDays: await this.getApplicationIofDaysBefore(application, launchDateForApplications),
            }))
          );

          if (applicationBalances.length === 1 && !this.hasUserEditedIofDays) {
            const iofElapsedDays = applicationBalances[0].iofElapsedDays;
            this.accountPosting.iofElapsedDays = iofElapsedDays;
            this.accountPostingFormGroup.get('iofElapsedDaysFormControl')
              ?.setValue(iofElapsedDays, { emitEvent: false });
          }
        }

        account!.totalBalance = currentBalanceForYield;
        account!.totalBalanceGross = currentGrossBalanceForYield;

        this.saldoBruto = this.round2(currentGrossBalanceForYield + Number(this.accountPosting.grossAmount ?? 0));
        this.saldoLiquido = this.round2(currentBalanceForYield + Number(this.accountPosting.amount ?? 0));

        this.prepareApplicationDetails();
        this.isApplyingSuggestedYield = true;

        try {
          if (this.hasMultipleApplications) {
            // Múltiplas aplicações usam exclusivamente o cálculo individual.
            this.accountPosting.grossAmount = 0;
            this.accountPosting.amount = 0;
            this.accountPosting.totalIOF = 0;
            this.accountPosting.totalIR = 0;

            await this.calculateApplicationDetails(account!);
            this.recalculateApplicationTotals();
          } else {
            let suggestYield: {
              grossYield: number;
              netYield: number;
              totalGross: number;
              totalNet: number;
              iofTotal: number;
              irTotal: number;
              totalAplicado: number;
              diRatePercent?: number;
              diRateDate?: Date;
              diRateFallback?: boolean;
            } = {
              grossYield: 0,
              netYield: 0,
              totalGross: 0,
              totalNet: 0,
              iofTotal: 0,
              irTotal: 0,
              totalAplicado: 0,
              diRatePercent: undefined,
              diRateDate: undefined,
              diRateFallback: undefined
            };

            if (this.accountPosting.algorithmType === '1') {
              suggestYield = await this.yieldService.suggestYield1(
                account!,
                this.accountPosting.date,
                this.accountPosting.iofElapsedDays ?? undefined
              );
            }
            else if (this.accountPosting.algorithmType === '2') {
              suggestYield = await this.yieldService.suggestYield2(account!);
            }
            else if (this.accountPosting.algorithmType === '3') {
              suggestYield = await this.yieldService.suggestYield3(
                account!,
                this.accountPosting.date,
                this.accountPosting.iofElapsedDays!,
                this.accountPosting.totalPreviousYield!,
                this.previousBusinessDayHoliday
              );
            }
            else if (this.accountPosting.algorithmType === '4' || this.accountPosting.algorithmType === '5') {
              suggestYield = await this.yieldService.suggestYield4(
                account!,
                this.accountPosting.date,
                this.accountPosting.iofElapsedDays!,
                this.accountPosting.totalPreviousYield!
              );
            }

            this.captureDiRate(suggestYield);

            this.accountPosting.grossAmount = suggestYield.grossYield;
            this.accountPosting.amount = suggestYield.netYield;
            this.accountPosting.totalIOF = suggestYield.iofTotal;
            this.accountPosting.totalIR = suggestYield.irTotal;
            this.accountPosting.totalGrossBalance = this.round2(
              currentGrossBalanceForYield + suggestYield.grossYield
            );
            this.accountPosting.totalBalance = this.round2(
              currentBalanceForYield + suggestYield.netYield
            );

            this.saldoBruto = this.accountPosting.totalGrossBalance;
            this.saldoLiquido = this.accountPosting.totalBalance;
            this.setControlValue('totalBalanceFormControl', this.saldoLiquido);
            this.captureYieldBaseValues();
          }

          this.cd.detectChanges();
        } finally {
          setTimeout(() => {
            this.isApplyingSuggestedYield = false;
          });
        }
      } else if (this.accountPosting.type === 'C') {
        this.accountPosting.description = 'Troco';
      } else if (this.accountPosting.type === 'T') {
        this.restoreCurrentAccountBalances();
        this.refreshTransferAccountsList();

        // 2) descrição automática (origem sempre “Transferido para X”)
        this.applyTransferDescription();

        // 4) valida o form para refletir required/invalid
        this.updateTransferValidators();
      } else {
        this.restoreCurrentAccountBalances();
        if (
          this.accountPosting.description === 'Rendimento' ||
          this.accountPosting.description === 'Troco'
        ) {
          this.accountPosting.description = '';
        }
      }
    } finally {
      this.updateYieldAmountValidator();
      this.calculationStatus = '';
      this.isCalculating = false;
    }
  }

  validateTransferMode(showMessage: boolean): boolean {
    if (!this.isTransferMode()) return true;

    if (!this.accountPosting.toAccountId) {
      if (showMessage) this.messenger.message('Selecione a conta destino.');
      return false;
    }

    if (this.accountPosting.toAccountId === this.accountPosting.accountId) {
      if (showMessage) this.messenger.message('A conta destino deve ser diferente da conta de origem.');
      return false;
    }

    return true;
  }

  updateTransferValidators(): void {
    const ctrl = this.accountPostingFormGroup.get('toAccountIdFormControl');
    if (!ctrl) return;

    ctrl.setValidators([Validators.required]);
    ctrl.updateValueAndValidity({ emitEvent: false });
  }

  refreshTransferAccountsList(): void {
    const source = this.accountPosting.accountsList || [];
    const origin = this.accountPosting.accountId;

    this.transferAccountsList = (origin
      ? source.filter(a => a.id !== origin)
      : source.slice())
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' }));

    if (this.accountPosting.toAccountId && this.accountPosting.toAccountId === origin) {
      this.accountPosting.toAccountId = undefined;

      const ctrl = this.accountPostingFormGroup.get('toAccountIdFormControl');
      if (ctrl) ctrl.setValue(undefined, { emitEvent: false });
    }
  }

  isTransferMode(): boolean {
    return this.accountPosting.type === 'T';
  }

  useFullAccountBalance(): void {
    if (!this.isTransferMode()) return;

    const amount = this.round2(Number(this.accountPosting.currentBalanceForYield ?? this.initialCurrentBalanceForYield));
    const grossAmount = this.round2(Number(
      this.accountPosting.currentGrossBalanceForYield ?? this.initialCurrentGrossBalanceForYield ?? amount
    ));

    this.accountPosting.amount = amount;
    this.accountPosting.grossAmount = grossAmount;
    this.setControlValue('amountFormControl', amount);
    this.setControlValue('grossAmountFormControl', grossAmount);
  }

  private restoreCurrentAccountBalances(): void {
    if (this.accountPosting.editing) return;

    const netBalance = this.round2(Number(
      this.accountPosting.currentBalanceForYield ?? this.initialCurrentBalanceForYield
    ));
    const grossBalance = this.round2(Number(
      this.accountPosting.currentGrossBalanceForYield ?? this.initialCurrentGrossBalanceForYield ?? netBalance
    ));

    this.accountPosting.totalBalance = netBalance;
    this.accountPosting.totalGrossBalance = grossBalance;
    this.saldoLiquido = netBalance;
    this.saldoBruto = grossBalance;
    this.setControlValue('totalBalanceFormControl', netBalance);
    this.setControlValue('totalGrossBalanceFormControl', grossBalance);
  }

  onToAccountChanged(): void {
    if (!this.isTransferMode()) return;
    this.applyTransferDescription();
  }

  applyTransferDescription(): void {
    if (!this.isTransferMode()) return;

    const destino = this.getAccountName(this.accountPosting.toAccountId);
    this.accountPosting.description = destino
      ? ('Transferido para ' + destino)
      : 'Transferência entre contas';

    const control = this.accountPostingFormGroup.get('descriptionFormControl');

    if (control) {
      control.setValue(this.accountPosting.description, { emitEvent: false });
    }
  }

  private getAccountName(accountId?: number): string {
    if (!accountId) return '';
    const account = this.accountPosting.accountsList?.find(a => a.id === accountId);
    return account?.name ?? '';
  }

  private isRetroactiveDate(): boolean {
    const postingDate = new Date(this.accountPosting.date);
    const today = new Date();

    postingDate.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);

    return postingDate < today;
  }

  private round2(value: number): number {
    return +(Number(value || 0).toFixed(2));
  }

  private captureYieldBaseValues(): void {
    this.baseGrossAmount = this.round2(Number(this.accountPosting.grossAmount || 0));
    this.baseAmount = this.round2(Number(this.accountPosting.amount || 0));
    this.baseSaldoBruto = this.round2(Number(this.saldoBruto || 0));
    this.baseSaldoLiquido = this.round2(Number(this.saldoLiquido || 0));
    this.baseTotalIOF = this.round2(Number(this.accountPosting.totalIOF || 0));
    this.baseTotalIR = this.round2(Number(this.accountPosting.totalIR || 0));

    this.yieldBaseCaptured = true;
  }

  private ensureYieldBaseValues(): void {
    if (this.yieldBaseCaptured) return;

    this.captureYieldBaseValues();
  }

  private setControlValue(controlName: string, value: number | null): void {
    this.accountPostingFormGroup.get(controlName)?.setValue(value, { emitEvent: false });
  }

  private getGrossDelta(): number {
    return this.round2(Number(this.saldoBruto || 0) - this.baseSaldoBruto);
  }

  private getTaxDelta(): number {
    const iofDelta = this.round2(Number(this.accountPosting.totalIOF || 0) - this.baseTotalIOF);
    const irDelta = this.round2(Number(this.accountPosting.totalIR || 0) - this.baseTotalIR);

    return this.round2(iofDelta + irDelta);
  }

  private canRecalculateYield(): boolean {
    return this.accountPosting.type === 'Y' &&
      !this.noRecalculate &&
      !this.isCalculating &&
      !this.isApplyingSuggestedYield &&
      !this.suppressInitialEditEvents;
  }

  setTitle() {
    return (
      'Lançamento - ' + (this.accountPosting.editing ? 'Editar' : 'Incluir')
    );
  }

  toNonNegativeInt(value: any): number {
    const n = Number(value);
    if (isNaN(n)) return 0;
    return Math.max(0, Math.trunc(n));
  }

  ngOnDestroy(): void {
    if (this.iofDaysSub) { this.iofDaysSub.unsubscribe(); }
    if (this.iofRecalculationTimer) clearTimeout(this.iofRecalculationTimer);
  }

  onValorBrutoChanged($event: any) {
    this.calculaSaldoBruto();
    this.calculaSaldoLiquido();
    this.calculaValor();
  }

  onSaldoBrutoChanged($event: any) {
    this.calculaValorBruto();
    this.calculaSaldoLiquido();
    this.calculaValor();
  }

  onTotalIOFChanged($event: any) {
    this.calculaSaldoLiquido();
    this.calculaValor();
  }

  onTotalIRChanged($event: any) {
    this.calculaSaldoLiquido();
    this.calculaValor();
  }

  onValorChanged($event: any) {
    if (this.isTransferMode()) {
      const amount = this.round2(Number(this.accountPosting.amount || 0));
      const grossAmount = this.isFullBalanceTransfer()
        ? this.round2(Number(
          this.accountPosting.currentGrossBalanceForYield ?? this.initialCurrentGrossBalanceForYield ?? amount
        ))
        : amount;
      this.accountPosting.grossAmount = grossAmount;
      if (this.isFullBalanceTransfer()) {
        this.accountPosting.totalBalance = 0;
        this.accountPosting.totalGrossBalance = 0;
        this.saldoLiquido = 0;
        this.saldoBruto = 0;
        this.setControlValue('totalBalanceFormControl', 0);
        this.setControlValue('totalGrossBalanceFormControl', 0);
      }
      this.setControlValue('grossAmountFormControl', grossAmount);
      return;
    }

    this.calculaSaldoLiquido(true);
  }

  private isFullBalanceTransfer(): boolean {
    if (!this.isTransferMode()) return false;

    const transferredAmount = this.round2(Number(this.accountPosting.amount ?? 0));
    const currentNetBalance = this.round2(Number(
      this.accountPosting.currentBalanceForYield ?? this.initialCurrentBalanceForYield
    ));

    return transferredAmount >= currentNetBalance;
  }

  onInitialEditInteraction(): void {
    if (this.accountPosting.editing) this.suppressInitialEditEvents = false;
  }

  calculaSaldoBruto(): void {
    if (!this.canRecalculateYield()) return;
    this.ensureYieldBaseValues();

    this.isCalculating = true;

    try {
      const delta = this.round2(Number(this.accountPosting.grossAmount || 0) - this.baseGrossAmount);
      const valor = this.round2(this.baseSaldoBruto + delta);

      this.saldoBruto = valor;
      this.setControlValue('totalGrossBalanceFormControl', valor);
    } finally {
      this.isCalculating = false;
    }
  }

  calculaValorBruto(): void {
    if (!this.canRecalculateYield()) return;
    this.ensureYieldBaseValues();

    this.isCalculating = true;

    try {
      const delta = this.round2(Number(this.saldoBruto || 0) - this.baseSaldoBruto);
      const valor = this.round2(this.baseGrossAmount + delta);

      this.accountPosting.grossAmount = valor;
      this.setControlValue('grossAmountFormControl', valor);
    } finally {
      this.isCalculating = false;
    }
  }

  calculaSaldoLiquido(byValor: boolean = false): void {
    if (!this.canRecalculateYield()) return;
    this.ensureYieldBaseValues();

    this.isCalculating = true;

    try {
      let valor: number;

      if (byValor) {
        const delta = this.round2(Number(this.accountPosting.amount || 0) - this.baseAmount);
        valor = this.round2(this.baseSaldoLiquido + delta);
      }
      else {
        valor = this.round2(this.baseSaldoLiquido + this.getGrossDelta() - this.getTaxDelta());
      }

      this.saldoLiquido = valor;
      this.setControlValue('totalBalanceFormControl', valor);
    } finally {
      this.isCalculating = false;
    }
  }

  calculaValor(): void {
    if (!this.canRecalculateYield()) return;
    this.ensureYieldBaseValues();

    this.isCalculating = true;

    try {
      const delta = this.round2(Number(this.saldoLiquido || 0) - this.baseSaldoLiquido);
      const valor = this.round2(this.baseAmount + delta);

      this.accountPosting.amount = valor;
      this.setControlValue('amountFormControl', valor);
    } finally {
      this.isCalculating = false;
    }
  }
}
