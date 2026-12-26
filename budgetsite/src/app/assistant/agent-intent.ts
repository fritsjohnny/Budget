import type { AssistantAction } from './local-model';
import { ReviewState } from './purchase-review';

export type AgentIntent = 'budget_read' | 'budget_write' | 'review_purchases' | 'review_action' | 'navigate' | 'general';
export type ReadTarget = 'forecast' | 'records' | 'accounts' | 'cards' | 'categories' | 'yields' | 'analysis' | 'other';
export interface IntentDecision { intent: AgentIntent; target?: ReadTarget; reference?: string; }
const intents: AgentIntent[] = ['budget_read', 'budget_write', 'review_purchases', 'review_action', 'navigate', 'general'];
const targets: ReadTarget[] = ['forecast', 'records', 'accounts', 'cards', 'categories', 'yields', 'analysis', 'other'];

export function intentPrompt(text: string, state: ReviewState, context?: object): string {
  const screen = context && JSON.stringify(context).length < 3000 ? context : undefined;
  return JSON.stringify({ instruction: 'Classifique apenas a intenção do pedido em português. Responda JSON {"intent":"...","target":"...","reference":"YYYYMM"}. ' +
    'budget_read para fatos, cálculos ou consultas financeiras do usuário. budget_write para criar, editar, excluir, baixar ou transferir no Budget. ' +
    'review_purchases somente para pedido de revisar compras detectadas. review_action para escolher, pular ou cancelar revisão já aberta. ' +
    'navigate para abrir uma tela. general somente conversa sem fatos do Budget. Na dúvida sobre dados financeiros use budget_read. ' +
    'Para budget_read indique target: forecast para totais mensais/saldo previsto; records para despesas/receitas individuais; ' +
    'accounts, cards, categories, yields para suas respectivas listas; analysis para comparação ou análise ampla; other para outros dados. ' +
    'Em análise ampla não use forecast como resposta completa. Para forecast, records e yields informe reference YYYYMM. ' +
    'Use o ano informado ou o ano atual quando apenas o mês for indicado. Para outras intenções omita target e reference.',
    today: new Date().toLocaleDateString('sv-SE'), state, screen, user: text.slice(0, 1000) });
}

export function parseIntent(raw: string, state: ReviewState): IntentDecision {
  const value = JSON.parse(raw);
  if (!intents.includes(value?.intent) || (value.intent === 'review_action' && state !== 'categorizing' && state !== 'review') ||
      (value.intent === 'budget_read' && !targets.includes(value.target)) ||
      (value.intent === 'budget_read' && ['forecast', 'records', 'yields'].includes(value.target) &&
        (typeof value.reference !== 'string' || !/^\d{4}(0[1-9]|1[0-2])$/.test(value.reference))))
    throw new Error('Intenção inválida');
  return { intent: value.intent, target: value.intent === 'budget_read' ? value.target : undefined,
    reference: value.intent === 'budget_read' ? value.reference : undefined };
}

export function matchesReadTarget(target: ReadTarget | undefined, name: string): boolean {
  const allowed: Record<ReadTarget, string[]> = {
    forecast: ['forecast', 'projection'], records: ['budget_records'], accounts: ['accounts'], cards: ['cards'],
    categories: ['categories'], yields: ['yields'], analysis: ['forecast', 'projection', 'budget_records', 'accounts', 'cards', 'categories', 'yields', 'query'],
    other: ['query']
  };
  return !!target && allowed[target].includes(name);
}

export function intentAllows(decision: IntentDecision, action: AssistantAction, state: ReviewState, readSucceeded: boolean): boolean {
  const intent = decision.intent;
  if (action.action === 'tool') return intent === 'budget_write' || (intent === 'budget_read' && matchesReadTarget(decision.target, action.name) &&
    (!decision.reference || action.reference === decision.reference));
  if (action.action === 'reply') return (intent === 'general' && action.basis === 'general') ||
    ((intent === 'budget_read' || intent === 'budget_write') && readSucceeded);
  if (action.action === 'navigate') return intent === 'navigate';
  if (action.action === 'review_purchases') return intent === 'review_purchases' && state !== 'categorizing' && state !== 'review';
  if (['choose_category', 'skip', 'cancel'].includes(action.action)) return intent === 'review_action' && (state === 'categorizing' || state === 'review');
  return intent === 'budget_write' && (readSucceeded || action.action === 'propose_entry');
}

export function compactToolResult(raw: string): unknown {
  const value = JSON.parse(raw);
  if (value && typeof value === 'object' && 'error' in value) throw new Error('Consulta recusada');
  if (JSON.stringify(value).length <= 4000) return value;
  if (Array.isArray(value)) {
    const result = { total: value.length, records: [...value], truncated: true };
    while (result.records.length && JSON.stringify(result).length > 4000) result.records.pop();
    return result;
  }
  if (value && typeof value === 'object') {
    const key = ['records', 'rows'].find(k => Array.isArray(value[k]));
    if (key) {
      const result = { ...value, [key]: [...value[key]], truncated: true };
      while (result[key].length && JSON.stringify(result).length > 4000) result[key].pop();
      if (JSON.stringify(result).length <= 4000) return result;
    }
  }
  throw new Error('Resultado grande');
}
