import { ChangeDetectorRef, Component, OnInit, AfterViewInit } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { Cards } from 'src/app/models/cards.model';
import { CardService } from 'src/app/services/card/card.service';
import { CardDialog } from './card-dialog';
import { CardModernDialog } from './card-modern-dialog';
import { NotificationReader } from 'capacitor-notification-reader/src';
import { Messenger } from 'src/app/common/messenger';
import { delay, retryWhen, takeWhile, tap } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { CardsInvoiceClosingService } from 'src/app/services/cardsinvoiceclosing/cardsinvoiceclosing.service';
import { CardsInvoiceClosingDialog } from './cards-invoice-closing-dialog/cards-invoice-closing-dialog';
import { CardsInvoiceClosingModernDialog } from './cards-invoice-closing-dialog/cards-invoice-closing-modern-dialog';
import type { CardNotificationContext } from '../cardsnotifications/cardsnotifications.component';

@Component({
  selector: 'app-card',
  templateUrl: './card.component.html',
  styleUrls: ['./card.component.scss']
})
export class CardComponent implements OnInit, AfterViewInit {

  get useModernLayout(): boolean {
    return localStorage.getItem('budgetLayout') === 'modern';
  }

  get modernLayoutContext(): CardComponent {
    return this;
  }


  private get cardDialogComponent(): any {
    return this.useModernLayout ? CardModernDialog : CardDialog;
  }

  private get invoiceClosingDialogComponent(): any {
    return this.useModernLayout ? CardsInvoiceClosingModernDialog : CardsInvoiceClosingDialog;
  }

  cards?: Cards[];
  cardsVisible?: Cards[];
  totalBalance?: number;
  previousBalance?: number;
  totalYields?: number;
  cardId?: number;
  reference?: string;
  referenceHead?: string;
  card!: Cards;
  hideProgress: boolean = false;
  loadingMessage: string = 'Carregando cartões...';
  buttonName: string = "";
  validatingInvoiceClosing = false;
  currentInvoiceReference?: string;
  private cardRefreshRequestId = 0;
  private currentInvoiceReferenceRequestId = 0;

  constructor(private cardService: CardService,
    private cd: ChangeDetectorRef,
    public dialog: MatDialog,
    private messenger: Messenger,
    private invoiceClosingService: CardsInvoiceClosingService
  ) {

    this.cardId = Number(localStorage.getItem("cardId"));
  }

  ngAfterViewInit(): void {

    this.cd.detectChanges();
  }

  ngOnInit(): void {
    this.refresh();
  }

  refreshRequest = 0;
  silentRefreshRequest = 0;
  isSilentRefreshing = false;
  private silentCardListLoaded = false;
  private silentPostingsLoaded = false;

  private finishSilentRefreshPart(part: 'cardList' | 'postings'): void {
    if (part === 'cardList') this.silentCardListLoaded = true;
    if (part === 'postings') this.silentPostingsLoaded = true;

    if (this.silentCardListLoaded && this.silentPostingsLoaded) {
      this.isSilentRefreshing = false;
    }
  }

  onSilentPostingsRefreshCompleted(): void {
    this.finishSilentRefreshPart('postings');
  }

  refresh(showLoading: boolean = true, notifyPostings = true) {
    if (!this.reference) {
      return;
    }

    if (showLoading) {
      this.refreshRequest++;
      this.hideProgress = false;
    } else if (notifyPostings) {
      this.isSilentRefreshing = true;
      this.silentCardListLoaded = false;
      this.silentPostingsLoaded = false;
      this.silentRefreshRequest++;
    } else {
      this.isSilentRefreshing = true;
      this.silentCardListLoaded = false;
      this.silentPostingsLoaded = false;
    }

    const requestId = ++this.cardRefreshRequestId;
    const reference = this.reference;

    // Lista completa continua sendo usada no dialog de manutenção
    this.cardService.read().subscribe({
      next: (cards) => {
        this.cards = cards ?? [];
      },
      error: () => {
        this.cards = [];
      },
    });

    // Lista visível no topo: ativos + desativados com movimento na referência
    this.cardService.readAvailable(reference, this.getCurrentLocalDate()).pipe(
      retryWhen(errors =>
        errors.pipe(
          tap((err) => console.warn('🔁 Erro ao carregar cartões disponíveis. Tentando novamente em 10 segundos...', err)),
          delay(10000),
          takeWhile(() =>
            requestId === this.cardRefreshRequestId &&
            this.reference === reference
          )
        )
      )
    ).subscribe({
      next: (cards) => {
        if (
          requestId !== this.cardRefreshRequestId ||
          this.reference !== reference
        ) {
          return;
        }

        const allCard: Cards = {
          id: 0,
          name: 'Todos',
          color: '#000000',
          background: '#FFFFFF',
          disabled: false,
        };

        this.cardsVisible = [allCard, ...(cards ?? [])];

        const selectedCard =
          this.cardsVisible.find((card) => card.id === this.cardId) ??
          this.cardsVisible[0];

        if (selectedCard) {
          this.setCard(selectedCard);
        }

        if (showLoading) this.hideProgress = true;
        else this.finishSilentRefreshPart('cardList');
      },
      error: (err) => {
        if (
          requestId !== this.cardRefreshRequestId ||
          this.reference !== reference
        ) {
          return;
        }

        console.error('Erro irrecuperável ao carregar cartões:', err);
        this.cardsVisible = [];
        if (showLoading) this.hideProgress = true;
        else this.finishSilentRefreshPart('cardList');
      },
    });
  }

  private getCurrentLocalDate(): string {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  setReference(reference: string) {
    const changed = this.reference !== reference;

    this.reference = reference;

    this.referenceHead =
      this.reference.substr(4, 2) + '/' + this.reference.substr(0, 4);

    if (changed) {
      this.refresh();
    }
  }

  setCard(card: Cards) {

    if (card) {

      this.buttonName = card.name;
      this.hideProgress = false;

      this.cardId = card.id;
      this.card = card;

      localStorage.setItem("cardId", card.id!.toString());
      this.loadCurrentInvoiceReference();
    }

    this.hideProgress = true;
  }

  setNotificationContext(context: CardNotificationContext): void {
    if (!context.card?.id || context.card.id <= 0 || !/^\d{6}$/.test(context.reference)) {
      this.messenger.errorHandler('Não foi possível identificar o cartão e a referência do lançamento.');
      return;
    }

    // Atualize cartão e referência juntos para evitar que setCard carregue a
    // referência antiga antes de aplicarmos a referência da compra detectada.
    this.cardId = context.card.id;
    this.card = context.card;
    this.buttonName = context.card.name;
    this.reference = context.reference;
    this.referenceHead =
      context.reference.substr(4, 2) + '/' + context.reference.substr(0, 4);
    localStorage.setItem('cardId', context.card.id!.toString());

    // A compra já foi salva; atualize os dados em segundo plano sem exibir
    // loading e deixe o painel de lançamentos manter o foco pendente.
    this.refresh(false);
  }

  getCardsNotDisabled(cards: Cards[]) {

    return cards?.filter(card => card.disabled == null || card.disabled == false);
  }

  cardDialog() {
    const dialogRef = this.dialog.open(this.cardDialogComponent, {
      width: '100%',
      maxWidth: '100%',
      panelClass: this.useModernLayout ? 'modern-entry-dialog-panel' : undefined,
      data: this.cards
    });

    dialogRef.afterClosed().subscribe(result => {

      if (result) {

        this.hideProgress = false;

        if (result.deleting) {

          this.cardService.delete(result.id).subscribe(
            {
              next: () => {

                this.cards = this.cards!.filter(t => t.id! != result.id!);

                if (this.cards.length > 0) {

                  this.setCard(this.cards[0]);
                }
              },
              error: () => this.hideProgress = true
            }
          );
        }
        else if (result.editing) {

          this.cardService.update(result).subscribe(
            {
              next: () => {

                this.cards!.filter(t => t.id! === result.id!).map(t => {
                  t.id = result.id;
                  t.userId = result.userId;
                  t.name = result.name;
                  t.color = result.color;
                  t.background = result.background;
                  t.disabled = result.disabled;
                  t.closingDay = result.closingDay;
                  t.dueDay = result.dueDay;
                  t.appPackageName = result.appPackageName;
                  t.statementProvider = result.statementProvider;
                  t.hasStatementPassword = result.statementPassword
                    ? true
                    : result.clearStatementPassword
                      ? false
                      : Boolean(t.hasStatementPassword);
                });

                if (result.disabled && this.cards!.length > 0) {

                  this.setCard(this.cards![0]);
                }
                else {

                  this.setCard(result);
                }
              },
              error: () => this.hideProgress = true
            }
          );
        }
        else {

          this.cardService.create(result).subscribe(
            {
              next: card => {

                card.hasStatementPassword = Boolean(result.statementPassword);

                this.cards!.push(card);

                this.setCard(card);
              },
              error: () => this.hideProgress = true
            }
          );
        }
      }
    });
  }

  async openBankApp(): Promise<void> {
    if (!this.card?.appPackageName) {
      console.warn('Nenhum app de banco definido para este cartão.');
      return;
    }

    try {
      await NotificationReader.openApp({
        package: this.card.appPackageName,
      });
    } catch (err) {
      this.messenger.errorHandler(err);
      console.error('Erro ao abrir o app do cartão:', err);
    }
  }

  get isCurrentInvoiceReference(): boolean {
    return !!this.reference && this.reference === this.currentInvoiceReference;
  }

  setCurrentInvoiceReference(): void {
    if (!this.cardId || this.cardId <= 0 || this.validatingInvoiceClosing) return;

    const currentReference = this.getCurrentReference();
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(this.cardId, currentReference).pipe(
      finalize(() => this.validatingInvoiceClosing = false)
    ).subscribe({
      next: closing => {
        const reference = closing.isClosed
          ? this.addMonthsToReference(currentReference, 1)
          : currentReference;

        this.currentInvoiceReference = reference;

        const year = Number(reference.substring(0, 4));
        const month = Number(reference.substring(4, 6));
        localStorage.setItem('cardDate', new Date(year, month - 1, 1).toISOString());
        this.setReference(reference);
      }
    });
  }

  private loadCurrentInvoiceReference(): void {
    const cardId = this.cardId;
    const requestId = ++this.currentInvoiceReferenceRequestId;

    if (!cardId || cardId <= 0) {
      this.currentInvoiceReference = undefined;
      return;
    }

    const currentReference = this.getCurrentReference();
    this.invoiceClosingService.ensure(cardId, currentReference).subscribe({
      next: closing => {
        if (requestId !== this.currentInvoiceReferenceRequestId || cardId !== this.cardId) return;

        this.currentInvoiceReference = closing.isClosed
          ? this.addMonthsToReference(currentReference, 1)
          : currentReference;
      },
      error: () => {
        if (requestId === this.currentInvoiceReferenceRequestId && cardId === this.cardId) {
          this.currentInvoiceReference = undefined;
        }
      }
    });
  }

  private getCurrentReference(): string {
    const today = new Date();
    return `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}`;
  }

  private addMonthsToReference(reference: string, months: number): string {
    const year = Number(reference.substring(0, 4));
    const month = Number(reference.substring(4, 6));
    const date = new Date(year, month - 1 + months, 1);

    return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  openInvoiceClosing(): void {
    if (!this.cardId || this.cardId <= 0 || !this.reference || !/^\d{6}$/.test(this.reference) || this.validatingInvoiceClosing) return;
    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(this.cardId, this.reference).pipe(finalize(() => this.validatingInvoiceClosing = false)).subscribe({
      next: closing => this.dialog.open(this.invoiceClosingDialogComponent, {
        width: '100%',
        maxWidth: '100%',
        maxHeight: '95vh',
        autoFocus: false,
        panelClass: this.useModernLayout ? 'modern-entry-dialog-panel' : undefined,
        data: closing
      })
    });
  }
}
