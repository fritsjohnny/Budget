import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { AssistantContext } from './assistant-context';
import { UserService } from '../services/user/user.service';

describe('Consentimento por sessão', () => {
  const store = new Map<string, string>();
  const token = (id: number, renewal: number) => 'x.' + btoa(JSON.stringify({ id, renewal })) + '.x';
  let biometricToken: string | null = null;
  const context = () => {
    const user = Object.create(UserService.prototype) as UserService;
    (user as any).bio = { getSessionToken: async () => biometricToken };
    return new AssistantContext({ url: '/budget', events: { subscribe: () => {} } } as any, user);
  };
  beforeEach(() => {
    store.clear();
    biometricToken = null;
    spyOn(SecureStorage, 'get').and.callFake(async key => store.get(String(key)) ?? null);
    spyOn(SecureStorage, 'set').and.callFake(async (key, value) => { store.set(String(key), String(value)); });
    localStorage.setItem('token', token(101, 1));
  });
  afterEach(() => localStorage.removeItem('token'));
  it('restaura consentimento biométrico sem token no localStorage', async () => {
    biometricToken = token(101, 1); localStorage.removeItem('token');
    const first = context(); await first.load(); first.apiReadEnabled = true; await first.save();
    biometricToken = token(101, 2);
    const reopened = context(); await reopened.load();
    expect(reopened.apiReadEnabled).toBeTrue(); expect(await reopened.ownerId()).toBe('101');
    biometricToken = token(202, 1); expect(await reopened.ownerId()).toBeUndefined();
    const other = context(); await other.load(); expect(other.apiReadEnabled).toBeFalse();
    biometricToken = null; expect(await other.ownerId()).toBeUndefined();
  });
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
