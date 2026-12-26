import { buildReadCatalog } from './agent-catalog';
import { IntentDecision, matchesReadTarget } from './agent-intent';
import { AssistantCategory, ReviewState } from './purchase-review';

export function agentPrompt(text: string, state: ReviewState, categories: AssistantCategory[], description: string | undefined,
  decision: IntentDecision, consent: boolean, advanced: boolean, toolResult?: string, context?: object): string {
  const catalog = buildReadCatalog(consent, advanced).filter(t => decision.intent === 'budget_write' ||
    (decision.intent === 'budget_read' && matchesReadTarget(decision.target, t.name)));
  const instructions: Record<string, string> = {
    budget_read: 'Consulte uma ferramenta do catálogo para responder sobre dados do Budget. Depois do resultado responda JSON {"action":"reply","basis":"budget","message":"..."}. Não invente valores. Se faltar informação, explique a limitação.',
    budget_write: 'Consulte IDs antes de propor alterações. Proponha apenas a operação pedida. Nunca confirme ou execute. Use propose_entry {kind,description,amount,reference,categoryId,accountId,dueDate}, propose_record {kind,operation,id,description,amount}, propose_adjustment {kind,id,delta}, propose_category {operation,id,name}, ou propose_movement {kind,accountId,targetAccountId,recordId,amount,date,reference}. Todas usam a propriedade action com o nome indicado. Exclusão de registro usa description e amount null.',
    review_purchases: 'O usuário pediu revisão de compras detectadas. Responda somente {"action":"review_purchases"}.',
    review_action: 'Na revisão aberta use {"action":"choose_category","categoryId":123}, {"action":"skip"} ou {"action":"cancel"}.',
    navigate: 'Abra somente uma tela permitida com {"action":"navigate","destination":"budget","reference":"YYYYMM","recordType":"expense","recordId":123}. Destinos summary,budget,accounts,cards,reports,annual-savings. Referência e registro opcionais.',
    general: 'Converse brevemente sem afirmar dados financeiros do usuário. Responda {"action":"reply","basis":"general","message":"..."}.'
  };
  const payload = { instruction: 'Budget AI. Responda apenas um objeto JSON. Para ferramenta use {"action":"tool","name":"...",...argumentos}. ' + instructions[decision.intent],
    intent: decision.intent, target: decision.target, reference: decision.reference, today: new Date().toLocaleDateString('sv-SE'),
    currentReference: new Date().toLocaleDateString('sv-SE').slice(0, 7).replace('-', ''),
    catalog: catalog.length ? catalog : undefined, toolResult: toolResult?.slice(0, 6000),
    context: decision.intent !== 'general' && context && JSON.stringify(context).length <= 2500 ? context : undefined,
    state: decision.intent === 'review_action' ? state : undefined,
    categories: decision.intent === 'review_action' ? categories.slice(0, 80).map(c => ({ id: c.id, name: c.name.slice(0, 100) })) : undefined,
    description: decision.intent === 'review_action' ? description?.slice(0, 200) : undefined, user: text.slice(0, 1000) };
  if (JSON.stringify(payload).length > 15000) { payload.context = undefined; payload.toolResult = payload.toolResult?.slice(0, 1500); }
  return JSON.stringify(payload);
}
