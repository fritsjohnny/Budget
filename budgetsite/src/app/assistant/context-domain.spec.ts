import { navigationQuery, parseNavigation } from './navigation';
import { normalizeMerchant } from './assistant-context';
import { reconciliationRequest } from './reconciliation';
import { unusualExpenses } from './insights';
import { parseAction } from './local-model';
import { CardStatementReconciliationComponent } from '../components/cardstatements/card-statement-reconciliation.component';
import { BudgetAssistantComponent } from './budget-assistant.component';
import { insightSummary } from './scheduled-insights';
import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { Router } from '@angular/router';
import { BudgetAssistantService } from './purchase-review';
import { AssistantTools } from './assistant-tools';
import { AssistantContext } from './assistant-context';
import { compactToolResult, intentAllows, parseIntent } from './agent-intent';
import { agentPrompt } from './agent-prompt';

describe('Contexto e ferramentas locais', () => {
  it('rejeita ações e ferramentas incompatíveis com a intenção classificada', () => {
    const decision = parseIntent('{"intent":"budget_read","target":"forecast","reference":"202612"}', 'idle');
    expect(intentAllows(decision, { action: 'review_purchases' }, 'idle', false)).toBeFalse();
    expect(intentAllows(decision, { action: 'reply', message: 'inventado', basis: 'general' }, 'idle', false)).toBeFalse();
    expect(intentAllows(decision, { action: 'tool', name: 'accounts' }, 'idle', false)).toBeFalse();
    expect(intentAllows(decision, { action: 'tool', name: 'forecast', reference: '202612' }, 'idle', false)).toBeTrue();
    expect(intentAllows(decision, { action: 'tool', name: 'forecast', reference: '202701' }, 'idle', false)).toBeFalse();
    expect(() => parseIntent('{"intent":"budget_read"}', 'idle')).toThrow();
    expect(() => compactToolResult('{"error":"recusado"}')).toThrow();
  });

  it('limita o prompt de previsão à leitura e não inclui comandos de revisão ou escrita', () => {
    const prompt = agentPrompt('Qual o saldo em dezembro?', 'idle', [], undefined,
      { intent: 'budget_read', target: 'forecast' }, true, true, 'x'.repeat(30000), { data: 'x'.repeat(30000) });
    expect(prompt.length).toBeLessThan(16000);
    expect(prompt).not.toContain('review_purchases');
    expect(prompt).not.toContain('propose_record');
    const parsed = JSON.parse(prompt);
    expect(parsed.catalog.map((t: any) => t.name)).toEqual(['forecast', 'projection']);
  });

  it('consulta a previsão de dezembro sem executar ferramenta irrelevante', async () => {
    const generate = jasmine.createSpy().and.returnValues(
      Promise.resolve({ text: '{"intent":"budget_read","target":"forecast","reference":"202611"}' }),
      Promise.resolve({ text: '{"action":"tool","name":"accounts"}' }),
      Promise.resolve({ text: '{"action":"tool","name":"forecast","reference":"202612"}' }));
    const execute = jasmine.createSpy().and.resolveTo(JSON.stringify({ months: [{ reference: '202612', incomeWithoutYield: 100,
      expenses: 80, yieldAmount: 5, balanceWithoutYield: 20, balanceWithYield: 25, margin: 'ok' }] }));
    const context = { apiReadEnabled: true, ownerId: async () => '1', promptContext: () => ({ screen: { route: 'budget' } }) };
    const component = new BudgetAssistantComponent({} as any, {} as any, { execute } as any, context as any);
    component.model = { generate } as any; component.modelInstalled = true; component.toolsEnabled = true;
    await component.send('Qual o saldo previsto em dezembro de 2026?');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.calls.first().args[0].name).toBe('forecast');
    expect(component.message).toContain('12/2026');
    expect(component.message).toContain('não extrapola CDI');
  });

  it('preserva modelo instalado ao cancelar o seletor', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    component.modelInstalled = true;
    component.model = { selectModel: async () => { throw { code: 'CANCELLED' }; }, status: async () => ({ installed: true }) } as any;
    await component.importModel();
    expect(component.modelInstalled).toBeTrue();
    expect(component.messages.length).toBe(0);
  });
  it('exibe progresso acessível e cancelamento no tema escuro', async () => {
    await TestBed.configureTestingModule({ imports: [CommonModule, FormsModule], declarations: [BudgetAssistantComponent],
      providers: [{ provide: BudgetAssistantService, useValue: {} }, { provide: Router, useValue: {} },
        { provide: AssistantTools, useValue: {} }, { provide: AssistantContext, useValue: null }], schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
    const fixture = TestBed.createComponent(BudgetAssistantComponent);
    document.body.classList.add('dark-theme');
    try {
      fixture.componentInstance.open = true; fixture.componentInstance.page = 'setup';
      fixture.componentInstance.downloading = true; fixture.componentInstance.downloadPercent = 50;
      fixture.componentInstance.downloadBytes = 1291542528; fixture.detectChanges();
      const progress = fixture.nativeElement.querySelector('[role=progressbar]') as HTMLElement;
      const cancel = fixture.nativeElement.querySelector('.secondary-outline') as HTMLButtonElement;
      expect(progress.getAttribute('aria-valuenow')).toBe('50');
      expect(progress.getAttribute('aria-valuetext')).toContain('de');
      expect(getComputedStyle(cancel).minHeight).toBe('44px');
      expect(getComputedStyle(cancel).borderRadius).toBe('22px');
      spyOn(fixture.componentInstance, 'cancelDownload'); cancel.click();
      expect(fixture.componentInstance.cancelDownload).toHaveBeenCalled();
    } finally { document.body.classList.remove('dark-theme'); fixture.destroy(); TestBed.resetTestingModule(); }
  });
  it('valida edição e exclusão e exige confirmação separada para desfazer', async () => {
    const action = { action: 'propose_record', kind: 'expense', operation: 'update', id: 3, description: 'Exemplo', amount: 12 } as const;
    expect(parseAction(JSON.stringify(action), 'idle', []).action).toBe('propose_record');
    expect(() => parseAction(JSON.stringify({ ...action, amount: -1 }), 'idle', [])).toThrow();
    expect(() => parseAction(JSON.stringify({ ...action, operation: 'delete' }), 'idle', [])).toThrow();
    const tools = { previewRecord: jasmine.createSpy().and.resolveTo({ token: 'preview', state: {} }),
      confirmRecord: jasmine.createSpy().and.resolveTo({ undoToken: 'undo' }), undoRecord: jasmine.createSpy().and.resolveTo() };
    const component = new BudgetAssistantComponent({} as any, {} as any, tools as any);
    component.toolsEnabled = true; component.recordProposal = action;
    await component.previewRecord();
    expect(tools.confirmRecord).not.toHaveBeenCalled();
    await component.confirmRecord();
    await component.confirmUndo();
    expect(tools.undoRecord).not.toHaveBeenCalled();
    component.undoRequested = true;
    await component.confirmUndo();
    expect(tools.undoRecord).toHaveBeenCalledOnceWith('undo');
  });

  it('limita o resumo agregado local', () => {
    expect(insightSummary([{ kind: 'summary', text: 'x'.repeat(2500) }]).length).toBe(2000);
  });
  it('limita a navegação e inclui referência e registro no destino', () => {
    const action = parseAction('{"action":"navigate","destination":"budget","reference":"202701","recordType":"expense","recordId":42}', 'idle', []);
    if (action.action !== 'navigate') throw new Error('Ação inesperada');
    expect(navigationQuery(action)).toEqual({ reference: '202701', focusType: 'expense', focusId: '42' });
    expect(() => parseNavigation({ action: 'navigate', destination: 'https://example.com' })).toThrow();
    expect(() => parseNavigation({ action: 'navigate', destination: 'cards', recordId: 3, recordType: 'expense' })).toThrow();
    expect(() => parseNavigation({ action: 'navigate', destination: 'budget', reference: '202713' })).toThrow();
  });

  it('normaliza nomes para sugestões sem remover identificadores significativos', () => {
    expect(normalizeMerchant('  Loja  Árvore  12 ')).toBe('loja arvore 12');
    expect(normalizeMerchant('Loja 12')).not.toBe(normalizeMerchant('Loja 13'));
  });

  it('exige ocorrência e cartão físico reais na conciliação', () => {
    const transaction = { purchaseDate: '2026-12-12', lastFourDigits: '1234', description: 'Loja teste', installment: '01/03', amountBrl: 15 };
    const request = reconciliationRequest(2, '202701', 3, 4, 1, transaction)!;
    expect(request.reference).toBe('202701');
    expect(request.purchaseDate).toBe('2026-12-12');
    expect(request.occurrence).toBe(1);
    expect(reconciliationRequest(2, '202701', 3, 4, undefined, transaction)).toBeUndefined();
    expect(reconciliationRequest(2, '202701', 3, undefined, 0, transaction)).toBeUndefined();
    expect(reconciliationRequest(2, '202701', 3, 4, 0, { ...transaction, purchaseDate: '2026-02-30' })).toBeUndefined();
  });

  it('faz prévia antes de confirmar e invalida uma associação alterada', async () => {
    const component = Object.create(CardStatementReconciliationComponent.prototype) as any;
    const row = { transaction: { purchaseDate: '2026-12-12', lastFourDigits: '1234', description: 'Loja teste', installment: '', amountBrl: 15 },
      posting: { id: 3 }, physicalCardId: 4, transactionOccurrence: 0, transactionKey: 'test', status: 'matched' };
    component.data = { cardId: 2, reference: '202701' }; component.rows = [row]; component.pendingMatches = {};
    component.normalizedInstallment = (value: string) => value;
    component.persistReconciliationMatch = jasmine.createSpy();
    component.assistantTools = { previewReconciliation: jasmine.createSpy().and.resolveTo({ token: 'test-token', state: {} }),
      confirmReconciliation: jasmine.createSpy().and.resolveTo() };
    await component.previewAiReview(row);
    expect(component.assistantTools.confirmReconciliation).not.toHaveBeenCalled();
    row.posting.id = 5;
    await component.confirmAiReview();
    expect(component.assistantTools.confirmReconciliation).not.toHaveBeenCalled();
    await component.previewAiReview(row);
    await component.confirmAiReview();
    expect(component.assistantTools.confirmReconciliation).toHaveBeenCalledOnceWith('test-token');
    expect(component.persistReconciliationMatch).toHaveBeenCalled();
  });

  it('só sinaliza gastos atípicos com histórico suficiente da mesma categoria', () => {
    const history = [10, 11, 12, 13, 14].map(toPay => ({ categoryId: 1, toPay }));
    expect(unusualExpenses([{ categoryId: 1, toPay: 35 }], history)).toEqual([]);
    expect(unusualExpenses([{ categoryId: 1, toPay: 50 }], history).length).toBe(1);
    expect(unusualExpenses([{ categoryId: 2, toPay: 500 }], history)).toEqual([]);
    expect(unusualExpenses([{ categoryId: 1, toPay: 500 }], history.slice(1))).toEqual([]);
  });
});
