import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { AssistantContext } from './assistant-context';

describe('Consentimento por sessão', () => {
  const store = new Map<string, string>();
  const token = (id: number, renewal: number) => 'x.' + btoa(JSON.stringify({ id, renewal })) + '.x';
  const context = () => new AssistantContext({ url: '/budget', events: { subscribe: () => {} } } as any);
  beforeEach(() => {
    store.clear();
    spyOn(SecureStorage, 'get').and.callFake(async key => store.get(String(key)) ?? null);
    spyOn(SecureStorage, 'set').and.callFake(async (key, value) => { store.set(String(key), String(value)); });
    localStorage.setItem('token', token(101, 1));
  });
  afterEach(() => localStorage.removeItem('token'));
  it('restaura após reabrir e renovar sessão do mesmo usuário, isola e revoga', async () => {
    const first = context(); await first.load(); first.apiReadEnabled = true; await first.save();
    localStorage.setItem('token', token(101, 2));
    const reopened = context(); await reopened.load();
    expect(reopened.apiReadEnabled).toBeTrue();
    localStorage.setItem('token', token(202, 1));
    const other = context(); await other.load(); expect(other.apiReadEnabled).toBeFalse();
    localStorage.setItem('token', token(101, 3));
    const revoked = context(); await revoked.load(); revoked.apiReadEnabled = false; await revoked.save();
    const restarted = context(); await restarted.load(); expect(restarted.apiReadEnabled).toBeFalse();
  });
});
