import { of, throwError } from 'rxjs';
import { Cards } from 'src/app/models/cards.model';
import { CardsPostings } from 'src/app/models/cardspostings.model';
import { CardsNotificationsComponent } from './cardsnotifications.component';
import { couldBelongToCard } from './notification-reconciliation';
import { NotificationReloadError, notificationReloadErrorMessage, notificationReloadStep } from './notification-reload-diagnostics';

describe('Recarga explícita de notificações', () => {
  const cards: Cards[] = [
    { id: 1, name: 'C6', appPackageName: 'com.example.c6' },
    { id: 2, name: 'PicPay', appPackageName: 'com.example.picpay' }
  ];
  const date = new Date(2026, 11, 31, 10, 15);
  const c6 = { package: 'com.example.c6', title: 'Compra no crédito aprovada', receivedAt: date.getTime(),
    text: 'Compra aprovada no cartão final 1234, de R$ 48,00, em Loja Exemplo, em 31/12/2026, às 10:15.' };
  const pic = { package: 'com.example.picpay', title: 'Compra aprovada', receivedAt: date.getTime(),
    text: 'Compra de R$ 48,00 em Loja Exemplo APROVADA' };
  const posting: CardsPostings = { id: 10, cardId: 1, date, reference: '202701', amount: 48,
    description: 'Descrição editada', note: c6.text, category: '', others: false };

  function setup(active = [c6, pic], results: CardsPostings[] = []) {
    const service = { readByReferences: jasmine.createSpy().and.returnValue(of(results)) };
    const messenger = { message: jasmine.createSpy(), errorHandler: jasmine.createSpy() };
    const component = new CardsNotificationsComponent({} as any, service as any, messenger as any, {} as any) as any;
    component.cardsList = cards;
    component.cardId = 1;
    spyOn(component, 'readActiveNotifications').and.resolveTo({ notifications: active });
    spyOn(component, 'saveNotificationsToStorage').and.resolveTo();
    const repost = jasmine.createSpy().and.resolveTo();
    component.notificationReader = { repostNotifications: repost };
    return { component, service, messenger, repost };
  }

  it('não consulta cartões físicos de outra origem ao recarregar C6', async () => {
    const { component, service, repost } = setup();
    const physical = spyOn(component, 'loadNotificationPhysicalCards').and.resolveTo();
    await component.reloadNotifications();
    expect((physical.calls.mostRecent().args[0] as any[]).map(n => n.sourceAppPackageName)).toEqual(['com.example.c6']);
    expect(service.readByReferences).toHaveBeenCalledWith('202611', '202701', 0, false);
    expect(service.readByReferences).toHaveBeenCalledWith('202611', '202701', 0, true);
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [c6], preserveExisting: true });
  });

  it('não republica lançada em janeiro e mantém PicPay separado', async () => {
    const { component, repost } = setup([c6, pic], [posting]);
    await component.reloadNotifications();
    expect(repost).not.toHaveBeenCalled();
    component.cardId = 2;
    await component.reloadNotifications();
    expect(repost).toHaveBeenCalledOnceWith({ notifications: [pic], preserveExisting: true });
  });

  it('preserva fila e descartes quando a API falha, com status sem dados privados', async () => {
    const { component, service, messenger, repost } = setup();
    const key = component.getNotificationKey(component.parseNotification(c6));
    component.dismissedNotificationKeys.add(key);
    service.readByReferences.and.returnValue(throwError(() => ({ status: 503, message: 'segredo' })));
    await component.reloadNotifications();
    expect(repost).not.toHaveBeenCalled();
    expect(component.dismissedNotificationKeys.has(key)).toBeTrue();
    expect(messenger.errorHandler).toHaveBeenCalledWith(jasmine.stringMatching(/HTTP 503/));
  });

  it('não republica se a seleção mudar enquanto a consulta está pendente', async () => {
    const { component, repost, messenger } = setup();
    spyOn(component, 'readReconciliationPostings').and.callFake(async () => {
      component.cardId = 2;
      return [];
    });
    await component.reloadNotifications();
    expect(repost).not.toHaveBeenCalled();
    expect(messenger.errorHandler).toHaveBeenCalledWith(jasmine.stringMatching(/cartão selecionado mudou/));
  });

  it('não descarta associação ambígua antes de resolver o cartão físico', () => {
    expect(couldBelongToCard({ date, amount: 48, description: 'Loja', sourceAppPackageName: 'com.example.picpay' }, 1, cards)).toBeFalse();
    expect(couldBelongToCard({ date, amount: 48, description: 'Loja' }, 1, cards)).toBeTrue();
  });

  it('abre a inclusão no cartão de origem e na fatura de janeiro sem criar lançamento', () => {
    const { component, service } = setup();
    const ensure = jasmine.createSpy().and.returnValue(of({ closingDate: new Date(2026, 11, 20) }));
    const prepare = jasmine.createSpy().and.returnValue(of({ reference: '202701' }));
    const open = jasmine.createSpy().and.returnValue({ afterClosed: () => of(undefined) });
    component.invoiceClosingService = { ensure, preparePosting: prepare };
    component.dialog = { open };
    component.cardId = 2;
    expect(component.convertToCardPosting(component.parseNotification(c6))).toBeTrue();
    expect(ensure).toHaveBeenCalledWith(1, '202612');
    expect(prepare).toHaveBeenCalledWith(1, '202701');
    expect(open.calls.mostRecent().args[1].data.cardId).toBe(1);
    expect(open.calls.mostRecent().args[1].data.reference).toBe('202701');
    expect(service.readByReferences).not.toHaveBeenCalled();
  });

  it('limita etapa travada e não revela conteúdo da exceção', async () => {
    let failure: unknown;
    try { await notificationReloadStep('cartoes', () => new Promise(() => {}), 5); } catch (error) { failure = error; }
    expect(failure instanceof NotificationReloadError).toBeTrue();
    expect(notificationReloadErrorMessage(failure)).toContain('demorou demais');
    expect(notificationReloadErrorMessage(new NotificationReloadError('lancamentos-proprios', 401))).toContain('sessão expirou');
  });
});
