import { Cards } from 'src/app/models/cards.model';
import { CardsPostings } from 'src/app/models/cardspostings.model';
import { ReconciliationNotification, reconcileNotificationPostings, resolveNotificationCard } from './notification-reconciliation';
import { CardsNotificationsComponent } from './cardsnotifications.component';
import { of, throwError } from 'rxjs';

describe('Conciliação de compras detectadas', () => {
  const cards: Cards[] = [
    { id: 1, name: 'PicPay', appPackageName: 'com.example.picpay' },
    { id: 2, name: 'C6', appPackageName: 'com.example.c6' }
  ];
  const notification: ReconciliationNotification = {
    date: new Date(2026, 11, 24, 10, 54),
    notificationReceivedAt: new Date(2026, 11, 24, 10, 54).toISOString(),
    amount: 48, description: 'Loja Exemplo',
    note: 'Compra de R$ 48,00 em Loja Exemplo APROVADA',
    sourceAppPackageName: 'com.example.picpay'
  };
  const posting: CardsPostings = {
    id: 10, cardId: 1, date: new Date(2026, 11, 24, 10, 54),
    reference: '202701', amount: 48, description: 'Loja Exemplo', note: notification.note,
    category: '', others: false
  };

  it('encontra a compra no cartão de origem mesmo com fatura no mês seguinte', () => {
    expect(reconcileNotificationPostings([notification], [posting], cards).get(0)).toBe(10);
    expect(reconcileNotificationPostings([notification], [{ ...posting, cardId: 2 }], cards).size).toBe(0);
  });

  it('aceita descrição editada com nota original preservada', () => {
    expect(reconcileNotificationPostings([notification], [{ ...posting, description: 'Descrição editada' }], cards).get(0)).toBe(10);
  });

  it('reconhece lançamento manual sem nota no cartão correto', () => {
    const manual = { ...posting, note: undefined, date: new Date(2026, 11, 24) };
    expect(reconcileNotificationPostings([notification], [manual], cards).get(0)).toBe(10);
  });

  it('compara o total da compra parcelada e ignora parcelas posteriores', () => {
    const parcelled = { ...posting, amount: 16, totalAmount: 48, parcels: 3, parcelNumber: 1 };
    expect(reconcileNotificationPostings([notification], [parcelled], cards).get(0)).toBe(10);
    expect(reconcileNotificationPostings([notification], [{ ...parcelled, parcelNumber: 2 }], cards).size).toBe(0);
    expect(reconcileNotificationPostings([{ ...notification, amount: 16 }], [parcelled], cards).size).toBe(0);
  });

  it('preserva uma compra nova de mesmo valor e não resolve ambiguidades', () => {
    const later = { ...notification, notificationReceivedAt: new Date(2026, 11, 24, 15, 0).toISOString() };
    const result = reconcileNotificationPostings([notification, later], [posting], cards);
    expect(result.get(0)).toBe(10);
    expect(result.has(1)).toBeFalse();
    const manual = { ...posting, note: undefined, date: new Date(2026, 11, 24) };
    expect(reconcileNotificationPostings([notification, later], [manual], cards).size).toBe(0);
    expect(reconcileNotificationPostings([notification], [posting, { ...posting, id: 11 }], cards).size).toBe(0);
    expect(reconcileNotificationPostings([notification], [posting], cards, new Set([10])).size).toBe(0);
  });

  it('resolve pelo aplicativo e final, sem usar a seleção como cartão', () => {
    const shared = [
      { id: 1, name: 'PicPay A', appPackageName: 'com.example.picpay' },
      { id: 3, name: 'PicPay B', appPackageName: 'com.example.picpay' }
    ];
    expect(resolveNotificationCard(notification, shared)).toBeUndefined();
    const physical = [{ id: 5, cardId: 3, lastFourDigits: '1234', nameOnCard: 'Exemplo', isActive: true }];
    expect(resolveNotificationCard({ ...notification, detectedPhysicalCardLastFourDigits: '1234' }, shared, physical)?.id).toBe(3);
    expect(resolveNotificationCard({ ...notification, sourceAppPackageName: 'com.example.c6' }, cards)?.id).toBe(2);
  });

  it('mostra e conta por cartão, atualiza a seleção e cria no cartão de origem', () => {
    const ensure = jasmine.createSpy().and.returnValue(throwError(() => new Error('teste')));
    const component = new CardsNotificationsComponent(
      {} as any, {} as any, {} as any, { ensure } as any
    ) as any;
    component.cardsList = cards;
    const c6 = { ...notification, sourceAppPackageName: 'com.example.c6', note: 'Compra C6' };
    component.notifications = [notification, c6, { ...notification, sourceAppPackageName: 'com.unknown' }];
    const counts: number[] = [];
    component.notificationsCountChange.subscribe((count: number) => counts.push(count));
    for (const id of [2, 1, 0]) {
      component.cardId = id;
      component.ngOnChanges({ cardId: {} });
    }
    expect(counts).toEqual([1, 1, 3]);
    component.cardId = 2;
    component.convertToCardPosting(notification);
    expect(ensure).toHaveBeenCalledWith(1, '202612');
  });

  it('recupera explicitamente só descartadas ativas elegíveis do cartão selecionado', async () => {
    const time = new Date(2026, 11, 24, 10, 54).getTime();
    const payload = (shop: string, pkg = 'com.example.picpay') => ({
      package: pkg, title: 'Compra aprovada', receivedAt: time,
      text: pkg.includes('c6')
        ? 'Compra aprovada no cartão final 1234, de R$ 48,00, em ' + shop
        : 'Compra de R$ 48,00 em ' + shop + ' APROVADA'
    });
    const active = [payload('Loja Exemplo'), payload('Outra Loja'), payload('Loja C6', 'com.example.c6')];
    const service = { readByReferences: jasmine.createSpy().and.returnValue(of([posting])) };
    const messenger = { message: jasmine.createSpy(), errorHandler: jasmine.createSpy() };
    const component = new CardsNotificationsComponent({} as any, service as any, messenger as any, {} as any) as any;
    component.cardsList = cards;
    component.cardId = 1;
    const parsed = [...active, payload('Histórica')].map(item => component.parseNotification(item));
    for (const item of parsed) {
      const key = component.getNotificationKey(item);
      component.processedNotificationKeys.add(key);
      component.dismissedNotificationKeys.add(key);
    }
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: active });
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    const repost = jasmine.createSpy().and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    await component.reloadNotifications();
    expect(component.notifications.length).toBe(1);
    expect(component.notifications[0].description).toBe('Outra Loja');
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [active[1]], preserveExisting: true });
    expect(component.dismissedNotificationKeys.has(component.getNotificationKey(parsed[0]))).toBeTrue();
    expect(component.dismissedNotificationKeys.has(component.getNotificationKey(parsed[1]))).toBeFalse();
    expect(component.dismissedNotificationKeys.has(component.getNotificationKey(parsed[3]))).toBeTrue();
  });

  it('preserva descartes se a consulta falhar e bloqueia vínculo após edição da fatura', async () => {
    const payload = {
      package: 'com.example.picpay', title: 'Compra aprovada', receivedAt: new Date(2026, 11, 24, 10, 54).getTime(),
      text: 'Compra de R$ 48,00 em Loja Exemplo APROVADA'
    };
    const service = { readByReferences: jasmine.createSpy().and.returnValue(throwError(() => new Error('offline'))) };
    const component = new CardsNotificationsComponent(
      {} as any, service as any, { message: () => {}, errorHandler: () => {} } as any, {} as any
    ) as any;
    component.cardsList = cards;
    const parsed = component.parseNotification(payload);
    const key = component.getNotificationKey(parsed);
    component.processedNotificationKeys.add(key);
    component.dismissedNotificationKeys.add(key);
    const repost = jasmine.createSpy().and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: [payload] });
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    await component.reloadNotifications();
    expect(repost).not.toHaveBeenCalled();
    expect(component.dismissedNotificationKeys.has(key)).toBeTrue();
    service.readByReferences.and.returnValue(of([{ ...posting, date: new Date(2027, 1, 1), description: 'Editada' }]));
    component.reconciledPostings.set(10, parsed);
    await component.reloadNotifications();
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [] });
    expect(component.dismissedNotificationKeys.has(key)).toBeTrue();
  });

  it('concilia a fila global com vínculo e preserva pendências quando a consulta falha', async () => {
    const service = { readByReferences: jasmine.createSpy().and.returnValue(of([posting])) };
    const component = new CardsNotificationsComponent(
      {} as any, service as any, {} as any, {} as any
    ) as any;
    component.cardsList = cards;
    component.cardId = 2;
    component.notifications = [notification, { ...notification, description: 'Outra loja', note: 'Outra nota' }];
    spyOn(component, 'saveReconciledPostings').and.resolveTo();
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    await component.reconcileNotificationsWithCardPostings();
    expect(service.readByReferences).toHaveBeenCalledWith('202611', '202701', 0, false);
    expect(service.readByReferences).toHaveBeenCalledWith('202611', '202701', 0, true);
    expect(component.reconciledPostings.get(10)).toBe(notification);
    expect(component.notifications.length).toBe(1);
    service.readByReferences.and.returnValue(throwError(() => new Error('offline')));
    await component.reconcileNotificationsWithCardPostings();
    expect(component.notifications.length).toBe(1);
  });
});
