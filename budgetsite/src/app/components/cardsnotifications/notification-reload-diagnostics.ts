export type NotificationReloadStage = 'originais' | 'cartoes' | 'lancamentos-proprios' |
  'lancamentos-terceiros' | 'selecao' | 'republicacao' | 'armazenamento';

export class NotificationReloadError extends Error {
  constructor(public readonly stage: NotificationReloadStage, public readonly status?: number,
    public readonly timedOut = false) {
    super('Falha na etapa de recarga: ' + stage);
  }
}

// Nunca inclua URL, resposta HTTP, payload, cartão ou texto da compra no diagnóstico.
export async function notificationReloadStep<T>(stage: NotificationReloadStage,
  operation: () => Promise<T>, timeoutMs = 20000): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NotificationReloadError(stage, undefined, true)), timeoutMs);
    });
    return await Promise.race([operation(), deadline]);
  } catch (error) {
    if (error instanceof NotificationReloadError) throw error;
    if (error instanceof Error && error.name === 'TimeoutError') throw new NotificationReloadError(stage, undefined, true);
    const candidate = (error as { status?: unknown } | null)?.status;
    const status = typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate <= 599
      ? candidate : undefined;
    throw new NotificationReloadError(stage, status);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    console.info('[Notificações] Etapa de recarga', { etapa: stage, duracaoMs: Date.now() - started });
  }
}

export function notificationReloadErrorMessage(error: unknown): string {
  if (!(error instanceof NotificationReloadError)) return 'Não foi possível recarregar as notificações. Tente novamente.';
  const stage = error.stage;
  if (stage === 'originais') return 'Não foi possível acessar os alertas originais. Confira o acesso às notificações do Android e tente novamente.';
  if (stage === 'selecao') return 'O cartão selecionado mudou. Recarregue as notificações no cartão desejado.';
  if (stage === 'republicacao') return 'Não foi possível exibir os alertas. Confira a permissão de notificações do Budget e tente novamente.';
  if (stage === 'armazenamento') return 'Não foi possível salvar a lista de notificações. Tente novamente.';
  const resource = stage === 'cartoes' ? 'os cartões físicos' : 'os lançamentos';
  const ofResource = stage === 'cartoes' ? 'dos cartões físicos' : 'dos lançamentos';
  if (error.status === 401) return `Sua sessão expirou ao consultar ${resource}. Entre novamente e tente recarregar.`;
  if (error.status === 403) return `Sem autorização para consultar ${resource}. A recarga foi preservada para nova tentativa.`;
  if (error.timedOut) return `A consulta ${ofResource} demorou demais. Confira a conexão e tente novamente.`;
  if (error.status === 0) return `Não foi possível conectar à API para consultar ${resource}. Confira a conexão e tente novamente.`;
  if (error.status) return `A API retornou HTTP ${error.status} ao consultar ${resource}. Tente novamente.`;
  return `Não foi possível validar ${resource}. Tente novamente.`;
}
