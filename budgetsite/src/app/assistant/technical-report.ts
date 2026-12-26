import { backendSources, frontendSources } from './assistant-sources';

export interface ToolEvidence {
  tool: string;
  outcome: 'ok' | 'failed';
  at: string;
  source?: string;
  version?: string;
  hash?: string;
}
const tools = ['tools', 'query', 'source', 'front_source', 'diagnostics', 'projection'];
const sources = [...backendSources, ...frontendSources];
const versionPattern = /^\d+\.\d+\.\d+(?:\+[a-f0-9]{7,40})?$/i;
const hashPattern = /^[a-f0-9]{64}$/i;

export function makeToolEvidence(tool: string, outcome: 'ok' | 'failed', source?: string, result?: string): ToolEvidence {
  const entry: ToolEvidence = { tool: tools.includes(tool) ? tool : 'unknown', outcome, at: new Date().toISOString() };
  if (source && sources.includes(source)) entry.source = source;
  if (outcome !== 'ok' || !result) return entry;
  try {
    const data = JSON.parse(result);
    if (data?.error) { entry.outcome = 'failed'; return entry; }
    if (tool === 'diagnostics' || tool === 'source' || tool === 'front_source') {
      const version = data?.version || data?.revision;
      if (typeof version === 'string' && (versionPattern.test(version) || /^[a-f0-9]{7,40}$/i.test(version))) entry.version = version;
      if (typeof data?.hash === 'string' && hashPattern.test(data.hash)) entry.hash = data.hash;
    }
  } catch { /* Never include raw response text in a report. */ }
  return entry;
}

const reproduction: Record<string, string> = {
  tools: 'Consultar a lista de ferramentas com a sessão autorizada.',
  query: 'Repetir a consulta com parâmetros sintéticos e verificar o limite de linhas.',
  source: 'Abrir o trecho da fonte backend na versão indicada.',
  front_source: 'Abrir o trecho da fonte frontend na versão indicada.',
  diagnostics: 'Consultar o diagnóstico com a mesma versão e verificar os estados agregados.',
  projection: 'Recalcular a projeção para a referência usando dados sintéticos.'
};
export function technicalReport(evidence: ToolEvidence[], version: string): string {
  const safeVersion = versionPattern.test(version) ? version : 'indisponível';
  const clean = evidence.slice(-50).filter(e => tools.includes(e.tool)).map(e => {
    const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(e.at) ? e.at : 'horário indisponível';
    const source = e.source && sources.includes(e.source) ? e.source : '';
    const version = e.version && (versionPattern.test(e.version) || /^[a-f0-9]{7,40}$/i.test(e.version)) ? e.version : '';
    const hash = e.hash && hashPattern.test(e.hash) ? e.hash : '';
    return [at, e.tool, e.outcome === 'ok' ? 'ok' : 'falha', source, version, hash].filter(Boolean).join(' · ');
  });
  return [
    '# Relatório técnico do Budget AI', 'Versão do aplicativo: ' + safeVersion,
    'Gerado em: ' + new Date().toISOString(),
    '## Evidências', ...(clean.length ? clean.map(e => '- ' + e) : ['- Nenhuma evidência registrada.']),
    '## Reprodução', ...Array.from(new Set(evidence.map(e => e.tool))).filter(t => !!reproduction[t])
      .map(t => '- ' + reproduction[t]),
    '## Hipóteses', '- Verificar permissões, versão e disponibilidade nos passos que falharam.',
    '## Privacidade', 'Parâmetros, respostas e dados financeiros foram omitidos. Acrescente passos sintéticos antes de compartilhar.'
  ].join('\n');
}
