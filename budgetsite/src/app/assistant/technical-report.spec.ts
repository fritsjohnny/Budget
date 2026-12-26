import { makeToolEvidence, technicalReport } from './technical-report';

describe('Relatório técnico sanitizado', () => {
  it('preserva apenas metadados permitidos de fontes e versões', () => {
    const hash = 'a'.repeat(64);
    const entry = makeToolEvidence('source', 'ok', 'Expenses', JSON.stringify({
      version: '1.2.3+abcdef0', hash, source: 'segredo', amount: 123
    }));
    const report = technicalReport([entry], '1.0.7');
    expect(report).toContain('Expenses');
    expect(report).toContain(hash);
    expect(report).toContain('1.2.3+abcdef0');
    expect(report).not.toContain('segredo');
    expect(report).not.toContain('123');
  });
  it('descarta parâmetros, nomes livres e erros de respostas', () => {
    const entry = makeToolEvidence('query', 'ok', 'segredo', '{"error":"segredo"}');
    expect(entry.outcome).toBe('failed');
    const report = technicalReport([{ ...entry, source: 'segredo', version: 'segredo', hash: 'segredo' }], 'segredo');
    expect(report).not.toContain('segredo');
    expect(report).toContain('falha');
  });
});
