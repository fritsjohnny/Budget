/// <reference types="jasmine" />
import { explicitReferences, referenceMatchesRequest } from './explicit-reference';

describe('Referências explícitas', () => {
  it('valida formatos de referência e nomes de meses em português', () => {
    for (const text of ['2026/12', '202612', '12/2026', '2026-12', 'dezembro de 2026', 'dezembro/2026']) {
      expect(explicitReferences(text)).toEqual(['202612']);
      expect(referenceMatchesRequest(text, '202611')).toBeFalse();
    }
    expect(explicitReferences('março de 2027')).toEqual(['202703']);
  });

  it('aceita referências múltiplas e não presume ano ausente', () => {
    expect(explicitReferences('202611 e 202612')).toEqual(['202611', '202612']);
    expect(referenceMatchesRequest('novembro de 2026 e dezembro de 2026', '202612')).toBeTrue();
    expect(explicitReferences('saldo deste mês')).toEqual([]);
    expect(referenceMatchesRequest('saldo deste mês', '202612')).toBeTrue();
    expect(explicitReferences('código 120261245')).toEqual([]);
  });
});
