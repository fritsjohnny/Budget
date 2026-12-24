import { of } from 'rxjs';
import { CardsNotificationsComponent } from './cardsnotifications.component';
import { parseC6Purchase, normalizeC6Merchant } from './c6-purchase';
import { reconcileNotificationPostings } from './notification-reconciliation';

describe('Compra C6 com data no texto', () => {
  const note = 'Compra aprovada no cartão final 1234, de R$ 27,45, em Loja Exemplo JOINVILLE BRA, em 17/04/2026, às 09:36.';
  const receivedAt = new Date(2026, 3, 17, 10, 53).getTime();
  const payload = { package: 'com.example.c6', title: 'Compra no crédito aprovada', text: note, receivedAt };

  it('separa estabelecimento, localização e data real preservando o recebimento', () => {
    const component = new CardsNotificationsComponent({} as any, {} as any, {} as any, {} as any) as any;
    const parsed = component.parseNotification(payload);
    expect(parsed.description).toBe('Loja Exemplo');
    expect(parsed.date.getTime()).toBe(new Date(2026, 3, 17, 9, 36).getTime());
    expect(parsed.notificationReceivedAt).toBe(new Date(receivedAt).toISOString());
    expect(parsed.note).toBe(note);
    expect(parseC6Purchase(note.replace('JOINVILLE', 'OSASCO'))?.merchant).toBe('Loja Exemplo');
    expect(parseC6Purchase(note.replace('Loja Exemplo JOINVILLE BRA', 'MP *Loja Exemplo OSASCO BRA'))?.merchant)
      .toBe('MP *Loja Exemplo');
  });

  it('preserva nomes legítimos e usa recebimento sem sufixo', () => {
    expect(normalizeC6Merchant('Casa São Paulo')).toBe('Casa São Paulo');
    expect(normalizeC6Merchant('Loja BRA')).toBe('Loja BRA');
    const component = new CardsNotificationsComponent({} as any, {} as any, {} as any, {} as any) as any;
    const parsed = component.parseNotification({ ...payload, text: 'Compra aprovada no cartão final 1234, de R$ 27,45, em Casa São Paulo' });
    expect(parsed.description).toBe('Casa São Paulo');
    expect(parsed.date.getTime()).toBe(receivedAt);
    expect(component.parseNotification({ ...payload, text: note.replace('17/04/2026', '31/02/2026') })).toBeNull();
    expect(component.parseNotification({ ...payload, text: note.replace('09:36', '25:90') })).toBeNull();
  });

  it('repara somente a lista C6 sem alterar identidade, nota ou cartão', () => {
    const component = new CardsNotificationsComponent({} as any, {} as any, {} as any, {} as any) as any;
    const parsed = component.parseNotification(payload);
    const stored = { ...parsed, date: new Date(receivedAt).toISOString(), description: note, cardId: 7 };
    const key = component.getNotificationKey(stored);
    const repaired = component.repairPersistedC6Notification(stored);
    expect(repaired.description).toBe('Loja Exemplo');
    expect(repaired.date.getTime()).toBe(new Date(2026, 3, 17, 9, 36).getTime());
    expect(repaired.note).toBe(note);
    expect(repaired.cardId).toBe(7);
    expect(component.getNotificationKey(repaired)).toBe(key);
    const legacy = { ...stored, notificationReceivedAt: undefined };
    const legacyRepair = component.repairPersistedC6Notification(legacy);
    expect(component.getNotificationKey(legacyRepair)).toBe(component.getNotificationKey(legacy));
    const other = { ...stored, sourceAppPackageName: 'com.example.picpay' };
    expect(component.repairPersistedC6Notification(other)).toBe(other);
    expect(component.parseNotification({
      package: 'com.nu.production', title: '', text: 'R$ 12,34 em Loja Exemplo para o cartão', receivedAt
    })?.description).toBe('Loja Exemplo');
  });

  it('compara formatos C6 pela data da compra sem mudar a chave de recebimento', () => {
    const component = new CardsNotificationsComponent({} as any, {} as any, {} as any, {} as any) as any;
    const parsed = component.parseNotification(payload);
    const old = {
      ...parsed, note: 'Compra no cartão final 1234 no valor de R$ 27,45 em Loja Exemplo JOINVILLE BRA foi aprovada dia 17/04/2026 às 09:36'
    };
    expect(component.isSameNotificationPosting(old, parsed)).toBeTrue();
    const posting = { ...parsed, id: 1, cardId: 7, date: new Date(receivedAt), reference: '202605' };
    expect(reconcileNotificationPostings([parsed], [posting], [{ id: 7, name: 'C6', appPackageName: payload.package }]).get(0)).toBe(1);
    expect(component.isSameNotificationPosting(parsed, {
      ...parsed, note: note.replace('09:36', '11:36')
    })).toBeFalse();
  });

  it('abre inclusão com estabelecimento e data da compra', () => {
    const open = jasmine.createSpy().and.returnValue({ afterClosed: () => of(null) });
    const closing = {
      ensure: () => of({ closingDate: new Date(2026, 3, 25) }),
      preparePosting: () => of({})
    };
    const component = new CardsNotificationsComponent(
      { open } as any, {} as any, {} as any, closing as any
    ) as any;
    component.cardsList = [{ id: 7, name: 'C6', appPackageName: payload.package }];
    component.convertToCardPosting(component.parseNotification(payload));
    const data = open.calls.mostRecent().args[1].data;
    expect(data.description).toBe('Loja Exemplo');
    expect(data.date.getTime()).toBe(new Date(2026, 3, 17, 9, 36).getTime());
    expect(data.note).toBe(note);
    expect(data.cardId).toBe(7);
  });
});
