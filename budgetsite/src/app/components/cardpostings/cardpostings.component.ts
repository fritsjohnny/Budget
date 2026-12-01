import {
  Component,
  HostBinding,
  OnInit,
  Input,
  SimpleChanges,
  ViewChild,
  ChangeDetectorRef,
  ElementRef,
  EventEmitter,
  Output,
} from '@angular/core';
import { CardsPostings } from '../../models/cardspostings.model';
import { CardPostingsService } from '../../services/cardpostings/cardpostings.service';
import { MatDialog } from '@angular/material/dialog';
import { People } from 'src/app/models/people.model';
import { PeopleService } from 'src/app/services/people/people.service';
import { CardsPostingsDTO } from 'src/app/models/cardspostingsdto.model';
import { CardReceiptsService } from 'src/app/services/cardreceipts/cardreceipts.service';
import { Accounts } from 'src/app/models/accounts.model';
import { AccountService } from 'src/app/services/account/account.service';
import { CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { Categories } from 'src/app/models/categories.model';
import { CategoryService } from 'src/app/services/category/category.service';
import { ExpenseService } from 'src/app/services/expense/expense.service';
import { ExpensesByCategories } from 'src/app/models/expensesbycategories';
import { CardService } from 'src/app/services/card/card.service';
import { Cards } from 'src/app/models/cards.model';
import { MatTableDataSource } from '@angular/material/table';
import { CardPostingsDialog } from './cardpostings-dialog/cardpostings-dialog';
import { CardPostingsModernDialog } from './cardpostings-dialog/cardpostings-modern-dialog';
import { CardStatementReconciliationComponent } from '../cardstatements/card-statement-reconciliation.component';
import { CardReceiptsDialog } from './cardreceipts-dialog/cardreceipts-dialog';
import { CardReceiptsModernDialog } from './cardreceipts-dialog/cardreceipts-modern-dialog';
import { Messenger } from 'src/app/common/messenger';
import { CardsInvoiceClosing } from 'src/app/models/cardsinvoiceclosing.model';
import { CardsInvoiceClosingService } from 'src/app/services/cardsinvoiceclosing/cardsinvoiceclosing.service';
import { forkJoin, of } from 'rxjs';
import { catchError, finalize } from 'rxjs/operators';
import { prepareApiDates } from 'src/app/utils/api-date.util';
import type { CardNotificationContext } from '../cardsnotifications/cardsnotifications.component';
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
} from 'src/app/shared/confirm-dialog/confirm-dialog.component';

@Component({
  selector: 'app-cardpostings',
  templateUrl: './cardpostings.component.html',
  styleUrls: ['./cardpostings.component.scss'],
})
export class CardPostingsComponent implements OnInit {
  @Input() modernLayout: boolean = false;

  get modernLayoutContext(): CardPostingsComponent {
    return this;
  }

  @HostBinding('class.modern-layout-active')
  get modernLayoutActive(): boolean {
    return this.modernLayout;
  }


  private get cardPostingsDialogComponent(): any {
    return this.modernLayout ? CardPostingsModernDialog : CardPostingsDialog;
  }

  private get cardReceiptsDialogComponent(): any {
    return this.modernLayout ? CardReceiptsModernDialog : CardReceiptsDialog;
  }

  @Input() cardId?: number;
  @Input() reference?: string;
  @Input() refreshRequest = 0;
  @Input() silentRefreshRequest = 0;
  @Output() silentRefreshCompleted = new EventEmitter<void>();
  private pendingSilentRefreshParts = 0;

  private finishSilentRefreshPart(): void {
    this.pendingSilentRefreshParts--;
    if (this.pendingSilentRefreshParts <= 0) {
      this.silentRefreshCompleted.emit();
    }
  }

  @Output() notificationContextChange = new EventEmitter<CardNotificationContext>();
  @Output() invoiceClosingRequested = new EventEmitter<void>();

  @ViewChild('input') filterInput!: ElementRef;

  cardpostings!: CardsPostings[];
  cardpostingspeople!: CardsPostingsDTO[];
  expensesByCategories!: ExpensesByCategories[];
  displayedColumns = ['index', 'date', 'card', 'description', 'amount', 'actions'];
  displayedPeopleColumns = [
    'person',
    'toReceive',
    'received',
    'remaining',
    'actions',
  ];
  displayedCategoriesColumns = ['category', 'amount', 'perc'];
  total: number = 0;

  toReceiveTotalPeople: number = 0;
  receivedTotalPeople: number = 0;
  remainingTotalPeople: number = 0;
  amountTotalCategory: number = 0;
  percTotalCategory: number = 0;
  myTotal: number = 0;
  percMyTotal: string = '0,00%';
  othersTotal: number = 0;
  percOthersTotal: string = '0,00%';
  inTheCycleTotal: number = 0;
  outTheCycleTotal: number = 0;
  percInTheCycleTotal: string = '0,00%';
  percOutTheCycleTotal: string = '0,00%';
  hideProgress: boolean = true;
  loadingMessage: string = 'Carregando lançamentos do cartão...';
  editing: boolean = false;
  peopleList?: People[];
  categoriesList?: Categories[];
  cardsList?: Cards[];
  accountsList?: Accounts[];
  cardPostingsPanelExpanded: boolean = false;
  cardSummaryPanelExpanded: boolean = true;
  peoplePanelExpanded: boolean = false;
  categoryPanelExpanded: boolean = false;
  private _checkCard: boolean = false;
  private checkedCardPostingIds = new Set<number>();
  private ignoredCardPostingIds = new Set<number>();

  get checkCard(): boolean {
    return this._checkCard;
  }

  set checkCard(value: boolean) {
    this._checkCard = value;

    if (!value) {
      this.clearCardPostingChecks();
      this.clearIgnoredCardPostings();
    }
  }

  justMyShopping: boolean = false;
  darkTheme?: boolean;
  cardPostingsLength: number = 0;

  filterOpend: boolean = false;
  dataSource = new MatTableDataSource(this.cardpostings);
  dataSourceCategories = new MatTableDataSource(this.expensesByCategories);

  hideFuturePurchases: boolean = false;
  justLastParcel: boolean = false;
  justOthersShopping: boolean = false;
  showOptions = false;
  justFirstParcel: boolean = false;
  justOthersParcels: boolean = false;
  justSingleParcel: boolean = false;

  startingParcels: number | null = null;
  endingParcels: number | null = null;
  othersParcels: number | null = null;
  singleParcels: number | null = null;
  private cardPostingsReloadInProgress = false;
  private cardPostingsReloadRequestId = 0;
  private pendingCardPostingFocus?: {
    id: number;
    cardId: number;
    reference: string;
  };
  focusedCardPostingId?: number;
  currentInvoiceClosing?: CardsInvoiceClosing;
  validatingInvoiceClosing = false;
  savingCardPosting = false;
  
  detectedPurchasesCount = 0;
  notificationReloadRequest = 0;
  deletedCardPosting?: CardsPostings;

  constructor(
    private cardPostingsService: CardPostingsService,
    private cardReceiptsService: CardReceiptsService,
    private peopleService: PeopleService,
    private accountService: AccountService,
    private expenseService: ExpenseService,
    private categoryService: CategoryService,
    private cardService: CardService,
    public dialog: MatDialog,
    private cd: ChangeDetectorRef,
    private elementRef: ElementRef,
    private messenger: Messenger,
    private invoiceClosingService: CardsInvoiceClosingService
  ) { }

  ngOnInit(): void {
    this.darkTheme = document.documentElement.classList.contains('dark-theme');

    this.getTotalAmount();

    this.hideProgress = false;

    this.getLists();

    this.cardPostingsPanelExpanded =
      localStorage.getItem('cardPostingsPanelExpanded') === 'true';
    this.peoplePanelExpanded =
      localStorage.getItem('peoplePanelExpanded') === 'true';
    this.categoryPanelExpanded =
      localStorage.getItem('categoryPanelExpanded') === 'true';

    const storedCardSummaryPanelExpanded = localStorage.getItem('cardSummaryPanelExpanded');
    this.cardSummaryPanelExpanded = storedCardSummaryPanelExpanded !== 'false';
  }

  getLists(onComplete?: () => void) {
    const reference = this.reference;
    let pendingRequests = 4;
    const finishRequest = () => {
      this.finishAuxiliaryLoading();
      pendingRequests--;
      if (pendingRequests === 0) onComplete?.();
    };

    this.peopleService.read().subscribe({
      next: (people) => {
        this.peopleList = people;

        finishRequest();
      },
      error: finishRequest,
    });

    this.categoryService.readWithExpenses(reference!).subscribe({
      next: (categories) => {
        if (this.reference !== reference) {
          finishRequest();
          return;
        }
        this.categoriesList = categories.sort((a, b) =>
          a.name.localeCompare(b.name)
        );

        finishRequest();
      },
      error: finishRequest,
    });

    this.cardService.readAvailable(reference, this.getCurrentLocalDate()).subscribe({
      next: (cards) => {
        if (this.reference !== reference) {
          finishRequest();
          return;
        }

        this.cardsList = cards.sort((a, b) => a.name.localeCompare(b.name));

        finishRequest();
      },
      error: finishRequest,
    });

    this.accountService.readNotDisabled().subscribe({
      next: (accounts) => {
        this.accountsList = accounts;

        finishRequest();
      },
      error: finishRequest,
    });

  }

  private getCurrentLocalDate(): string {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  private finishAuxiliaryLoading(): void {
    if (!this.cardPostingsReloadInProgress) {
      this.hideProgress = true;
    }
  }

  setCardPostingSaving(saving: boolean): void {
    this.savingCardPosting = saving;
  }

  refresh(silent: boolean = false) {
    if (silent) this.pendingSilentRefreshParts = 2;
    this.currentInvoiceClosing = undefined;
    if (this.cardId && this.cardId > 0 && this.reference) {
      this.invoiceClosingService.ensure(this.cardId, this.reference).subscribe({
        next: closing => this.currentInvoiceClosing = closing,
      });
    }

    this.getLists(silent ? () => this.finishSilentRefreshPart() : undefined);

    if (this.cardId! >= 0 && this.reference) {

      this.displayedColumns = this.cardId! == 0
        ? ['index', 'date', 'description', 'amount', 'card', 'actions']
        : ['index', 'date', 'description', 'amount', 'actions'];

      if (!silent) this.hideProgress = false;

      this.reloadCardPostings(silent);
    } else if (silent) {
      this.finishSilentRefreshPart();
    }
  }

  // Recarrega apenas os lançamentos do cartão/referência atual, reaplica os
  // filtros ativos e recalcula totais/agrupamentos relacionados. Usado após
  // inclusões, clonagens e reordenação por data, já que o backend pode ter
  // recalculado a posição de vários registros além do que foi criado/alterado.
  private reloadCardPostings(
    silent: boolean = false,
    finishSilentRefresh: boolean = true
  ): void {
    const requestId = ++this.cardPostingsReloadRequestId;

    if (!(this.cardId! >= 0) || !this.reference) {
      this.cardPostingsReloadInProgress = false;
      this.hideProgress = true;
      this.savingCardPosting = false;
      if (silent && finishSilentRefresh) this.finishSilentRefreshPart();
      return;
    }

    this.cardPostingsReloadInProgress = true;

    if (!silent && !this.savingCardPosting) {
      this.hideProgress = false;
    }

    const cardId = this.cardId!;
    const reference = this.reference;

    forkJoin({
      cardpostings: this.cardPostingsService.read(cardId, reference),
      cardpostingspeople: this.cardPostingsService
        .readCardsPostingsPeople(cardId, reference)
        .pipe(catchError(() => of(this.cardpostingspeople ?? []))),
      expensesByCategories: this.expenseService
        .readByCategories(reference, cardId === 0 ? -1 : cardId)
        .pipe(catchError(() => of(this.expensesByCategories ?? []))),
    }).pipe(
      finalize(() => {
        if (requestId !== this.cardPostingsReloadRequestId) return;

        this.cardPostingsReloadInProgress = false;
        this.hideProgress = true;
        this.savingCardPosting = false;
        if (silent && finishSilentRefresh) this.finishSilentRefreshPart();
      })
    ).subscribe({
      next: ({ cardpostings, cardpostingspeople, expensesByCategories }) => {
        if (
          requestId !== this.cardPostingsReloadRequestId ||
          this.cardId !== cardId ||
          this.reference !== reference
        ) {
          return;
        }

        this.cardpostings = cardpostings.sort((a, b) => b.position! - a.position!);
        this.restoreCardPostingChecks();
        this.restoreIgnoredCardPostings();
        this.cardpostingspeople = cardpostingspeople.filter(item => item.person !== '');
        this.expensesByCategories = expensesByCategories;
        this.dataSourceCategories.data = expensesByCategories;

        this.setDataByFilters();
        this.getTotalPeople();
        this.getTotalByCategories();
        this.checkDueAlerts();
        this.focusPendingCardPosting(cardId, reference);
      },
    });
  }

  setDataByFilters(): void {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // 1. parte base: esconder compras futuras se marcado
    let filtered = this.cardpostings.filter(p => {
      if (!this.hideFuturePurchases) {
        return true;
      }

      const purchaseDate = new Date(p.date);
      purchaseDate.setHours(0, 0, 0, 0);

      return purchaseDate <= today;
    });

    // 2. apenas minhas compras
    if (this.justMyShopping) {
      filtered = filtered.filter(p => !p.others);
    }

    // 3. apenas compras de terceiros
    if (this.justOthersShopping) {
      filtered = filtered.filter(p => p.others);
    }

    // 4. apenas primeira parcela
    if (this.justFirstParcel) {
      filtered = filtered.filter(p => {
        // manter só se essa é a primeira parcela e tem mais de 1 parcela
        return p.parcelNumber === 1 && p.parcels! > 1;
      }
      );
    }

    // 5. apenas última parcela
    if (this.justLastParcel) {
      filtered = filtered.filter(p => {
        // manter só se essa é a última parcela e tem mais de 1 parcela
        return p.parcelNumber === p.parcels && p.parcels! > 1;
      });
    }

    // 6. apenas demais parcelas
    if (this.justOthersParcels) {
      filtered = filtered.filter(p => {
        // manter só se essa não é a primeira nem a última parcela e tem mais de 2 parcelas
        return p.parcels! > 2 && p.parcelNumber! > 1 && p.parcelNumber! < p.parcels!;
      });
    }

    // 7. parcela única
    if (this.justSingleParcel) {
      filtered = filtered.filter(p => {
        // manter só se essa é parcela única
        return p.parcels! === 1;
      });
    }

    if (this.cardId! == 0) {
      // ordenar por data desc
      filtered = filtered.sort((a, b) => {
        const dateA = a.date ? new Date(a.date).getTime() : 0;
        const dateB = b.date ? new Date(b.date).getTime() : 0;
        return dateB - dateA;
      });
    }

    // 7. atualiza datasource e tamanho
    this.setCardPostingsDataSource(filtered);

    // 8. recalcula totais / % / ciclo etc.
    this.getTotalAmount();
  }

  private setCardPostingsDataSource(postings: CardsPostings[]): void {
    const currentTextFilter = this.dataSource?.filter ?? '';

    this.dataSource = new MatTableDataSource(postings);
    this.dataSource.filter = currentTextFilter;
    this.cardPostingsLength = this.dataSource.filteredData.length;
  }

  ngOnChanges(changes: SimpleChanges): void {
    const cardChanged = changes['cardId'] && !changes['cardId'].firstChange &&
      changes['cardId'].previousValue !== changes['cardId'].currentValue;
    const referenceChanged = changes['reference'] && !changes['reference'].firstChange &&
      changes['reference'].previousValue !== changes['reference'].currentValue;

    if (cardChanged || referenceChanged) {
      this.checkCard = false;
    }

    this.refresh(
      !!changes['silentRefreshRequest'] && !changes['silentRefreshRequest'].firstChange
    );
  }

  getCardsPostingsPeople() {
    this.cardPostingsService
      .readCardsPostingsPeople(this.cardId, this.reference)
      .subscribe({
        next: (cardpostingspeople) => {
          this.cardpostingspeople = cardpostingspeople.filter(
            (t) => t.person !== ''
          );

          this.getTotalPeople();

          this.finishAuxiliaryLoading();
        },
        error: () => this.finishAuxiliaryLoading(),
      });
  }

  getExpensesByCategories() {
    this.expenseService
      .readByCategories(this.reference!, this.cardId! == 0 ? -1 : this.cardId!)
      .subscribe({
        next: (expensesByCategories) => {
          this.expensesByCategories = expensesByCategories;
        this.dataSourceCategories.data = expensesByCategories;

          this.getTotalByCategories();

          this.finishAuxiliaryLoading();
        },
        error: () => this.finishAuxiliaryLoading(),
      });
  }

  getTotalAmount(): void {
    const source = this.dataSource?.filteredData ?? this.cardpostings ?? [];
    const balanceSource = this.checkCard
      ? source.filter(posting => !this.isCardPostingIgnored(posting))
      : source;

    this.total = balanceSource
      .map((t) => t.amount)
      .reduce((acc, value) => acc + value, 0);

    this.myTotal = balanceSource
      .filter((t) => !t.others)
      .map((t) => t.amount)
      .reduce((acc, value) => acc + value, 0);

    this.othersTotal = balanceSource
      .filter((t) => t.others)
      .map((t) => t.amount)
      .reduce((acc, value) => acc + value, 0);

    this.percMyTotal =
      (this.total ? (this.myTotal / this.total) * 100 : 0).toFixed(2) + '%';

    this.percOthersTotal =
      (this.total ? (this.othersTotal / this.total) * 100 : 0).toFixed(2) + '%';

    if (this.justMyShopping) {
      this.inTheCycleTotal = balanceSource
        .filter((t) => !t.others && (t.parcelNumber === 1 || t.parcelNumber == null))
        .map((t) => t.amount)
        .reduce((acc, value) => acc + value, 0);

      this.outTheCycleTotal = balanceSource
        .filter((t) => !t.others && t.parcelNumber! > 1)
        .map((t) => t.amount)
        .reduce((acc, value) => acc + value, 0);
    } else {
      this.inTheCycleTotal = balanceSource
        .filter((t) => t.parcelNumber === 1 || t.parcelNumber == null)
        .map((t) => t.amount)
        .reduce((acc, value) => acc + value, 0);

      this.outTheCycleTotal = balanceSource
        .filter((t) => t.parcelNumber! > 1)
        .map((t) => t.amount)
        .reduce((acc, value) => acc + value, 0);
    }

    this.startingParcels = balanceSource
      .filter(t => t.parcels! > 1 && t.parcelNumber == 1)
      .map(t => t.amount)
      .reduce((acc, value) => acc + value, 0) ?? 0;

    this.endingParcels = balanceSource
      .filter(t => t.parcels! > 1 && t.parcelNumber == t.parcels)
      .map(t => t.amount)
      .reduce((acc, value) => acc + value, 0) ?? 0;

    this.othersParcels = balanceSource
      .filter(t => t.parcels! > 1 && t.parcelNumber! > 1 && t.parcelNumber! < t.parcels!)
      .map(t => t.amount)
      .reduce((acc, value) => acc + value, 0) ?? 0;

    this.singleParcels = balanceSource
      .filter(t => t.parcels! === 1)
      .map(t => t.amount)
      .reduce((acc, value) => acc + value, 0) ?? 0;

    this.cardPostingsLength = source.length;

    this.percInTheCycleTotal =
      (this.total ? (this.inTheCycleTotal / this.total) * 100 : 0).toFixed(2) + '%';

    this.percOutTheCycleTotal =
      (this.total ? (this.outTheCycleTotal / this.total) * 100 : 0).toFixed(2) + '%';
  }

  getTotalPeople() {
    this.toReceiveTotalPeople = this.cardpostingspeople
      ? this.cardpostingspeople
        .map((t) => t.toReceive)
        .reduce((acc, value) => acc + value, 0)
      : 0;

    this.receivedTotalPeople = this.cardpostingspeople
      ? this.cardpostingspeople
        .map((t) => t.received)
        .reduce((acc, value) => acc + value, 0)
      : 0;

    this.remainingTotalPeople = this.cardpostingspeople
      ? this.cardpostingspeople
        .map((t) => t.remaining)
        .reduce((acc, value) => acc + value, 0)
      : 0;
  }

  getTotalByCategories() {
    this.amountTotalCategory = this.expensesByCategories
      ? this.expensesByCategories
        .map((t) => t.amount!)
        .reduce((acc, value) => acc + value, 0)
      : 0;

    this.percTotalCategory = this.expensesByCategories
      ? this.expensesByCategories
        .map((t) => t.perc!)
        .reduce((acc, value) => acc + value, 0)
      : 0;
  }

  requestInvoiceClosing(): void {
    if (!this.cardId || this.cardId <= 0 || !this.reference || this.validatingInvoiceClosing) return;

    this.invoiceClosingRequested.emit();
  }

  add(): void {
    if (!this.cardId || this.cardId <= 0) {
      this.messenger.errorHandler('Selecione um cartão específico para incluir um lançamento.');
      return;
    }
    if (!this.reference || this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(this.cardId, this.reference).pipe(finalize(() => this.validatingInvoiceClosing = false)).subscribe({
      next: closing => this.openAdd(closing)
    });
  }

  private openAdd(invoiceClosing: CardsInvoiceClosing) {
    this.editing = false;

    const dialogRef = this.dialog.open(this.cardPostingsDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.modernLayout ? 'modern-entry-dialog-panel' : undefined,
      data: {
        reference: this.reference,
        cardId: this.cardId,
        parcels: 1,
        parcelNumber: 1,
        peopleList: this.peopleList,
        categoriesList: this.categoriesList,
        cardsList: this.cardsList,
        expensesList: [],
        editing: this.editing,
        adding: true,
        provisioned: false,
        invoiceClosing,
        allowClosedInvoiceOperation: false,
      },
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.loadingMessage = 'Salvando lançamento...';
      this.savingCardPosting = true;

        const payload = prepareApiDates(result, ['date', 'dueDate']);
        this.cardPostingsService.create(payload).subscribe({
          next: (cardpostings) => {
            this.categoriesList = result.categoriesList;
            this.peopleList = result.peopleList;

            this.onCardPostingCreated(cardpostings);
          },
          error: () => this.savingCardPosting = false,
        });
      }
    });
  }

  clone(cardPosting: CardsPostings): void {
    if (this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(cardPosting.cardId, cardPosting.reference).pipe(finalize(() => this.validatingInvoiceClosing = false)).subscribe({
      next: closing => this.openClone(cardPosting, closing, false)
    });
  }

   cancel(cardPosting: CardsPostings): void {
     if (this.validatingInvoiceClosing) return;
     this.validatingInvoiceClosing = true;
     this.invoiceClosingService.ensure(cardPosting.cardId, cardPosting.reference).pipe(finalize(() => this.validatingInvoiceClosing = false)).subscribe({
       next: closing => this.openClone(cardPosting, closing, true)
     });
   }

   private openClone(cardPosting: CardsPostings, invoiceClosing: CardsInvoiceClosing, isCancellation: boolean = false): void {
    this.editing = false;

    const dialogRef = this.dialog.open(this.cardPostingsDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.modernLayout ? 'modern-entry-dialog-panel' : undefined,
      data: {
        id: undefined,
        cardId: cardPosting.cardId,
        physicalCardId: cardPosting.physicalCardId,
        date: cardPosting.date,
        reference: cardPosting.reference,
        position: undefined,
        description: cardPosting.description,
        peopleId: cardPosting.peopleId,
        parcelNumber: cardPosting.parcelNumber ?? 1,
        parcels: cardPosting.parcels ?? 1,
        amount: isCancellation ? -Math.abs(cardPosting.amount) : cardPosting.amount,
        totalAmount: isCancellation ? -Math.abs(cardPosting.totalAmount ?? cardPosting.amount) : cardPosting.totalAmount ?? cardPosting.amount,
        others: cardPosting.others,
        note: cardPosting.note,
        people: cardPosting.people,
        categoryId: cardPosting.categoryId,
        peopleList: this.peopleList,
        categoriesList: this.categoriesList,
        cardsList: this.cardsList,
        expensesList: [],
        editing: false,
        adding: true,
        deleting: false,
        cloning: true,
        fixed: cardPosting.fixed,
        relatedId: undefined,
        dueDate: cardPosting.dueDate,
        isPaid: cardPosting.isPaid,
        provisioned: cardPosting.provisioned ?? false,
        expenseId: cardPosting.expenseId,
        generateParcels: false,
        repeatParcels: false,
        repeatToNextMonths: false,
        monthsToRepeat: 12,
        invoiceClosing,
        allowClosedInvoiceOperation: false,
      },
    });

    dialogRef.afterClosed().subscribe((result: CardsPostings | undefined) => {
      if (!result) return;

      this.loadingMessage = 'Salvando lançamento...';
      this.savingCardPosting = true;

      result.id = undefined;
      result.position = undefined;
      result.relatedId = undefined;
      result.editing = false;
      result.adding = true;
      result.deleting = false;
      result.cloning = false;
      result.repeatToNextMonths = false;

      const payload = prepareApiDates(result, ['date', 'dueDate']);
      this.cardPostingsService.create(payload).subscribe({
        next: (createdPosting) => {
          this.categoriesList = result.categoriesList;
          this.peopleList = result.peopleList;

          this.onCardPostingCreated(createdPosting);
        },
        error: () => this.savingCardPosting = false,
      });
    });
  }

  editOrDelete(cardPosting: CardsPostings, event: any) {
    if (event != null && event.target.textContent === 'more_vert') {
      return;
    }
    if (this.checkCard && event != null) {
      this.toggleCardPostingCheck(cardPosting);

      return;
    }

    if (this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(cardPosting.cardId, cardPosting.reference).pipe(finalize(() => this.validatingInvoiceClosing = false)).subscribe({
      next: closing => this.openEdit(cardPosting, closing)
    });
  }

  private openEdit(cardPosting: CardsPostings, sourceInvoiceClosing: CardsInvoiceClosing): void {
    this.editing = true;

    const dialogRef = this.dialog.open(this.cardPostingsDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.modernLayout ? 'modern-entry-dialog-panel' : undefined,
      data: {
        id: cardPosting.id,
        cardId: cardPosting.cardId,
        physicalCardId: cardPosting.physicalCardId,
        date: cardPosting.date,
        reference: cardPosting.reference,
        position: cardPosting.position,
        description: cardPosting.description,
        peopleId: cardPosting.peopleId,
        parcelNumber: cardPosting.parcelNumber ? cardPosting.parcelNumber : 1,
        parcels: cardPosting.parcels ? cardPosting.parcels : 1,
        amount: cardPosting.amount,
        totalAmount: cardPosting.totalAmount
          ? cardPosting.totalAmount
          : cardPosting.amount,
        others: cardPosting.others,
        note: cardPosting.note,
        people: cardPosting.people,
        categoryId: cardPosting.categoryId,
        peopleList: this.peopleList,
        categoriesList: this.categoriesList,
        cardsList: this.cardsList,
        expensesList: [],
        editing: this.editing,
        deleting: false,
        fixed: cardPosting.fixed,
        relatedId: cardPosting.relatedId,
        dueDate: cardPosting.dueDate,
        isPaid: cardPosting.isPaid,
        provisioned: cardPosting.provisioned ?? false,
        expenseId: cardPosting.expenseId,
        sourceInvoiceClosing,
        invoiceClosing: sourceInvoiceClosing,
        allowClosedInvoiceOperation: false,
      },
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {

        if (result.deleting) {
          this.cardPostingsService.delete(result).subscribe({
            next: () => {
              this.afterDelete(result, true);
            },
          });
        } else {
          this.loadingMessage = 'Salvando lançamento...';
      this.savingCardPosting = true;

          const payload = prepareApiDates(result, ['date', 'dueDate']);
          this.cardPostingsService.update(payload).subscribe({
            next: () => {
              this.categoriesList = result.categoriesList;
              this.peopleList = result.peopleList;

              this.reloadCardPostings();
            },
            error: () => this.savingCardPosting = false,
          });
        }
      }
    });
  }

  afterDelete(result: CardsPostings, restoreNotification = false) {
    if (result.id != null) {
      this.checkedCardPostingIds.delete(result.id);
    }

    this.cardpostings = this.cardpostings.filter((t) => t.id! != result.id!);

    this.setDataByFilters();

    this.getTotalAmount();

    this.getCardsPostingsPeople();
    this.getExpensesByCategories();

    if (restoreNotification) {
      this.deletedCardPosting = { ...result };
    }

    this.cd.detectChanges();
    this.reloadCardPostings();
  }

  reloadNotifications(): void {
    this.notificationReloadRequest++;
  }

  delete(cardPosting: CardsPostings) {
    if (this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(cardPosting.cardId, cardPosting.reference).pipe(
      finalize(() => this.validatingInvoiceClosing = false)
    ).subscribe({ next: closing => this.confirmDelete(cardPosting, closing.isClosed) });
  }

  private confirmDelete(cardPosting: CardsPostings, isClosed: boolean): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '400px',
      panelClass: this.modernLayout ? 'modern-confirm-dialog-panel' : undefined,
      data: <ConfirmDialogData>{
        title: 'Excluir Compra',
        message: `Confirma a EXCLUSÃO da compra "${cardPosting.description}"?`,
        confirmText: 'Sim',
        cancelText: 'Cancelar',
        requireAuthorization: isClosed,
        authorizationText: 'Permitir exclusão em fatura fechada',
      },
    });

    dialogRef.afterClosed().subscribe((confirmed) => {
      if (confirmed) {
        const allowClosedInvoiceOperation = isClosed && confirmed === true;
        this.cardPostingsService.delete(cardPosting, allowClosedInvoiceOperation).subscribe({
          next: () => {
            this.messenger.message(
              'Lançamento de cartão removido com sucesso.'
            );

            this.afterDelete(cardPosting, true);
          },
          error: () => {
            this.messenger.message('Erro ao remover lançamento de cartão.');
          },
        });
      }
    });
  }

  cardSummaryPanelClosed() {
    localStorage.setItem('cardSummaryPanelExpanded', 'false');
  }

  cardSummaryPanelOpened() {
    localStorage.setItem('cardSummaryPanelExpanded', 'true');
  }

  cardPostingsPanelClosed() {
    localStorage.setItem('cardPostingsPanelExpanded', 'false');
  }

  cardPostingsPanelOpened() {
    localStorage.setItem('cardPostingsPanelExpanded', 'true');
  }

  peoplePanelClosed() {
    localStorage.setItem('peoplePanelExpanded', 'false');
  }

  peoplePanelOpened() {
    localStorage.setItem('peoplePanelExpanded', 'true');
  }

  categoryPanelClosed() {
    localStorage.setItem('categoryPanelExpanded', 'false');
  }

  categoryPanelOpened() {
    localStorage.setItem('categoryPanelExpanded', 'true');
  }

  receive(cardspostingsdto: CardsPostingsDTO) {
    const dialogRef = this.dialog.open(this.cardReceiptsDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.modernLayout ? 'modern-entry-dialog-panel' : undefined,
      data: {
        reference: this.reference,
        cardId: this.cardId,
        peopleId: cardspostingsdto.peopleId,
        amount:
          cardspostingsdto.remaining == cardspostingsdto.toReceive
            ? cardspostingsdto.toReceive
            : null,
        change: null,
        toReceive: cardspostingsdto.toReceive,
        received: cardspostingsdto.received,
        remaining: cardspostingsdto.remaining,
        accountsList: this.accountsList,
      },
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.hideProgress = false;

        const payload = prepareApiDates(result, ['date']);
        this.cardReceiptsService.create(payload).subscribe({
          next: () => {
            cardspostingsdto.received =
              result.received + result.amount - result.change;
            cardspostingsdto.remaining =
              cardspostingsdto.toReceive - cardspostingsdto.received;

            this.getTotalPeople();

            localStorage.setItem('accountIdCardReceipts', result.accountId);

            this.hideProgress = true;
          },
          error: () => (this.hideProgress = true),
        });
      }
    });
  }

  // Validação exclusiva do drag-and-drop manual: com filtros que ocultem
  // registros, o frontend não conhece a posição relativa dos itens ocultos,
  // então a reordenação manual continua bloqueada.
  validateDragAndDropConditions(): boolean {
    if (!this.cardId || this.cardId <= 0) {
      this.messenger.errorHandler(
        'A reordenação manual não está disponível na visão de todos os cartões.'
      );

      return false;
    }

    if (this.hideFuturePurchases) {
      this.messenger.errorHandler('Reordenação não é possível com filtro de compras futuras ativo.');
      return false;
    }

    if (this.justMyShopping) {
      this.messenger.errorHandler('Reordenação não é possível com o filtro "Apenas minhas compras" ativo.');
      return false;
    }

    if (this.justOthersShopping) {
      this.messenger.errorHandler('Reordenação não é possível com o filtro "Apenas compras de terceiros" ativo.');
      return false;
    }

    if (this.justLastParcel) {
      this.messenger.errorHandler('Reordenação não é possível com o filtro "Apenas última parcela" ativo.');
      return false;
    }

    if (this.justFirstParcel || this.justOthersParcels || this.justSingleParcel) {
      this.messenger.errorHandler('Reordenação não é possível com filtros de parcelas ativos.');
      return false;
    }

    if (this.dataSource.filter) {
      this.messenger.errorHandler('Reordenação não é possível com o filtro textual ativo.');
      return false;
    }

    return true;
  }

  drop(event: CdkDragDrop<any[]>) {
    if (!this.validateDragAndDropConditions()) return;

    const previousIndex = this.cardpostings.findIndex(
      (row) => row === event.item.data
    );

    moveItemInArray(this.cardpostings, previousIndex, event.currentIndex);

    this.cardpostings = this.cardpostings.slice();

    let length = this.cardpostings.length;

    this.cardpostings.forEach((cardposting, index) => {
      cardposting.position = length - (index + 1);
    });

    this.dataSource = new MatTableDataSource(this.cardpostings);

    this.cardPostingsService.updatePositions(this.cardpostings).subscribe();
  }

  // Ordenação por data: delega ao backend, que conhece todos os registros do
  // cartão/referência (inclusive os ocultos por filtros no frontend). Depois
  // de concluído, recarrega os lançamentos e reaplica os filtros existentes.
  sort(): void {
    if (!this.cardId || this.cardId <= 0 || !this.reference) return;

    this.hideProgress = false;

    this.cardPostingsService.reorderByDate(this.cardId, this.reference).subscribe({
      next: () => {
        this.reloadCardPostings();
      },
      error: () => (this.hideProgress = true),
    });
  }

  get isC6CardSelected(): boolean {
    const selectedCard = this.cardsList?.find(card => card.id === this.cardId);
    if (!selectedCard) return false;

    const statementProvider = selectedCard.statementProvider?.trim().toLocaleUpperCase();
    if (statementProvider) return statementProvider === 'C6';

    // Cartões cadastrados antes do campo "Emissor da fatura" podem não ter
    // metadado. Preserve o acesso para o cartão C6 legado pelo nome exato.
    return selectedCard.name?.trim().toLocaleUpperCase() === 'C6';
  }

  openStatementReconciliation(): void {
    if (!this.isC6CardSelected) {
      this.messenger.errorHandler('A conferência de faturas está disponível apenas para cartões C6.');
      return;
    }

    if (!this.cardId || this.cardId <= 0 || !this.reference) {
      this.messenger.errorHandler('Selecione um cartão e uma fatura para iniciar a conferência.');
      return;
    }

    const isMobile = window.innerWidth <= 600;
    const mobileViewportHeight = `${Math.round(window.visualViewport?.height ?? window.innerHeight)}px`;
    this.dialog.open(CardStatementReconciliationComponent, {
      width: isMobile ? '100vw' : '920px',
      maxWidth: isMobile ? '100vw' : '96vw',
      height: isMobile ? mobileViewportHeight : '92vh',
      maxHeight: isMobile ? mobileViewportHeight : '92vh',
      panelClass: 'card-statement-reconciliation-panel',
      disableClose: true,
      data: {
        cardId: this.cardId,
        reference: this.reference,
        postings: [...(this.cardpostings ?? [])],
        cardsList: this.cardsList ?? [],
        categoriesList: this.categoriesList ?? [],
        peopleList: this.peopleList ?? [],
        modernLayout: this.modernLayout,
        onUpdated: () => this.reloadCardPostings(),
      },
    });
  }

  openFilter() {
    this.filterOpend = !this.filterOpend;

    this.cd.detectChanges();

    if (this.filterOpend) {
      this.filterInput.nativeElement.focus();
    }
  }

  applyFilter(event: Event): void {
    const filterValue = (event.target as HTMLInputElement).value;

    this.dataSource.filter = filterValue.trim().toLowerCase();

    this.getTotalAmount();
  }

  dueToday(posting: CardsPostings): boolean {
    if (!posting.dueDate) return false;

    const today = new Date();
    const due = new Date(posting.dueDate);

    posting.duetoday = due.toDateString() === today.toDateString();

    return posting.duetoday;
  }

  overDue(posting: CardsPostings): boolean {
    if (!posting.dueDate) return false;

    const today = new Date();
    const due = new Date(posting.dueDate);

    posting.overdue =
      due < today && due.toDateString() !== today.toDateString();

    return posting.overdue;
  }

  checkDueAlerts(): void {
    let overdue = false;
    let dueToday = false;

    this.cardpostings.forEach((posting) => {
      if (!posting.isPaid) {
        if (this.dueToday(posting)) {
          dueToday = true;
        } else if (this.overDue(posting)) {
          overdue = true;
        }
      }
    });

    if (dueToday && overdue) {
      this.messenger.message('Há lançamentos vencidos e vencendo hoje!');
    } else if (dueToday) {
      this.messenger.message('Há lançamentos vencendo hoje!');
    } else if (overdue) {
      this.messenger.message('Há lançamentos vencidos!');
    }
  }

  convertToExpense(posting: CardsPostings): void {
    if (this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(posting.cardId, posting.reference).pipe(
      finalize(() => this.validatingInvoiceClosing = false)
    ).subscribe({ next: closing => this.confirmConvertToExpense(posting, closing.isClosed) });
  }

  private confirmConvertToExpense(posting: CardsPostings, isClosed: boolean): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '400px',
      panelClass: this.modernLayout ? 'modern-confirm-dialog-panel' : undefined,
      data: <ConfirmDialogData>{
        title: 'Transformar em Despesa',
        message: 'Confirma a Transformação em Despesa?',
        confirmText: 'Sim',
        cancelText: 'Cancelar',
        requireAuthorization: isClosed,
        authorizationText: 'Permitir transformação em despesa de fatura fechada',
      },
    });

    dialogRef.afterClosed().subscribe((confirmed) => {
      if (!confirmed) return;

      const allowClosedInvoiceOperation = isClosed && confirmed === true;
      this.cardPostingsService.convertToExpense(
        posting,
        allowClosedInvoiceOperation
      ).subscribe({
        next: () => {
          this.messenger.message('Despesa criada e lançamento de cartão removido.');
          this.afterDelete(posting);
        }
      });
    });
  }

  // Chamado após qualquer inclusão normal (simples, parcelada, repetida ou
  // clonada). O backend pode ter recalculado a posição de vários registros
  // além do que foi criado, então recarregamos os lançamentos ao invés de
  // apenas acrescentar o objeto retornado ao array local.
  onCardPostingCreated(posting: CardsPostings): void {
    if (!posting?.id || posting.cardId == null || !posting.reference) {
      // Mesmo sem metadados suficientes para localizar a linha, abra os
      // lançamentos e atualize a lista após a criação.
      this.cardPostingsPanelExpanded = true;
      localStorage.setItem('cardPostingsPanelExpanded', 'true');
      this.reloadCardPostings(true, false);
      return;
    }

    this.pendingCardPostingFocus = {
      id: posting.id,
      cardId: posting.cardId,
      reference: posting.reference,
    };
    this.focusedCardPostingId = posting.id;
    this.cardPostingsPanelExpanded = true;
    localStorage.setItem('cardPostingsPanelExpanded', 'true');

    const targetCard = this.cardsList?.find(card => card.id === posting.cardId) ??
      posting.card ??
      (this.cardId === posting.cardId
        ? this.cardsList?.find(card => card.id === this.cardId)
        : undefined);
    const contextChanged =
      this.cardId !== posting.cardId ||
      this.reference !== posting.reference;

    if (contextChanged) {
      // O contexto do cartão já foi definido ao abrir a compra detectada.
      // Se ele mudou nesse meio tempo, use o cartão do próprio lançamento sem
      // disparar uma nova consulta de cartões.
      const card = targetCard ?? posting.card ?? {
        id: posting.cardId,
        name: this.cardsList?.find(item => item.id === this.cardId)?.name ?? 'Cartão',
      };
      this.notificationContextChange.emit({ card, reference: posting.reference });
      return;
    }

    // Após salvar, somente os lançamentos precisam ser atualizados.
    this.reloadCardPostings(true, false);
  }

  private focusPendingCardPosting(cardId: number, reference: string): void {
    const pendingFocus = this.pendingCardPostingFocus;

    if (
      !pendingFocus ||
      pendingFocus.cardId !== cardId ||
      pendingFocus.reference !== reference
    ) {
      return;
    }

    this.focusedCardPostingId = pendingFocus.id;
    let attempts = 0;

    const focusRow = (): void => {
      if (!this.pendingCardPostingFocus || attempts >= 12) {
        this.pendingCardPostingFocus = undefined;
        return;
      }

      attempts++;

      const rows = Array.from(
        this.elementRef.nativeElement.querySelectorAll(
          `[data-card-posting-id="${pendingFocus.id}"]`
        )
      ) as HTMLElement[];
      const row = rows.find(element => element.getClientRects().length > 0) ?? null;

      if (!row) {
        window.requestAnimationFrame(focusRow);
        return;
      }

      row.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      row.focus();
      this.pendingCardPostingFocus = undefined;

      window.setTimeout(() => {
        if (this.focusedCardPostingId !== pendingFocus.id) return;

        this.focusedCardPostingId = undefined;
        this.cd.detectChanges();
      }, 2500);
    };

    window.requestAnimationFrame(() => window.requestAnimationFrame(focusRow));
  }

  private toggleCardPostingCheck(cardPosting: CardsPostings): void {
    cardPosting.isSelected = !cardPosting.isSelected;

    if (cardPosting.id == null) return;

    if (cardPosting.isSelected) {
      this.checkedCardPostingIds.add(cardPosting.id);
    } else {
      this.checkedCardPostingIds.delete(cardPosting.id);
    }
  }

  private restoreCardPostingChecks(): void {
    const currentIds = new Set(
      this.cardpostings
        .filter(posting => posting.id != null)
        .map(posting => posting.id!)
    );

    this.checkedCardPostingIds.forEach(id => {
      if (!currentIds.has(id)) {
        this.checkedCardPostingIds.delete(id);
      }
    });

    this.cardpostings.forEach(posting => {
      posting.isSelected = posting.id != null &&
        this.checkedCardPostingIds.has(posting.id);
    });
  }

  private clearCardPostingChecks(): void {
    this.checkedCardPostingIds.clear();

    this.cardpostings?.forEach(posting => posting.isSelected = false);
  }

  toggleCardPostingIgnored(cardPosting: CardsPostings): void {
    if (!this.checkCard || cardPosting.id == null) return;

    if (this.ignoredCardPostingIds.has(cardPosting.id)) {
      this.ignoredCardPostingIds.delete(cardPosting.id);
    } else {
      this.ignoredCardPostingIds.add(cardPosting.id);
    }

    this.getTotalAmount();
  }

  isCardPostingIgnored(cardPosting: CardsPostings): boolean {
    return cardPosting.id != null && this.ignoredCardPostingIds.has(cardPosting.id);
  }

  private restoreIgnoredCardPostings(): void {
    const currentIds = new Set(
      this.cardpostings
        .filter(posting => posting.id != null)
        .map(posting => posting.id!)
    );

    this.ignoredCardPostingIds.forEach(id => {
      if (!currentIds.has(id)) {
        this.ignoredCardPostingIds.delete(id);
      }
    });
  }

  private clearIgnoredCardPostings(): void {
    this.ignoredCardPostingIds.clear();
    this.getTotalAmount();
  }

  handleClickCardPosting(row: CardsPostings, event: MouseEvent): void {
    this.editOrDelete(row, event);
  }

  handleDoubleClickCardPosting(row: CardsPostings, event: MouseEvent): void {
    console.log('Double click detected on card posting:', row);
    this.update(row);
  }

  update(cardposting: CardsPostings): void {
    this.cardPostingsService.readById(cardposting.id).subscribe({
      next: (res: CardsPostings) => {
        Object.assign(cardposting, res);
        cardposting.isSelected = cardposting.id != null &&
          this.checkedCardPostingIds.has(cardposting.id);
      },
      error: (err) => {
        this.messenger.errorHandler(err);
      }
    });
  }
}
