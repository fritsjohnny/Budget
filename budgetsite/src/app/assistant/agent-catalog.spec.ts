import { buildReadCatalog } from './agent-catalog';

describe('Catálogo de leitura do agente', () => {
  it('não oferece consultas sem consentimento', () => {
    expect(buildReadCatalog(false, true)).toEqual([]);
  });
  it('oferece previsão do domínio sem depender de SQL', () => {
    const catalog = buildReadCatalog(true, false);
    expect(catalog.some(t => t.name === 'forecast')).toBeTrue();
    expect(catalog.some(t => t.name === 'query')).toBeFalse();
    expect(catalog.find(t => t.name === 'forecast')!.inputSchema.required).toEqual(['reference']);
  });
  it('separa ferramentas avançadas e não anuncia escritas', () => {
    const catalog = buildReadCatalog(true, true);
    expect(catalog.some(t => t.name === 'query')).toBeTrue();
    expect(catalog.every(t => t.inputSchema.additionalProperties === false)).toBeTrue();
    expect(catalog.some(t => /delete|update|confirm/i.test(t.name))).toBeFalse();
  });
});
