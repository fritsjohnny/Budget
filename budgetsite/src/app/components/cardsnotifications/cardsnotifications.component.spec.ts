import { CardsNotificationsComponent } from './cardsnotifications.component';
import { of, throwError } from 'rxjs';

describe('C6 notification parsing', () => {
  const parse = (payload: any) => (CardsNotificationsComponent.prototype as any).parseNotification(payload);
  const base = { package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: 1798113240000 };

  it('reads the new format using the received time', () => {
    const result = parse({ ...base, text: 'Compra  aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo' });
    expect(result.amount).toBe(34.97);
    expect(result.description).toBe('Loja Exemplo');
    expect(result.detectedPhysicalCardLastFourDigits).toBe('1234');
    expect(result.date.getTime()).toBe(base.receivedAt);
    expect(result.sourceAppPackageName).toBe(base.package);
  });

  it('rejects missing or invalid receipt times and unapproved purchases', () => {
    const text = 'Compra aprovada no cartão final 1234, de R$ 44,83, em Loja Exemplo';
    expect(parse({ ...base, text, receivedAt: 'invalid' })).toBeNull();
    expect(parse({ ...base, text, receivedAt: undefined })).toBeNull();
    expect(parse({ ...base, text: text.replace('aprovada', 'recusada') })).toBeNull();
  });

  it('preserves the old C6 format', () => {
    const result = parse({ ...base, text: 'Compra no valor de R$ 12,34 em Loja Exemplo foi aprovada dia 24/12/2026 às 10:54' });
    expect(result.amount).toBe(12.34);
    expect(result.description).toBe('Loja Exemplo');
  });

  it('preserves other banks and notification identity', () => {
    const nubank = parse({ ...base, package: 'com.nu.production', title: '', text: 'R$ 12,34 em Loja Exemplo para o cartão' });
    expect(nubank.amount).toBe(12.34);
    const component = CardsNotificationsComponent.prototype as any;
    const first = parse({ ...base, text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo' });
    const second = parse({ ...base, text: 'Compra  aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo' });
    expect(component.getNotificationKey(first)).toBe(component.getNotificationKey(second));
  });
});

describe('Recarga de notificações', () => {
  const cards = [{ id: 1, name: 'C6', appPackageName: 'com.example.c6' }];
  it('republica só originais ativos e preserva as 14 pendências armazenadas', async () => {
    const time = new Date(2026, 11, 24, 10, 54).getTime();
    const payload = (index: number) => ({
      package: 'com.example.c6', title: 'Compra no crédito aprovada',
      notificationKey: 'synthetic-' + index, receivedAt: time + index * 60000,
      text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo'
    });
    const component = new CardsNotificationsComponent(
      {} as any, { readByReferences: () => of([]) } as any, { message: () => {}, errorHandler: () => {} } as any, {} as any
    ) as any;
    component.cardsList = cards;
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    const repost = jasmine.createSpy('repostNotifications').and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    component.notifications = Array.from({ length: 14 }, (_, index) => component.parseNotification(payload(index)));
    component.processedNotificationKeys.add(component.getNotificationKey(component.notifications[0]));
    component.dismissedNotificationKeys.add(component.getNotificationKey(component.notifications[1]));
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: [payload(0), payload(1), payload(2)] });
    await component.reloadNotifications();
    await component.reloadNotifications();
    expect(component.notifications.length).toBe(14);
    expect(repost).toHaveBeenCalledTimes(2);
    expect(repost.calls.allArgs()).toEqual([
      [{ notifications: [payload(1), payload(2)] }],
      [{ notifications: [payload(1), payload(2)] }]
    ]);
  });

  it('respeita cartão, final e horário ao comparar lançamentos', () => {
    const component = new CardsNotificationsComponent({} as any, {} as any, {} as any, {} as any) as any;
    component.cardsList = [{ id: 7, name: 'Exemplo', appPackageName: 'com.example.c6' }];
    const date = new Date(2026, 11, 24, 10, 54);
    const notification = component.parseNotification({
      package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: date.getTime(),
      text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo'
    });
    const posting = { ...notification, cardId: 7 };
    component.knownCardPostings.push({ ...posting, cardId: 8 });
    expect(component.isCardPostingDuplicate(notification)).toBeFalse();
    component.knownCardPostings.push({ ...posting, physicalCard: { lastFourDigits: '9999' } });
    expect(component.isCardPostingDuplicate(notification)).toBeFalse();
    component.knownCardPostings.push({ ...posting, date: new Date(date.getTime() + 120000), notificationReceivedAt: undefined });
    expect(component.isCardPostingDuplicate(notification)).toBeFalse();
    component.knownCardPostings.push(posting);
    expect(component.isCardPostingDuplicate(notification)).toBeTrue();
  });

  it('preserva históricos e aceita somente compras ainda não lançadas', async () => {
    const time = new Date(2026, 11, 24, 10, 54).getTime();
    const payload = {
      package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: time,
      text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo'
    };
    const component = new CardsNotificationsComponent(
      {} as any, { readByReferences: () => of([]) } as any, { message: () => {}, errorHandler: () => {} } as any, {} as any
    ) as any;
    component.cardsList = cards;
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    const repost = jasmine.createSpy('repostNotifications').and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    const parsed = component.parseNotification(payload);
    const key = component.getNotificationKey(parsed);
    component.dismissedNotificationKeys.add(key);
    component.processedNotificationKeys.add(key);
    const distinct = { ...payload, receivedAt: time + 120000 };
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: [payload, distinct, distinct] });
    await component.reloadNotifications();
    await component.reloadNotifications();
    expect(component.processedNotificationKeys.has(key)).toBeFalse();
    expect(component.dismissedNotificationKeys.has(key)).toBeFalse();
    expect(component.notifications.length).toBe(2);
    expect(repost).toHaveBeenCalledTimes(2);
    expect(repost.calls.mostRecent().args[0]).toEqual({ notifications: [payload, distinct] });
  });

  it('não recupera lançamento existente nem aceita consulta com erro', async () => {
    const payload = {
      package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: 1798113240000,
      text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo'
    };
    const service: any = { readByReferences: () => of([]) };
    const component = new CardsNotificationsComponent({} as any, service as any, { message: () => {}, errorHandler: () => {} } as any, {} as any) as any;
    component.cardsList = cards;
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    const repost = jasmine.createSpy('repostNotifications').and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    const parsed = component.parseNotification(payload);
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: [payload] });
    spyOn(service, 'readByReferences').and.returnValue(of([{ ...parsed, id: 1, cardId: 1 }]));
    await component.reloadNotifications();
    expect(component.notifications.length).toBe(0);
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [] });
  });

  it('não republica se a consulta falhar e permite tentar novamente', async () => {
    const payload = {
      package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: 1798113240000,
      text: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo'
    };
    const service: any = { readByReferences: () => throwError(() => new Error('offline')) };
    const messenger = { message: jasmine.createSpy(), errorHandler: jasmine.createSpy() };
    const component = new CardsNotificationsComponent({} as any, service, messenger as any, {} as any) as any;
    component.cardsList = cards;
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: [payload] });
    const repost = jasmine.createSpy('repostNotifications').and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    await component.reloadNotifications();
    expect(repost).not.toHaveBeenCalled();
    expect(messenger.errorHandler).toHaveBeenCalled();
    service.readByReferences = () => of([]);
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    await component.reloadNotifications();
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [payload] });
  });

  it('compara formatos C6 pelo cartão, loja, valor e minuto', () => {
    const component = CardsNotificationsComponent.prototype as any;
    const date = new Date(2026, 11, 24, 10, 54);
    const old = {
      note: 'Compra no cartão final 1234 no valor de R$ 34,97 em Loja Exemplo foi aprovada dia 24/12/2026 às 10:54',
      date, amount: 34.97
    };
    const current = {
      note: 'Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo',
      date, amount: 34.97, notificationReceivedAt: date.toISOString()
    };
    expect(component.isSameNotificationPosting(old, current)).toBeTrue();
    expect(component.isSameNotificationPosting(old, {
      ...current, notificationReceivedAt: new Date(date.getTime() + 120000).toISOString()
    })).toBeFalse();
  });
});
