import { Component, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Optional, Output, SimpleChanges } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { CardPostingsDialog } from '../cardpostings/cardpostings-dialog/cardpostings-dialog';
import { CardPostingsModernDialog } from '../cardpostings/cardpostings-dialog/cardpostings-modern-dialog';
import { CardPostingsService } from 'src/app/services/cardpostings/cardpostings.service';
import { People } from 'src/app/models/people.model';
import { Categories } from 'src/app/models/categories.model';
import { Cards } from 'src/app/models/cards.model';
import { CardsPostings } from 'src/app/models/cardspostings.model';
import { CardsPhysicalCard } from 'src/app/models/cardsphysicalcard.model';
import { CardStatementsService } from 'src/app/services/cardstatements/cardstatements.service';
import {
  NotificationPayload,
  NotificationReader,
  PluginListenerHandle,
} from 'capacitor-notification-reader/src';
import { Preferences } from '@capacitor/preferences';
import { Messenger } from 'src/app/common/messenger';
import { CardsInvoiceClosingService } from 'src/app/services/cardsinvoiceclosing/cardsinvoiceclosing.service';
import { finalize, map, switchMap, timeout } from 'rxjs/operators';
import { prepareApiDates } from 'src/app/utils/api-date.util';
import { forkJoin } from 'rxjs';
import { couldBelongToCard, hasPossibleNotificationPosting, reconcileNotificationPostings, resolveNotificationCard } from './notification-reconciliation';
import { getC6NotePurchaseDate, normalizeC6Merchant, parseC6Purchase, parseC6PurchaseDate } from './c6-purchase';
import { AssistantCardBridge, BudgetAssistantService } from 'src/app/assistant/purchase-review';
import { AssistantContext } from 'src/app/assistant/assistant-context';
import { NotificationReloadError, notificationReloadErrorMessage, notificationReloadStep } from './notification-reload-diagnostics';

interface CardNotification extends CardsPostings {
  sourceAppPackageName?: string;
  notificationReceivedAt?: string;
}

export interface CardNotificationContext {
  card: Cards;
  reference: string;
}

@Component({
  selector: 'app-cards-notifications',
  templateUrl: './cardsnotifications.component.html',
  styleUrls: ['./cardsnotifications.component.scss'],
})
export class CardsNotificationsComponent implements OnInit, OnChanges, OnDestroy {
  @Input() modernLayout: boolean = false;

  @Input() cardId?: number;
  @Input() reference?: string;
  @Input() peopleList?: People[];
  @Input() categoriesList?: Categories[];
  @Input() cardsList?: Cards[];
  @Input() cardsPostings?: CardsPostings[];
  @Input() notificationReloadRequest = 0;
  @Input() deletedCardPosting?: CardsPostings;

  @Output() peopleListChange = new EventEmitter<People[]>();
  @Output() categoriesListChange = new EventEmitter<Categories[]>();
  @Output() cardPostingCreated = new EventEmitter<CardsPostings>();
  @Output() cardPostingSavingChange = new EventEmitter<boolean>();
  @Output() notificationContextChange = new EventEmitter<CardNotificationContext>();
  @Output() notificationsCountChange = new EventEmitter<number>();

  private readonly STORAGE_KEY = 'persisted_notifications';
  private readonly PROCESSED_STORAGE_KEY = 'processed_notifications';
  private readonly DISMISSED_STORAGE_KEY = 'dismissed_notifications';
  private readonly RECONCILED_STORAGE_KEY = 'reconciled_notification_postings';
  private readonly reconciledPostings = new Map<number, CardNotification>();
  private reconcilingNotifications = false;
  private reconcileAgain = false;
  private readonly physicalCardsByCard = new Map<number, CardsPhysicalCard[]>();
  private physicalCardsRequest?: Promise<void>;

  notifications = [] as CardNotification[];

  private readonly processedNotificationKeys = new Set<string>();
  private readonly dismissedNotificationKeys = new Set<string>();
  private readonly pendingNotificationKeys = new Set<string>();
  private readonly knownCardPostings: CardsPostings[] = [];
  private readonly loadingCardPostingRanges = new Map<string, Promise<boolean>>();
  private readonly loadedCardPostingRanges = new Set<string>();
  private intervalId?: ReturnType<typeof setInterval>;
  private notificationListener?: PluginListenerHandle;
  private pendingNotificationHandled = false;
  private pendingNotificationPayload?: NotificationPayload;
  private pendingNotificationRequested = false;
  private readonly handlePendingNotificationRouteReady = (event: Event): void => {
    const payload = (event as CustomEvent<NotificationPayload>).detail;

    if (payload) {
      this.pendingNotificationPayload = payload;
    }

    this.pendingNotificationHandled = false;
    this.pendingNotificationRequested = true;
    void this.tryOpenPendingNotification();
  };

  private loadingNotifications = false;
  private reloadingNotifications = false;
  private readonly notificationReader = NotificationReader;
  private initialized = false;
  private assistantBridge?: AssistantCardBridge;
  private removeContext?: () => void;
  private assistantEligibleKeys = new Set<string>();
  validatingInvoiceClosing = false;

  constructor(
    private dialog: MatDialog,
    private cardPostingsService: CardPostingsService,
    private messenger: Messenger,
    private invoiceClosingService: CardsInvoiceClosingService,
    @Optional() private cardStatementsService?: CardStatementsService,
    @Optional() private assistant?: BudgetAssistantService,
    @Optional() private assistantContext?: AssistantContext
  ) { }

  async ngOnInit(): Promise<void> {
    this.removeContext = this.assistantContext?.register('card-notifications', () => ({
      component: 'CardsNotifications', selection: { cardId: this.cardId, reference: this.reference }
    }));
    this.pendingNotificationRequested = !!localStorage.getItem('pendingCardNotificationOpen');
    window.addEventListener('card-notification-route-ready', this.handlePendingNotificationRouteReady);

    await this.loadProcessedNotifications();
    await this.loadDismissedNotifications();
    await this.loadReconciledPostings();
    await this.restoreNotificationsFromStorage();
    await this.loadNotificationPhysicalCards(this.notifications).catch(() => {});
    await this.loadExistingCardPostings(this.notifications);
    await this.reconcileNotificationsWithCardPostings();

    this.notificationListener = await NotificationReader.addListener(
      'notificationReceived',
      (payload) => {
        void this.addNotificationFromPayload(payload);
      }
    );

    await this.loadNotifications();

    this.intervalId = setInterval(() => {
      void this.loadNotifications();
    }, 30000);

    this.initialized = true;
    await this.reconcileNotificationsWithCardPostings();
    if (this.assistant) {
      this.assistantBridge = {
        refresh: async () => {
          await this.loadNotificationPhysicalCards(this.notifications);
          const postings = await this.readReconciliationPostings(this.notifications);
          this.assistantEligibleKeys = new Set(this.notifications.filter(n =>
            !!this.notificationCard(n)?.id && !this.isProcessedNotification(n) &&
            !this.isDismissedNotification(n) &&
            !hasPossibleNotificationPosting(n, postings, this.cardsList ?? [], this.physicalCards) &&
            ![...this.reconciledPostings.values()].some(p => this.getNotificationKey(p) === this.getNotificationKey(n))
          ).map(n => this.getNotificationKey(n)));
        },
        snapshot: () => ({
          purchases: this.notifications.filter(n => this.assistantEligibleKeys.has(this.getNotificationKey(n))).map(n => ({
            key: this.getNotificationKey(n), description: n.description, amount: n.amount,
            date: n.date, cardId: this.notificationCard(n)?.id, cardName: this.notificationCard(n)?.name,
            categoryId: n.categoryId
          })),
          categories: (this.categoriesList ?? []).filter(c => !!c.id).map(c => ({ id: c.id!, name: c.name }))
        }),
        open: (key, categoryId, done) => {
          void this.openAssistantPurchase(key, categoryId, done);
        }
      };
      this.assistant.register(this.assistantBridge);
    }
    if (this.pendingNotificationRequested) {
      await this.tryOpenPendingNotification();
    }
  }

  private async loadProcessedNotifications(): Promise<void> {
    const stored = await Preferences.get({ key: this.PROCESSED_STORAGE_KEY });

    if (!stored.value) return;

    try {
      const parsed: unknown = JSON.parse(stored.value);

      if (Array.isArray(parsed)) {
        for (const key of parsed) {
          if (typeof key === 'string' && key.trim()) {
            this.processedNotificationKeys.add(key);
          }
        }
      }
    } catch (error) {
      console.error('[DEBUG] Não foi possível restaurar notificações processadas:', error);
    }
  }

  private async loadDismissedNotifications(): Promise<void> {
    const stored = await Preferences.get({ key: this.DISMISSED_STORAGE_KEY });

    if (!stored.value) return;

    try {
      const parsed: unknown = JSON.parse(stored.value);

      if (Array.isArray(parsed)) {
        for (const key of parsed) {
          if (typeof key === 'string' && key.trim()) {
            this.dismissedNotificationKeys.add(key);
          }
        }
      }
    } catch (error) {
      console.error('[DEBUG] Não foi possível restaurar notificações desconsideradas:', error);
    }
  }

  private async restoreNotificationsFromStorage(): Promise<void> {
    const stored = await Preferences.get({ key: this.STORAGE_KEY });

    if (!stored.value) {
      this.emitNotificationsCount();
      return;
    }

    try {
      const parsed: unknown = JSON.parse(stored.value);

      if (Array.isArray(parsed)) {
        let repaired = false;
        const restored = parsed.map(notification => {
          if (!notification || typeof notification !== 'object') return notification;
          const result = this.repairPersistedC6Notification(notification as CardNotification);
          if (result !== notification) repaired = true;
          return result;
        });
        this.notifications = restored.filter((notification): notification is CardNotification =>
          !!notification &&
          typeof notification === 'object' &&
          !this.isProcessedNotification(notification as CardNotification) &&
          !this.isDismissedNotification(notification as CardNotification)
        );
        this.sortNotificationsByDate();
        if (repaired) {
          try {
            await Preferences.set({ key: this.STORAGE_KEY, value: JSON.stringify(restored) });
          } catch {
            console.warn('[Notificações] Não foi possível salvar a atualização da lista C6.');
          }
        }
      }
    } catch (error) {
      console.error('[DEBUG] Não foi possível restaurar notificações persistidas:', error);
    }

    this.emitNotificationsCount();
  }

  private repairPersistedC6Notification(notification: CardNotification): CardNotification {
    if (!notification.sourceAppPackageName?.toLowerCase().includes('c6') || !notification.note) return notification;
    const purchase = parseC6Purchase(notification.note);
    if (!purchase?.purchaseDate) return notification;
    const oldDate = this.getNotificationDate(notification.date);
    if (!oldDate) return notification;
    if (notification.description === purchase.merchant && oldDate?.getTime() === purchase.purchaseDate.getTime()) {
      return notification;
    }
    const repaired = { ...notification, description: purchase.merchant, date: purchase.purchaseDate };
    if (this.getNotificationKey(repaired) !== this.getNotificationKey(notification)) {
      repaired.notificationReceivedAt = oldDate.toISOString();
    }
    return this.getNotificationKey(repaired) === this.getNotificationKey(notification) ? repaired : notification;
  }

  private async loadReconciledPostings(): Promise<void> {
    const stored = await Preferences.get({ key: this.RECONCILED_STORAGE_KEY });
    if (!stored.value) return;
    try {
      const entries: Array<[number, CardNotification]> = JSON.parse(stored.value);
      if (Array.isArray(entries)) {
        entries.forEach(([id, notification]) => {
          if (Number.isInteger(id) && notification) this.reconciledPostings.set(id, notification);
        });
      }
    } catch {
      console.warn('[Notificações] Não foi possível restaurar os vínculos de conciliação.');
    }
  }

  private async saveReconciledPostings(): Promise<void> {
    await Preferences.set({
      key: this.RECONCILED_STORAGE_KEY,
      value: JSON.stringify([...this.reconciledPostings.entries()])
    });
  }

  private async loadNotifications(): Promise<void> {
    if (this.loadingNotifications) return;

    this.loadingNotifications = true;

    try {
      const result = await this.readActiveNotifications();

      for (const payload of result.notifications) {
        await this.addNotificationFromPayload(payload);
      }
    } catch (error) {
      console.error('[DEBUG] Erro ao buscar notificações ativas:', error);
    } finally {
      this.loadingNotifications = false;
      this.emitNotificationsCount();
    }
  }

  private readActiveNotifications(): Promise<{ notifications: NotificationPayload[] }> {
    return NotificationReader.getActiveNotifications();
  }

  private async addNotificationFromPayload(payload: NotificationPayload): Promise<void> {
    const cardPosting = this.parseNotification(payload);

    if (!cardPosting) return;

    const notificationKey = this.getNotificationKey(cardPosting);
    if (
      !notificationKey ||
      this.isDismissedNotification(cardPosting) ||
      this.isProcessedNotification(cardPosting) ||
      this.isDuplicate(cardPosting) ||
      this.pendingNotificationKeys.has(notificationKey)
    ) {
      return;
    }

    this.pendingNotificationKeys.add(notificationKey);

    try {
      if (!await this.loadExistingCardPostings([cardPosting]) || this.isCardPostingDuplicate(cardPosting)) return;
      this.notifications.unshift(cardPosting);
      this.sortNotificationsByDate();
      await this.saveNotificationsToStorage();
      this.emitNotificationsCount();
      if (this.initialized) void this.reconcileNotificationsWithCardPostings();
    } finally {
      this.pendingNotificationKeys.delete(notificationKey);
    }
  }

  private sortNotificationsByDate(): void {
    this.notifications.sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
  }

  private parseNotification(
    payload: NotificationPayload
  ): CardNotification | null {

    const text = payload.text ?? '';
    const title = payload.title ?? '';
    const pkg = payload.package?.trim().toLowerCase() ?? '';
    const sourceAppPackageName = pkg || undefined;
    const receivedDate = this.getPayloadReceivedDate(payload);
    const notificationReceivedAt = receivedDate?.toISOString();

    // C6 também envia a data apenas no horário de recebimento da notificação.
    if (pkg.includes('c6') || (!pkg && title.toLowerCase().includes('crédito'))) {
      const purchase = parseC6Purchase(text);
      if (purchase) {
        if (!receivedDate) return null;
        return {
          amount: purchase.amount, date: purchase.purchaseDate ?? receivedDate,
          description: purchase.merchant, note: text,
          detectedPhysicalCardLastFourDigits: purchase.lastFour,
          sourceAppPackageName, notificationReceivedAt
        } as CardNotification;
      }
      if (/^\s*compra\s+aprovada\s+no\s+cart[aã]o\s+final\s+\d{4},?\s+de\s+R\$/i.test(text)) return null;
    }

    // C6 Bank
    if (
      (pkg.includes('c6') || (!pkg && title.toLowerCase().includes('crédito'))) &&
      text.includes('no valor de R$')
    ) {
      try {
        const valorMatch = text.match(/R\$ ?([\d,.]+)/);
        const dataMatch = text.match(
          /dia (\d{2}\/\d{2}\/\d{4}) às (\d{2}:\d{2})/
        );
        const lojaMatch = text.match(/em (.+?),? foi aprovada/i);
        const physicalCardLastFourDigits = this.extractPhysicalCardLastFourDigits(text);

        if (!valorMatch || !dataMatch || !lojaMatch) return null;

        const amount = parseFloat(
          valorMatch[1].replace('.', '').replace(',', '.')
        );
        const date = parseC6PurchaseDate(dataMatch[1], dataMatch[2]);
        if (!date || !Number.isFinite(amount) || amount <= 0) return null;
        const description = normalizeC6Merchant(lojaMatch[1]);

        return {
          amount,
          date,
          description,
          note: text,
          detectedPhysicalCardLastFourDigits: physicalCardLastFourDigits,
          sourceAppPackageName,
          notificationReceivedAt
        } as CardNotification;
      } catch {
        return null;
      }
    }

    // PicPay
    if (pkg.includes('picpay') || title.toLowerCase().includes('cashback')) {
      try {
        const valorMatch = text.match(/R\$ ?([\d,.]+)/);
        const lojaMatch = text.match(/em (.+?) APROVADA/i);
        const parcelasMatch = text.match(/em (\d+)x/i); // ← detecta "2x", "3x" etc.

        if (!valorMatch || !lojaMatch) return null;

        const amount = parseFloat(
          valorMatch[1].replace('.', '').replace(',', '.')
        );

        let description = lojaMatch[1].trim();
        // Remove prefixo de parcelamento como "2x em", "3x em", etc.
        description = description.replace(/^\d+x em /i, '').trim();
        const parcels = parcelasMatch ? parseInt(parcelasMatch[1], 10) : 1;
        const date = receivedDate ?? new Date();

        return {
          amount,
          date,
          description,
          note: text,
          parcels,
          sourceAppPackageName,
          notificationReceivedAt
        } as CardNotification;
      } catch {
        return null;
      }
    }

    // Nubank
    if (pkg === 'com.nu.production') {
      try {
        const valorMatch = text.match(/R\$ ?([\d,.]+)/);
        const lojaMatch = text.match(/em (.+?) para o cartão/i);

        if (!valorMatch || !lojaMatch) return null;

        const amount = parseFloat(
          valorMatch[1].replace('.', '').replace(',', '.')
        );
        const description = lojaMatch[1].trim();
        const date = receivedDate ?? new Date();

        return {
          amount,
          date,
          description,
          note: text,
          sourceAppPackageName,
          notificationReceivedAt
        } as CardNotification;
      } catch {
        return null;
      }
    }

    // Cartão Amazon (SMS)
    if (text.toUpperCase().includes('CARTAO AMAZON')) {
      try {
        const valorMatch = text.match(/VALOR DE R\$\s*([\d,.]+)/i);
        const dataMatch = text.match(/(\d{2}\/\d{2}\/\d{4})\s+(\d{2}:\d{2})/);
        const parcelasMatch = text.match(/em\s+(\d{1,2})\s*[xX]\b/); // opcional

        // 1) Tenta extrair a loja quando há parcelamento (em X)
        let lojaMatch = text.match(/em\s+\d+\s*[xX]\s*,?\s*(.+?)\./i);

        // 2) Fallback: sem parcelamento — pega loja após a vírgula do "VALOR DE R$..."
        if (!lojaMatch) {
          lojaMatch = text.match(/VALOR DE R\$\s*[\d,.]+\s*,\s*(.+?)\./i);
        }

        if (!valorMatch || !dataMatch || !lojaMatch) return null;

        const amount = parseFloat(valorMatch[1].replace(/\./g, '').replace(',', '.'));
        const date = new Date(`${dataMatch[1].split('/').reverse().join('-')}T${dataMatch[2]}:00`);
        const parcels = parcelasMatch ? parseInt(parcelasMatch[1], 10) : 1;

        // Normaliza descrição (tira espaços múltiplos)
        const description = lojaMatch[1].replace(/\s{2,}/g, ' ').trim();

        return {
          amount,
          date,
          description,
          note: text,
          parcels,
          sourceAppPackageName,
          notificationReceivedAt
        } as CardNotification;
      } catch {
        return null;
      }
    }

    // Outros bancos no futuro aqui...

    return null;
  }

  private extractPhysicalCardLastFourDigits(note: string): string | undefined {
    // Notas C6 já salvas no Budget seguem o padrão "CARTAO FINAL 1234".
    // Aceita a forma acentuada e variações comuns do texto da notificação.
    const match = note.match(/cart[aã]o\s+final\s*[:#-]?\s*(\d{4})\b/i);
    return match?.[1];
  }

  private async tryOpenPendingNotification(): Promise<void> {
    if (!this.pendingNotificationRequested || this.pendingNotificationHandled || !this.cardsList?.length) return;

    const storedPayload = localStorage.getItem('pendingCardNotificationPayload');
    let storedNotification: NotificationPayload | undefined;

    if (storedPayload) {
      try {
        storedNotification = JSON.parse(storedPayload) as NotificationPayload;
      } catch {
        localStorage.removeItem('pendingCardNotificationPayload');
      }
    }

    const payload = this.pendingNotificationPayload ??
      storedNotification ??
      (await NotificationReader.getPendingNotification()).notification;

    if (!payload) {
      this.pendingNotificationRequested = false;
      localStorage.removeItem('pendingCardNotificationOpen');
      localStorage.removeItem('pendingCardNotificationPayload');
      return;
    }

    const cardPosting = this.parseNotification(payload);
    if (!cardPosting) {
      await this.acknowledgePendingNotificationOpen();
      return;
    }

    if (this.convertToCardPosting(cardPosting, true)) {
      this.pendingNotificationHandled = true;
      this.pendingNotificationRequested = false;
    }
  }

  private async acknowledgePendingNotificationOpen(): Promise<void> {
    this.pendingNotificationPayload = undefined;
    this.pendingNotificationRequested = false;
    localStorage.removeItem('pendingCardNotificationOpen');
    localStorage.removeItem('pendingCardNotificationPayload');

    try {
      await NotificationReader.clearPendingNotification();
    } catch (error) {
      console.error('[DEBUG] Não foi possível confirmar a abertura da notificação:', error);
    }
  }

  private getPayloadReceivedDate(payload: NotificationPayload): Date | null {
    if (payload.receivedAt === undefined || payload.receivedAt === null) return null;

    const receivedDate = new Date(payload.receivedAt);
    return Number.isNaN(receivedDate.getTime()) || receivedDate.getTime() <= 0 ? null : receivedDate;
  }

  private get physicalCards(): CardsPhysicalCard[] {
    return [...this.physicalCardsByCard.values()].reduce((all, cards) => all.concat(cards), []);
  }

  private async loadNotificationPhysicalCards(notifications: CardNotification[]): Promise<void> {
    if (!notifications.some(item => item.detectedPhysicalCardLastFourDigits ||
        this.extractPhysicalCardLastFourDigits(item.note ?? '')) || !this.cardsList?.length) return;
    if (this.physicalCardsRequest) {
      await this.physicalCardsRequest;
      // A solicitação em andamento pode ter sido feita para outro conjunto de cartões.
      return this.loadNotificationPhysicalCards(notifications);
    }
    const withFinal = notifications.filter(item => item.detectedPhysicalCardLastFourDigits ||
      this.extractPhysicalCardLastFourDigits(item.note ?? ''));
    const missing = this.cardsList.filter(card => card.id && !this.physicalCardsByCard.has(card.id) &&
      withFinal.some(item => {
        const source = item.sourceAppPackageName?.trim().toLowerCase();
        const mapped = this.cardsList!.some(candidate => candidate.appPackageName?.trim().toLowerCase() === source);
        return mapped ? card.appPackageName?.trim().toLowerCase() === source : !card.appPackageName;
      }));
    if (!missing.length || !this.cardStatementsService) return;
    this.physicalCardsRequest = Promise.all(missing.map(async card => {
      const physical = await this.cardStatementsService!.readPhysicalCards(card.id!).pipe(timeout(18000)).toPromise();
      return { id: card.id!, physical: physical ?? [] };
    })).then(results => {
      results.forEach(item => this.physicalCardsByCard.set(item.id, item.physical));
      this.emitNotificationsCount();
    });
    try {
      await this.physicalCardsRequest;
    } finally {
      this.physicalCardsRequest = undefined;
    }
  }

  notificationCard(notification: CardNotification): Cards | undefined {
    return resolveNotificationCard(notification, this.cardsList ?? [], this.physicalCards);
  }

  get visibleNotifications(): CardNotification[] {
    if (!this.cardId || this.cardId <= 0) return this.notifications;
    return this.notifications.filter(item => this.notificationCard(item)?.id === this.cardId);
  }

  private async openAssistantPurchase(key: string, categoryId: number, done: (success: boolean) => void): Promise<void> {
    try {
      const notification = this.notifications.find(n => this.getNotificationKey(n) === key);
      if (!notification || !this.notificationCard(notification) ||
          !this.categoriesList?.some(c => c.id === categoryId) ||
          this.isProcessedNotification(notification) || this.isDismissedNotification(notification) ||
          [...this.reconciledPostings.values()].some(n => this.getNotificationKey(n) === key)) {
        done(false);
        return;
      }
      const postings = await this.readReconciliationPostings([notification]);
      if (hasPossibleNotificationPosting(notification, postings, this.cardsList ?? [], this.physicalCards) ||
          !this.convertToCardPosting(notification, false, categoryId, done)) {
        done(false);
      }
    } catch { done(false); }
  }

  convertToCardPosting(
    notification: CardNotification, fromPendingNotification = false, categoryId?: number,
    completed?: (success: boolean) => void
  ): boolean {
    const notificationDate = this.getNotificationDate(notification.date);

    if (!notificationDate) {
      this.messenger.errorHandler('A data da notificação é inválida.');
      return false;
    }

    const initialReference = this.getNotificationReference(notificationDate);
    const targetCard = this.notificationCard(notification);

    if (!targetCard?.id || targetCard.id <= 0) {
      this.messenger.errorHandler(
        'Não foi possível identificar um único cartão para esta compra. Confira a configuração do aplicativo e do cartão físico.'
      );
      return false;
    }

    if (this.validatingInvoiceClosing) {
      if (fromPendingNotification) {
        window.setTimeout(() => void this.tryOpenPendingNotification(), 250);
      }
      return false;
    }

    const targetCardId = targetCard.id;

    this.validatingInvoiceClosing = true;
    this.invoiceClosingService.ensure(targetCardId, initialReference).pipe(
      switchMap(initialClosing => {
        const targetReference = this.resolveNotificationReference(
          notificationDate,
          initialReference,
          initialClosing.closingDate
        );

        if (!targetReference) {
          throw new Error('Não foi possível identificar a referência correta da notificação.');
        }

        if (this.cardId !== targetCardId || this.reference !== targetReference) {
          this.notificationContextChange.emit({ card: targetCard, reference: targetReference });
        }

        return this.invoiceClosingService.preparePosting(targetCardId, targetReference).pipe(
          map(invoiceClosing => ({ targetReference, invoiceClosing }))
        );
      }),
      finalize(() => this.validatingInvoiceClosing = false)
    ).subscribe({
      next: ({ targetReference, invoiceClosing }) => {
        const dialogRef = this.dialog.open(this.modernLayout ? CardPostingsModernDialog : CardPostingsDialog, {
          width: '100%',
          maxWidth: '100%',
          panelClass: this.modernLayout ? 'modern-entry-dialog-panel' : undefined,
          data: {
            reference: targetReference,
            cardId: targetCardId,
            date: notification.date,
            description: notification.description,
            amount: notification.amount,
            totalAmount: notification.amount,
            parcels: notification.parcels || 1,
            parcelNumber: 1,
            peopleList: this.peopleList,
            categoriesList: this.categoriesList,
            cardsList: this.cardsList,
            editing: false,
            adding: true,
            note: notification.note,
            categoryId,
            detectedPhysicalCardLastFourDigits: notification.detectedPhysicalCardLastFourDigits,
            provisioned: false,
            invoiceClosing,
            allowClosedInvoiceOperation: false,
          },
        });

        if (fromPendingNotification) {
          void this.acknowledgePendingNotificationOpen();
        }

        dialogRef.afterClosed().subscribe((result) => {
          if (!result) {
            if (fromPendingNotification) this.pendingNotificationHandled = false;
            completed?.(false);
            return;
          }

          this.cardPostingSavingChange.emit(true);

          const payload = prepareApiDates(result, ['date', 'dueDate']);
          this.cardPostingsService.createFromNotification(payload).subscribe({
            next: async (cardposting) => {
              if (cardposting) {
                const category = this.categoriesList?.find(c => c.id === cardposting.categoryId);
                if (category?.id && cardposting.categoryId !== categoryId)
                  void this.assistantContext?.rememberCategory(notification.description, { id: category.id, name: category.name }).catch(() => {});
                this.addKnownCardPosting(cardposting);
                if (cardposting.id) {
                  this.reconciledPostings.set(cardposting.id, notification);
                  await this.saveReconciledPostings();
                }
              }
              await this.removeNotification(notification);

              if (fromPendingNotification) {
                await NotificationReader.clearPendingNotification();
              }

              this.categoriesList = result.categoriesList;
              this.peopleList = result.peopleList;

              this.categoriesListChange.emit(this.categoriesList);
              this.peopleListChange.emit(this.peopleList);
              this.cardPostingSavingChange.emit(false);
              this.cardPostingCreated.emit(cardposting);
              completed?.(true);
            },
            error: () => {
              this.cardPostingSavingChange.emit(false);
              if (fromPendingNotification) this.pendingNotificationHandled = false;
              completed?.(false);
            },
          });
        });
      },
      error: () => {
        completed?.(false);
        if (fromPendingNotification) {
          this.pendingNotificationHandled = false;
          this.pendingNotificationRequested = true;
        }
      },
    });

    return true;
  }

  private getNotificationDate(date: Date | string): Date | null {
    const notificationDate = date instanceof Date ? new Date(date.getTime()) : new Date(date);

    return Number.isNaN(notificationDate.getTime()) ? null : notificationDate;
  }

  private getNotificationReference(date: Date): string {
    const year = date.getFullYear();
    const month = (date.getMonth() + 1).toString().padStart(2, '0');

    return `${year}${month}`;
  }

  private resolveNotificationReference(
    notificationDate: Date,
    initialReference: string,
    closingDate: Date | string
  ): string | null {
    const normalizedNotificationDate = new Date(notificationDate.getTime());
    const normalizedClosingDate = new Date(closingDate);

    if (Number.isNaN(normalizedClosingDate.getTime())) return null;

    normalizedNotificationDate.setHours(0, 0, 0, 0);
    normalizedClosingDate.setHours(0, 0, 0, 0);

    // A data configurada marca o início da nova fatura; somente compras anteriores permanecem na referência atual.
    if (normalizedNotificationDate.getTime() < normalizedClosingDate.getTime()) {
      return initialReference;
    }

    const referenceDate = new Date(
      Number(initialReference.substring(0, 4)),
      Number(initialReference.substring(4, 6)) - 1,
      1
    );

    referenceDate.setMonth(referenceDate.getMonth() + 1);

    return this.getNotificationReference(referenceDate);
  }

  async dismissNotification(notification: CardNotification): Promise<void> {
    await this.removeNotification(notification, true);
  }

  private async removeNotification(
    notification: CardNotification,
    dismissed = false
  ): Promise<void> {
    const notificationKey = this.getNotificationKey(notification);

    if (notificationKey) {
      this.processedNotificationKeys.add(notificationKey);
      if (dismissed) this.dismissedNotificationKeys.add(notificationKey);
    }

    this.notifications = this.notifications.filter((item) =>
      item !== notification &&
      (!notificationKey || this.getNotificationKey(item) !== notificationKey)
    );
    this.emitNotificationsCount();
    await this.saveNotificationsToStorage();
  }

  private emitNotificationsCount(): void {
    this.notificationsCountChange.emit(this.visibleNotifications.length);
  }

  private async saveNotificationsToStorage(): Promise<void> {
    await Promise.all([
      Preferences.set({
        key: this.STORAGE_KEY,
        value: JSON.stringify(this.notifications),
      }),
      Preferences.set({
        key: this.PROCESSED_STORAGE_KEY,
        value: JSON.stringify([...this.processedNotificationKeys]),
      }),
      Preferences.set({
        key: this.DISMISSED_STORAGE_KEY,
        value: JSON.stringify([...this.dismissedNotificationKeys]),
      }),
    ]);
  }

  private addKnownCardPosting(posting: CardsPostings): void {
    if (!posting.note) return;

    if (posting.id !== undefined && this.knownCardPostings.some(item => item.id === posting.id)) {
      return;
    }

    this.knownCardPostings.push(posting);
  }

  private async loadExistingCardPostings(notifications: CardNotification[]): Promise<boolean> {
    this.cardsPostings?.forEach((posting) => {
      const normalizedNote = this.normalizeNotificationText(posting.note);

      if (normalizedNote) {
        this.addKnownCardPosting(posting);
      }
    });

    const references = notifications
      .map(notification => this.getNotificationDate(notification.date))
      .filter((date): date is Date => !!date)
      .map(date => this.getNotificationReference(date));

    if (references.length === 0) return true;

    const initialReference = references
      .map(reference => this.shiftReference(reference, 0))
      .sort()[0];
    const finalReference = references
      .map(reference => this.shiftReference(reference, 1))
      .sort()
      .pop();

    if (!initialReference || !finalReference) return false;

    const rangeKey = `${initialReference}-${finalReference}`;
    if (this.loadedCardPostingRanges.has(rangeKey)) return true;

    const runningRequest = this.loadingCardPostingRanges.get(rangeKey);
    if (runningRequest) {
      return await runningRequest;
    }

    const request = new Promise<boolean>((resolve) => {
      this.cardPostingsService.readByReferences(initialReference, finalReference).subscribe({
        next: (postings) => {
          postings.forEach((posting) => {
            const normalizedNote = this.normalizeNotificationText(posting.note);

            if (normalizedNote) {
              this.addKnownCardPosting(posting);
            }
          });

          this.loadedCardPostingRanges.add(rangeKey);
        },
        error: (error) => {
          console.error('[DEBUG] Falha ao consultar lançamentos para deduplicação.');
          resolve(false);
        },
        complete: () => resolve(true),
      });
    });

    this.loadingCardPostingRanges.set(rangeKey, request);

    try {
      return await request;
    } finally {
      this.loadingCardPostingRanges.delete(rangeKey);
    }
  }

  private shiftReference(reference: string, months: number): string {
    const referenceDate = new Date(
      Number(reference.substring(0, 4)),
      Number(reference.substring(4, 6)) - 1 + months,
      1
    );

    return this.getNotificationReference(referenceDate);
  }

  private deduplicateNotifications(): void {
    const identities = new Set<string>();

    this.notifications = this.notifications.filter(notification => {
      const identity = this.getNotificationIdentitySuffix(notification);

      if (!identity || identities.has(identity)) return false;

      identities.add(identity);
      return true;
    });
  }

  private async reconcileNotificationsWithCardPostings(): Promise<void> {
    if (!this.notifications.length || !this.cardsList?.length) return;
    if (this.reconcilingNotifications) {
      this.reconcileAgain = true;
      return;
    }
    this.reconcilingNotifications = true;
    try {
      await this.loadNotificationPhysicalCards(this.notifications);
      const postings = await this.readReconciliationPostings(this.notifications);
      const snapshot = [...this.notifications];
      const matches = reconcileNotificationPostings(
        snapshot, postings, this.cardsList, new Set(this.reconciledPostings.keys()), this.physicalCards
      );
      const existingIds = new Set(postings.map(item => item.id));
      const previouslyLinkedKeys = new Set([...this.reconciledPostings.entries()]
        .filter(([id]) => existingIds.has(id))
        .map(([, item]) => this.getNotificationKey(item)));
      if (!matches.size && !previouslyLinkedKeys.size) return;

      for (const [index, postingId] of matches) {
        const notification = snapshot[index];
        const key = this.getNotificationKey(notification);
        if (!key || this.isDismissedNotification(notification) || !this.notifications.includes(notification)) continue;
        this.reconciledPostings.set(postingId, notification);
      }
      // Guarde o original e o ID antes de retirar a pendência da tela.
      await this.saveReconciledPostings();
      const linked = new Set([...this.reconciledPostings.values()].map(item => this.getNotificationKey(item)));
      const remaining = this.notifications.filter(item => {
        const key = this.getNotificationKey(item);
        if (!key || !linked.has(key) || (!previouslyLinkedKeys.has(key) &&
            ![...matches.keys()].some(index => snapshot[index] === item))) return true;
        if (key) this.processedNotificationKeys.add(key);
        return false;
      });
      if (remaining.length !== this.notifications.length) {
        this.notifications = remaining;
        await this.saveNotificationsToStorage();
        this.emitNotificationsCount();
      }
    } catch {
      console.warn('[Notificações] Conciliação indisponível. Pendências preservadas.');
    } finally {
      this.reconcilingNotifications = false;
      if (this.reconcileAgain) {
        this.reconcileAgain = false;
        void this.reconcileNotificationsWithCardPostings();
      }
    }
  }

  private async readReconciliationPostings(notifications: CardNotification[]): Promise<CardsPostings[]> {
    const references = notifications
      .map(item => this.getNotificationDate(item.date))
      .filter((date): date is Date => !!date)
      .map(date => this.getNotificationReference(date))
      .sort();
    if (!references.length) return [];
    // A referência da fatura pode ser posterior ao dia da compra.
    const initial = this.shiftReference(references[0], -1);
    const final = this.shiftReference(references[references.length - 1], 1);
    const results = await forkJoin([
      notificationReloadStep('lancamentos-proprios', () =>
        this.cardPostingsService.readByReferences(initial, final, 0, false).pipe(timeout(18000)).toPromise()),
      notificationReloadStep('lancamentos-terceiros', () =>
        this.cardPostingsService.readByReferences(initial, final, 0, true).pipe(timeout(18000)).toPromise())
    ]).toPromise();
    const postings: CardsPostings[] = [];
    for (const result of results ?? []) {
      if (!Array.isArray(result)) throw new Error('Consulta de lançamentos indisponível.');
      postings.push(...result);
    }
    if (!results || results.length !== 2) throw new Error('Consulta de lançamentos indisponível.');
    return [...new Map(postings.filter(item => !!item.id).map(item => [item.id!, item])).values()];
  }

  private getNotificationReceivedTimestamp(
    notification: Pick<CardNotification, 'note' | 'date'> & { notificationReceivedAt?: string }
  ): number | null {
    const dateMatch = notification.note?.match(
      /dia (\d{2}\/\d{2}\/\d{4}) às (\d{2}):(\d{2})/i
    ) ?? notification.note?.match(
      /(\d{2}\/\d{2}\/\d{4})\s+(\d{2}):(\d{2})/
    );

    if (dateMatch) {
      const [, dateText, hours, minutes] = dateMatch;
      const date = new Date(
        `${dateText.split('/').reverse().join('-')}T${hours}:${minutes}:00`
      );

      if (!Number.isNaN(date.getTime())) return date.getTime();
    }

    const receivedAt = notification.notificationReceivedAt
      ? new Date(notification.notificationReceivedAt)
      : null;

    if (receivedAt && !Number.isNaN(receivedAt.getTime())) {
      return receivedAt.getTime();
    }

    const notificationDate = this.getNotificationDate(notification.date);
    return notificationDate?.getTime() ?? null;
  }

  private getNotificationKey(
    notification: Pick<CardNotification, 'note' | 'sourceAppPackageName' | 'date'> & {
      notificationReceivedAt?: string;
    }
  ): string {
    const note = this.normalizeNotificationText(notification.note);
    const notificationTimestamp = this.getNotificationReceivedTimestamp(notification);

    if (!note || notificationTimestamp === null) return '';

    const source = notification.sourceAppPackageName?.trim().toLowerCase() ?? '';
    return `${source}|${note}|${new Date(notificationTimestamp).toISOString()}`;
  }

  private normalizeNotificationText(value: string | undefined): string {
    return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  private isProcessedNotification(notification: CardNotification): boolean {
    const notificationKey = this.getNotificationKey(notification);
    return !!notificationKey && this.processedNotificationKeys.has(notificationKey);
  }

  private isDismissedNotification(notification: CardNotification): boolean {
    const notificationKey = this.getNotificationKey(notification);
    return !!notificationKey && this.dismissedNotificationKeys.has(notificationKey);
  }

  private getNotificationIdentitySuffix(
    notification: Pick<CardNotification, 'note' | 'date'> & { notificationReceivedAt?: string }
  ): string {
    const note = this.normalizeNotificationText(notification.note);
    const notificationTimestamp = this.getNotificationReceivedTimestamp(notification);

    if (!note || notificationTimestamp === null) return '';
    return `|${note}|${new Date(notificationTimestamp).toISOString()}`;
  }

  private isSameNotificationPosting(
    first: Pick<CardNotification, 'note' | 'date' | 'amount' | 'totalAmount'> & { notificationReceivedAt?: string },
    second: Pick<CardNotification, 'note' | 'date' | 'amount' | 'totalAmount'> & { notificationReceivedAt?: string }
  ): boolean {
    const sameNote = this.normalizeNotificationText(first.note) === this.normalizeNotificationText(second.note);
    const firstC6 = this.getC6PurchaseIdentity(first.note);
    const secondC6 = this.getC6PurchaseIdentity(second.note);
    const firstTimestamp = (firstC6 && getC6NotePurchaseDate(first.note)?.getTime()) ||
      this.getNotificationReceivedTimestamp(first);
    const secondTimestamp = (secondC6 && getC6NotePurchaseDate(second.note)?.getTime()) ||
      this.getNotificationReceivedTimestamp(second);
    return firstTimestamp !== null && secondTimestamp !== null &&
      (sameNote || (!!firstC6 && firstC6 === secondC6)) &&
      Math.floor(firstTimestamp / 60000) === Math.floor(secondTimestamp / 60000) &&
      Math.abs((first.totalAmount ?? first.amount ?? 0) - (second.totalAmount ?? second.amount ?? 0)) < 0.01;
  }

  private getC6PurchaseIdentity(note: string | undefined): string | null {
    if (!note) return null;
    const card = this.extractPhysicalCardLastFourDigits(note);
    const current = parseC6Purchase(note);
    const old = note.match(/no valor de R\$\s*([\d.,]+).*?\bem\s+(.+?),?\s+foi aprovada/i);
    if (!card || (!current && !old)) return null;
    const amount = current ? current.amount : Number(old![1].replace(/\./g, '').replace(',', '.'));
    const merchant = current ? current.merchant : normalizeC6Merchant(old![2]);
    return `${card}|${amount}|${this.normalizeNotificationText(merchant)}`;
  }

  async restoreNotificationForDeletedCardPosting(posting: CardsPostings): Promise<void> {
    const linkedNotification = posting?.id ? this.reconciledPostings.get(posting.id) : undefined;
    if (posting?.id && linkedNotification) {
      this.reconciledPostings.delete(posting.id);
      const key = this.getNotificationKey(linkedNotification);
      if (key && !this.dismissedNotificationKeys.has(key)) this.processedNotificationKeys.delete(key);
      if (!this.isDuplicate(linkedNotification) && !this.isDismissedNotification(linkedNotification)) {
        this.notifications.unshift(linkedNotification);
        this.sortNotificationsByDate();
      }
      await this.saveReconciledPostings();
      await this.saveNotificationsToStorage();
      this.emitNotificationsCount();
      return;
    }
    if (!posting?.note) return;

    const suffix = this.getNotificationIdentitySuffix(posting);
    if (!suffix) return;

    const sourceKey = [...this.processedNotificationKeys]
      .find(key => key.endsWith(suffix));
    const sourceAppPackageName = sourceKey?.substring(0, sourceKey.indexOf('|')) || undefined;

    this.processedNotificationKeys.forEach(key => {
      if (key.endsWith(suffix)) this.processedNotificationKeys.delete(key);
    });
    this.dismissedNotificationKeys.forEach(key => {
      if (key.endsWith(suffix)) this.dismissedNotificationKeys.delete(key);
    });

    for (let index = this.knownCardPostings.length - 1; index >= 0; index--) {
      if (this.isSameNotificationPosting(this.knownCardPostings[index], posting)) {
        this.knownCardPostings.splice(index, 1);
      }
    }

    if (!this.notifications.some(notification => this.isSameNotificationPosting(notification, posting))) {
      this.notifications.unshift({
        ...posting,
        sourceAppPackageName,
      } as CardNotification);
      this.sortNotificationsByDate();
    }

    await this.saveNotificationsToStorage();
    this.emitNotificationsCount();
    await this.loadNotifications();
  }

  async reloadNotifications(): Promise<void> {
    if (this.reloadingNotifications) return;
    this.reloadingNotifications = true;
    try {
      const selectedCardId = this.cardId;
      const active = await notificationReloadStep('originais', () => this.readActiveNotifications());
      if (!active || !Array.isArray(active.notifications)) throw new NotificationReloadError('originais');
      // A fila persistida serve à tela. Somente o Android fornece os originais ativos.
      const candidates = active.notifications
        .filter(payload => !!payload.package && payload.package.toLowerCase() !== 'com.budget.app' && !!this.getPayloadReceivedDate(payload))
        .map(payload => ({ payload, notification: this.parseNotification(payload) }))
        .filter((item): item is { payload: NotificationPayload; notification: CardNotification } =>
          !!item.notification && !!this.getNotificationKey(item.notification));

      const relevant = selectedCardId && selectedCardId > 0
        ? candidates.filter(item => couldBelongToCard(item.notification, selectedCardId, this.cardsList ?? []))
        : candidates;
      await notificationReloadStep('cartoes', () =>
        this.loadNotificationPhysicalCards(relevant.map(item => item.notification)));
      const scoped = relevant.filter(({ notification }) => {
        const card = this.notificationCard(notification);
        return !!card?.id && (!selectedCardId || selectedCardId <= 0 || card.id === selectedCardId);
      });
      const postings = scoped.length
        ? await this.readReconciliationPostings(scoped.map(item => item.notification))
        : [];
      if (selectedCardId !== this.cardId) throw new NotificationReloadError('selecao');
      const linkedKeys = new Set([...this.reconciledPostings.values()].map(item => this.getNotificationKey(item)));

      const pending = new Map<string, { payload: NotificationPayload; notification: CardNotification }>();
      for (const item of scoped) {
        const notification = item.notification;
        const key = this.getNotificationKey(notification);
        const dismissed = this.isDismissedNotification(notification);
        if ((this.isProcessedNotification(notification) && !dismissed) || linkedKeys.has(key) ||
            hasPossibleNotificationPosting(notification, postings, this.cardsList ?? [], this.physicalCards) ||
            this.pendingNotificationKeys.has(key)) continue;
        if ([...pending.values()].some(existing => this.isSameNotificationPosting(existing.notification, notification))) continue;
        pending.set(key, item);
      }

      const validated = [...pending.values()];
      // Uma recarga vazia não deve limpar alertas do Budget. Preserve também outros cartões.
      if (validated.length) await notificationReloadStep('republicacao', () =>
        this.repostValidatedNotifications(validated.map(item => ({
          ...item.payload,
          receivedAt: this.getPayloadReceivedDate(item.payload)!.getTime()
        })), true));
      // Preserve pendências armazenadas mesmo quando o alerta original já saiu da bandeja.
      for (const item of validated) {
        const key = this.getNotificationKey(item.notification);
        if (this.dismissedNotificationKeys.has(key)) {
          this.dismissedNotificationKeys.delete(key);
          this.processedNotificationKeys.delete(key);
        }
        if (!this.isDuplicate(item.notification)) {
          this.notifications.push(item.notification);
        }
      }
      this.sortNotificationsByDate();
      await notificationReloadStep('armazenamento', () => this.saveNotificationsToStorage());
      this.emitNotificationsCount();
      console.info('[Notificações] Recarga concluída', {
        originais: active.notifications.length,
        pendentesValidadas: validated.length,
        armazenadas: this.notifications.length
      });
      const unidentified = candidates.some(item => !this.notificationCard(item.notification));
      this.messenger.message(validated.length ? 'Notificações pendentes recarregadas.' :
        unidentified && (!selectedCardId || selectedCardId <= 0)
          ? 'Há compras sem cartão identificado. Confira a configuração do aplicativo e do cartão físico.'
          : 'Nenhuma compra pendente para republicar.');
    } catch (error) {
      console.warn('[Notificações] Recarga não concluída.', error instanceof NotificationReloadError
        ? { etapa: error.stage, status: error.status, timeout: error.timedOut } : { etapa: 'desconhecida' });
      this.messenger.errorHandler(notificationReloadErrorMessage(error));
    } finally {
      this.reloadingNotifications = false;
    }
  }

  private repostValidatedNotifications(notifications: NotificationPayload[], preserveExisting = false): Promise<void> {
    return this.notificationReader.repostNotifications(
      preserveExisting ? { notifications, preserveExisting: true } : { notifications }
    );
  }

private isDuplicate(notification: CardNotification): boolean {
    const notificationIdentity = this.getNotificationIdentitySuffix(notification);
    return !!notificationIdentity && this.notifications.some(
      item => this.getNotificationIdentitySuffix(item) === notificationIdentity
    );
  }

  private isCardPostingDuplicate(notification: CardNotification): boolean {
    return this.knownCardPostings.some(posting => {
      if (!this.isSameCardForNotification(posting, notification)) return false;
      return this.isSameNotificationPosting(posting, notification);
    });
  }

  private isSameCardForNotification(posting: CardsPostings, notification: CardNotification): boolean {
    const card = this.notificationCard(notification);
    const lastFour = notification.detectedPhysicalCardLastFourDigits;
    if (card?.id && posting.cardId && card.id !== posting.cardId) return false;
    const postingLastFour = posting.physicalCard?.lastFourDigits ??
      posting.detectedPhysicalCardLastFourDigits ??
      this.extractPhysicalCardLastFourDigits(posting.note ?? '');
    return !(lastFour && postingLastFour && lastFour !== postingLastFour);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['cardId'] || changes['cardsList']) this.emitNotificationsCount();
    if (this.initialized && (changes['cardsPostings'] || changes['cardsList'])) {
      void this.reconcileNotificationsWithCardPostings();
    }

    if (
      this.initialized &&
      changes['notificationReloadRequest'] &&
      changes['notificationReloadRequest'].currentValue !== changes['notificationReloadRequest'].previousValue
    ) {
      void this.reloadNotifications();
    }

    if (this.initialized && changes['deletedCardPosting']?.currentValue) {
      void this.restoreNotificationForDeletedCardPosting(changes['deletedCardPosting'].currentValue);
    }

    if (
      this.initialized &&
      this.pendingNotificationRequested &&
      !this.pendingNotificationHandled &&
      (changes['cardsList'] || changes['peopleList'] || changes['categoriesList'])
    ) {
      void this.tryOpenPendingNotification();
    }
  }

  ngOnDestroy(): void {
    this.removeContext?.();
    if (this.assistantBridge) this.assistant?.unregister(this.assistantBridge);
    window.removeEventListener('card-notification-route-ready', this.handlePendingNotificationRouteReady);

    if (this.intervalId) {
      clearInterval(this.intervalId);
    }

    const notificationListener = this.notificationListener;

    if (notificationListener) {
      void notificationListener.remove().catch((error) => {
        console.error('[DEBUG] Não foi possível remover o listener de notificações:', error);
      });
    }
  }
}
