import { PurchaseReview } from './purchase-review';
import { BudgetAssistantComponent } from './budget-assistant.component';
import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { buildInsights } from './insights';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { BudgetAssistantService } from './purchase-review';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { makePrompt, parseAction } from './local-model';
import { parseDrafts, possibleDuplicate, imagePrompt } from './image-drafts';
import { monthReference, projectMonths } from './projection';
import { BUTTON_SIZE, DOCK_VISIBLE, clampPoint, normalizePoint, restorePoint } from './floating-position';
import { AssistantTools } from './assistant-tools';
import { AssistantContext } from './assistant-context';
import { modelDownloadMessage } from './download-errors';

describe('Assistente Budget', () => {
  it('mostra causas de download sem expor detalhes de rede', () => {
    expect(modelDownloadMessage({ code: 'WIFI_REQUIRED' })).toContain('Wi-Fi');
    expect(modelDownloadMessage({ code: 'NO_SPACE' })).toContain('Espaço');
    expect(modelDownloadMessage({ code: 'HTTP_403', message: 'secret' })).toContain('403');
    expect(modelDownloadMessage({ code: 'HASH_MISMATCH' })).toContain('verificação');
    expect(modelDownloadMessage({ code: 'UNIMPLEMENTED' })).toContain('Android');
    expect(modelDownloadMessage({ message: 'secret' })).not.toContain('secret');
  });

  it('valida movimentos e rejeita contas iguais e datas inválidas', () => {
    const movement = { action: 'propose_movement', kind: 'transfer', accountId: 1, targetAccountId: 2,
      recordId: null, amount: 10, date: '2026-12-01', reference: '202612' };
    expect(parseAction(JSON.stringify(movement), 'idle', []).action).toBe('propose_movement');
    expect(() => parseAction(JSON.stringify({ ...movement, targetAccountId: 1 }), 'idle', [])).toThrow();
    expect(() => parseAction(JSON.stringify({ ...movement, date: '2026-02-30' }), 'idle', [])).toThrow();
  });
  const categories = [{ id: 1, name: 'Alimentação' }, { id: 2, name: 'Transporte' }];
  const purchases = [
    { key: 'a', description: 'Loja A', amount: 12, date: new Date(), cardId: 7, cardName: 'Cartão A', categoryId: 1 },
    { key: 'b', description: 'Loja B', amount: 23, date: new Date(), cardId: 8, cardName: 'Cartão B' },
    { key: 'c', description: 'Loja C', amount: 34, date: new Date() }
  ];

  it('roteia comandos e exige categoria válida e confirmação explícita', () => {
    const review = new PurchaseReview();
    review.start([...purchases, purchases[0]], categories);
    expect(review.items.length).toBe(2);
    expect(review.next?.key).toBe('b');
    expect(review.confirm(true)).toBeFalse();
    review.choose(99);
    expect(review.state).toBe('categorizing');
    review.choose(2);
    expect(review.state).toBe('review');
    expect(review.confirm(false)).toBeFalse();
    expect(review.confirm(true)).toBeTrue();
    expect(review.confirm(true)).toBeFalse();
  });

  it('permite pular e cancelar sem gravar', () => {
    const review = new PurchaseReview();
    review.start(purchases, categories);
    review.skip();
    expect(review.items.map(i => i.key)).toEqual(['a']);
    review.cancel();
    expect(review.confirm(true)).toBeFalse();
  });

  it('contabiliza falhas parciais sem repetir itens', async () => {
    const open = jasmine.createSpy().and.callFake((key: string, category: number, done: (ok: boolean) => void) => done(key === 'a'));
    const service = { bridge: { snapshot: () => ({ purchases, categories }), open } };
    const component = new BudgetAssistantComponent(service as any, {} as any);
    await component.startReview();
    component.choose(2);
    component.confirm();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(open.calls.count()).toBe(2);
    expect(component.message).toContain('Concluídas: 1');
    expect(component.message).toContain('Não concluídas: 1');
    expect(component.busy).toBeFalse();
  });

  it('abre o painel e inicia a revisão pelo formulário', async () => {
    const service = { bridge: { snapshot: () => ({ purchases, categories }), open: jasmine.createSpy() } };
    await TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule],
      declarations: [BudgetAssistantComponent],
      providers: [{ provide: BudgetAssistantService, useValue: service }, { provide: Router, useValue: {} },
        { provide: AssistantTools, useValue: {} }, { provide: AssistantContext, useValue: null }],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
    const fixture = TestBed.createComponent(BudgetAssistantComponent);
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.assistant-fab') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.componentInstance.startReview();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section').textContent).toContain('Loja B');
    expect(service.bridge.open).not.toHaveBeenCalled();
    await fixture.componentInstance.toggle();
    const fab = fixture.nativeElement.querySelector('.assistant-fab') as HTMLButtonElement;
    spyOn(fab, 'setPointerCapture');
    for (const pointerType of ['touch', 'mouse']) {
      fab.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType, isPrimary: true, button: 0, clientX: 100, clientY: 100 }));
      fab.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType, isPrimary: true, clientX: 140, clientY: 140 }));
      fab.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType, isPrimary: true }));
      fab.dispatchEvent(new MouseEvent('click', { detail: 1 }));
      expect(fixture.componentInstance.open).toBeFalse();
    }
    fab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    fab.dispatchEvent(new MouseEvent('click', { detail: 0 }));
    expect(fixture.componentInstance.open).toBeTrue();
    fixture.destroy();
  });

  it('anima as fatias e estrelas renderizadas sem mover o alvo de toque', async () => {
    await TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule],
      declarations: [BudgetAssistantComponent],
      providers: [{ provide: BudgetAssistantService, useValue: {} }, { provide: Router, useValue: {} },
        { provide: AssistantTools, useValue: {} }, { provide: AssistantContext, useValue: null }],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
    const fixture = TestBed.createComponent(BudgetAssistantComponent);
    fixture.detectChanges();
    const button: HTMLElement = fixture.nativeElement.querySelector('.assistant-fab');
    const slice: SVGElement = button.querySelector('.slice-red')!;
    const stars: SVGElement = button.querySelector('.stars')!;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      expect(getComputedStyle(slice).animationName).toBe('none');
    } else {
      const animation = slice.getAnimations()[0];
      const glow = stars.getAnimations()[0];
      expect(animation).toBeTruthy();
      expect(glow).toBeTruthy();
      expect(getComputedStyle(slice).animationPlayState).toBe('running');
      fixture.componentInstance.visible = false;
      fixture.detectChanges();
      expect(getComputedStyle(slice).animationPlayState).toBe('paused');
      fixture.componentInstance.visible = true;
      fixture.detectChanges();
      animation.pause(); glow.pause();
      animation.currentTime = 0; glow.currentTime = 0;
      const before = getComputedStyle(slice).transform;
      const starBefore = getComputedStyle(stars).transform;
      const targetBefore = button.getBoundingClientRect();
      animation.currentTime = 1000; glow.currentTime = 1000;
      expect(getComputedStyle(slice).transform).not.toBe(before);
      expect(getComputedStyle(stars).transform).not.toBe(starBefore);
      expect(button.getBoundingClientRect().x).toBe(targetBefore.x);
      expect(button.getBoundingClientRect().y).toBe(targetBefore.y);
    }
    fixture.destroy();
  });

  it('mantém o botão acessível após redimensionar e normaliza a posição', () => {
    const bounds = { left: 12, top: 24, width: 400, height: 700 };
    const point = clampPoint({ x: 9999, y: -50 }, bounds);
    expect(point).toEqual({ x: 340, y: 24 });
    const stored = normalizePoint(point, bounds);
    expect(restorePoint(stored, { left: 8, top: 12, width: 300, height: 250 })).toEqual({ x: 236, y: 12 });
  });

  it('mantém área de toque no encaixe e respeita limites de telas pequenas', () => {
    const component = new BudgetAssistantComponent({} as any, {} as any) as any;
    const bounds = { left: 12, top: 24, width: 160, height: 200 };
    component.bounds = bounds;
    component.anchor = 'left'; component.applyAnchor();
    expect(component.left + BUTTON_SIZE - bounds.left).toBe(DOCK_VISIBLE);
    component.anchor = 'right'; component.applyAnchor();
    expect(bounds.left + bounds.width - component.left).toBe(DOCK_VISIBLE);
    expect(clampPoint({ x: 999, y: 999 }, bounds)).toEqual({ x: 100, y: 152 });
    expect(restorePoint({ x: 1, y: 1 }, bounds)).toEqual({ x: 100, y: 152 });
    component.ngOnDestroy();
  });

  it('recolhe na borda, revela no primeiro toque e abre no segundo', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    const target = { setPointerCapture: () => {} };
    const pointer = (x: number, y: number) => ({ isPrimary: true, button: 0, pointerId: 1,
      clientX: x, clientY: y, currentTarget: target } as any);
    component.left = 80; component.top = 100;
    component.pointerStart(pointer(80, 100));
    component.pointerMove(pointer(0, 100));
    component.pointerEnd(pointer(0, 100));
    expect(component.anchor).toBe('left');
    component.fabClick(new MouseEvent('click', { detail: 1 }));
    expect(component.open).toBeFalse();
    component.pointerStart(pointer(15, 100)); component.pointerEnd(pointer(15, 100));
    component.fabClick(new MouseEvent('click', { detail: 1 }));
    expect(component.anchor).toBeNull();
    expect(component.open).toBeFalse();
    component.pointerStart(pointer(30, 100)); component.pointerEnd(pointer(30, 100));
    component.fabClick(new MouseEvent('click', { detail: 1 }));
    expect(component.open).toBeTrue();
    component.ngOnDestroy();
  });

  it('valida ações locais e impede confirmação pelo modelo', () => {
    expect(parseAction('{"action":"propose_adjustment","kind":"expense","id":3,"delta":1.25}', 'idle', categories))
      .toEqual({ action: 'propose_adjustment', kind: 'expense', id: 3, delta: 1.25 });
    expect(() => parseAction('{"action":"propose_adjustment","kind":"expense","id":3,"delta":0.001}', 'idle', categories)).toThrow();
    expect(parseAction('{"action":"review_purchases"}', 'idle', categories).action).toBe('review_purchases');
    expect(parseAction('{"action":"choose_category","categoryId":2}', 'categorizing', categories))
      .toEqual({ action: 'choose_category', categoryId: 2 });
    expect(() => parseAction('{"action":"choose_category","categoryId":999}', 'categorizing', categories)).toThrow();
    expect(() => parseAction('{"action":"confirm"}', 'review', categories)).toThrow();
    expect(() => parseAction('texto livre', 'idle', categories)).toThrow();
    expect(JSON.parse(makePrompt('pague minhas compras', 'categorizing', categories)).categories.length).toBe(2);
  });

  it('usa inferência para linguagem livre e não roteia sem modelo', async () => {
    const service = { bridge: { snapshot: () => ({ purchases, categories }), open: jasmine.createSpy() } };
    const component = new BudgetAssistantComponent(service as any, {} as any);
    const generate = jasmine.createSpy().and.returnValues(
      Promise.resolve({ text: '{"intent":"review_purchases"}' }),
      Promise.resolve({ text: '{"action":"review_purchases"}' }));
    component.model = { generate } as any;
    await component.send('Pode acertar aquelas compras que chegaram?');
    expect(generate).not.toHaveBeenCalled();
    component.modelInstalled = true;
    await component.send('Pode acertar aquelas compras que chegaram?');
    expect(generate).toHaveBeenCalled();
    expect(component.review.state).toBe('categorizing');
    expect(service.bridge.open).not.toHaveBeenCalled();
  });

  it('valida propostas de imagem sem inventar vínculos ou datas', () => {
    const catalog = { cards: [{ id: 7, name: 'Cartão teste' }], accounts: [], categories };
    const drafts = parseDrafts(JSON.stringify({ drafts: [
      { type: 'card_purchase', date: '2026-02-31', description: 'Loja teste', amount: 12.5, cardId: 99, ambiguity: 'Data ilegível' },
      { type: 'yield', date: '2026-02-12', description: 'Rendimento', gross: 5.96, net: 4.66 },
      { type: 'expense', date: '2026-02-12', description: 'Loja teste', amount: 12.5, cardId: 7 }
    ] }), catalog);
    expect(drafts[0].date).toBe('');
    expect(drafts[0].cardId).toBeNull();
    expect(drafts[1].gross).toBe(5.96);
    expect(possibleDuplicate(drafts[2], [{ description: 'Loja teste', amount: 12.5, date: '2026-02-12T12:00:00' }])).toBeTrue();
    expect(imagePrompt('Recibo sintético', catalog)).toContain('Não invente');
    expect(() => parseDrafts('{"drafts":"inválido"}', catalog)).toThrow();
  });

  it('limita ferramentas e exige consentimento antes de consultar', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    const generate = jasmine.createSpy().and.resolveTo({ text: '{"action":"tool","name":"tools"}' });
    component.model = { generate } as any;
    component.modelInstalled = true;
    await component.send('Investigue o cálculo');
    expect(component.message).toContain('Não foi possível');
    expect(component.evidence.length).toBe(0);
    expect(() => parseAction('{"action":"tool","name":"delete"}', 'idle', categories)).toThrow();
    expect(() => parseAction('{"action":"tool","name":"query","sql":"DELETE","parameters":{"bad":1}}', 'idle', categories)).toThrow();
  });

  it('exige prévia e confirmação para criar uma proposta de imagem', async () => {
    const previewEntry = jasmine.createSpy().and.resolveTo({ token: 'synthetic', category: 'Teste', account: null });
    const confirmEntry = jasmine.createSpy().and.resolveTo();
    const component = new BudgetAssistantComponent({} as any, {} as any, { previewEntry, confirmEntry } as any);
    component.toolsEnabled = true;
    component.prepareDraft({ type: 'expense', date: '2026-01-12', description: 'Teste', amount: 12.5,
      gross: null, net: null, installments: 1, cardId: null, accountId: null, categoryId: 1, ambiguity: '' });
    await component.confirmEntry();
    expect(confirmEntry).not.toHaveBeenCalled();
    await component.previewEntry();
    expect(previewEntry).toHaveBeenCalled();
    expect(confirmEntry).not.toHaveBeenCalled();
    await component.confirmEntry();
    expect(confirmEntry).toHaveBeenCalledOnceWith('synthetic');
    await component.confirmEntry();
    expect(confirmEntry).toHaveBeenCalledTimes(1);
  });

  it('gera alertas locais sem usar rendimentos para cobrir déficit', () => {
    const totals = { myIncomesWithoutYields: 90, myExpenses: 100, myYields: 50 } as any;
    const alerts = buildInsights('2026-12-01', '2026-12-08', [
      { dueDate: '2026-12-04T12:00:00', remaining: 10 },
      { dueDate: '2026-12-10T12:00:00', remaining: 10 }
    ], totals);
    expect(alerts.map(x => x.kind)).toEqual(['due', 'margin', 'summary']);
    expect(alerts[0].text).toContain('1 conta');
  });

  it('projeta parcelas em centavos e mantém rendimentos separados', () => {
    const total = { myIncomesWithoutYields: 100, myExpenses: 90, myYields: 5 } as any;
    const months = projectMonths('202612', [total, total, total], 0, 10, 3);
    expect(monthReference('202612', 1)).toBe('202701');
    expect(months.map(m => m.scenario)).toEqual([3.34, 3.33, 3.33]);
    expect(months[2].balanceWithoutYield).toBe(20);
    expect(months[2].balanceWithYield).toBe(35);
    expect(() => projectMonths('202613', [total], 0)).toThrow();
  });
});
