import { backendSources, frontendSources } from './assistant-sources';

export type ReadToolName = 'forecast' | 'budget_records' | 'accounts' | 'cards' | 'categories' | 'yields' |
  'projection' | 'query' | 'source' | 'front_source' | 'diagnostics' | 'tools';
export interface ToolDescriptor {
  name: ReadToolName;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, object>;
    required: string[];
    additionalProperties: false;
  };
}
const reference = { type: 'string', pattern: '^\\d{4}(0[1-9]|1[0-2])$', description: 'Referência YYYYMM' };
const months = { type: 'integer', minimum: 1, maximum: 12 };
const offset = { type: 'integer', minimum: 0, maximum: 1000000 };
function tool(name: ReadToolName, description: string, properties: Record<string, object> = {}, required = Object.keys(properties)): ToolDescriptor {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

// Only read operations are advertised. The dispatcher independently validates every call.
export function buildReadCatalog(apiConsent: boolean, advanced: boolean): ToolDescriptor[] {
  if (!apiConsent) return [];
  const catalog = [
    tool('forecast', 'Totais mensais próprios informados pela tela Budget, com e sem rendimentos e sem terceiros compensados. Não extrapola CDI nem garante rendimentos futuros.', { reference, months }, ['reference']),
    tool('budget_records', 'Consultar despesas ou receitas de uma referência e identificar registros existentes.',
      { kind: { type: 'string', enum: ['expense', 'income'] }, reference }),
    tool('accounts', 'Listar contas autorizadas e seus identificadores.'),
    tool('cards', 'Listar cartões autorizados e seus identificadores.'),
    tool('categories', 'Listar categorias autorizadas e seus identificadores.'),
    tool('yields', 'Consultar rendimentos da referência, distinguindo registrados e previstos.', { reference }),
    tool('projection', 'Consultar totais mensais do Budget para comparar períodos.', { reference, months })
  ];
  if (advanced) catalog.push(
    tool('tools', 'Descobrir tabelas e colunas SQL permitidas pelo backend.'),
    tool('query', 'Consultar dados com SELECT parametrizado dentro do escopo do proprietário.',
      { sql: { type: 'string', maxLength: 4000 }, parameters: { type: 'object', description: 'Parâmetros @p0 a @p99' } }),
    tool('source', 'Ler trecho de fonte backend permitida para diagnóstico.', { source: { type: 'string', enum: backendSources }, offset }, ['source']),
    tool('front_source', 'Ler trecho de fonte frontend permitida para diagnóstico.', { source: { type: 'string', enum: frontendSources }, offset }, ['source']),
    tool('diagnostics', 'Consultar versão e eventos sanitizados da API para investigar falhas.')
  );
  return catalog;
}
