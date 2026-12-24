import { CardsNotificationsComponent } from './cardsnotifications.component';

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
