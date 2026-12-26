export function modelDownloadMessage(error: unknown): string {
  const code = (error as { code?: string } | null)?.code || '';
  const messages: Record<string, string> = {
    WIFI_REQUIRED: 'Conecte o aparelho ao Wi-Fi para baixar o modelo.',
    NO_SPACE: 'Espaço insuficiente para armazenar o modelo.',
    NETWORK_TIMEOUT: 'A conexão Wi-Fi expirou. Tente novamente.',
    NETWORK_IO: 'A conexão foi interrompida. Tente novamente para retomar.',
    CANCELLED: 'Download cancelado.',
    INCOMPLETE: 'Download incompleto. Tente novamente para retomar.',
    INVALID_RESPONSE: 'O servidor não aceitou a retomada do download.',
    INVALID_SIZE: 'O arquivo recebido tem tamanho inválido.',
    HASH_MISMATCH: 'A verificação do modelo falhou. Tente baixar novamente.',
    ACTIVATION_FAILED: 'Não foi possível ativar o modelo no armazenamento.',
    UNIMPLEMENTED: 'O componente Android do modelo não está disponível. Atualize o Budget.'
  };
  if (/^HTTP_\d{3}$/.test(code)) return 'O servidor recusou o download (HTTP ' + code.slice(5) + ').';
  return messages[code] || 'Não foi possível baixar o modelo. Tente novamente.';
}
