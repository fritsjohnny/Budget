import { Component, HostBinding, AfterViewInit, AfterViewChecked, ElementRef, ViewChild, OnDestroy, Optional } from '@angular/core';
import { NavigationStart, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { BudgetAssistantService, PurchaseReview } from './purchase-review';
import { LocalVoice, LocalVoiceInfo, offlinePortugueseVoices, SpeechSession } from './local-voice';
import { NeuralVoice } from './neural-voice';
import { AssistantAction, LocalModel, parseAction } from './local-model';
import { agentPrompt } from './agent-prompt';
import { AssistantTools, technicalReport, ToolEvidence, makeToolEvidence } from './assistant-tools';
import appVersion from '../../assets/app-version.json';
import { BudgetImage, DraftCatalog, ImageDraft, imagePrompt, parseDrafts, possibleDuplicate } from './image-drafts';
import { AssistantContext } from './assistant-context';
import { ProjectionMonth, projectMonths } from './projection';
import { Bounds, Point, BUTTON_SIZE, DOCK_VISIBLE, clampPoint, normalizePoint, restorePoint } from './floating-position';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { PluginListenerHandle } from '@capacitor/core';
import { LocalInsight } from './insights';
import { modelDownloadMessage } from './download-errors';
import { NavigationProposal, navigationQuery } from './navigation';
import { ScheduledLocalInsights } from './scheduled-insights';
import { compactToolResult, intentAllows, intentPrompt, matchesReadTarget, parseIntent } from './agent-intent';
import { formatForecast } from './forecast-reader';
import { explicitReferences, referenceMatchesRequest } from './explicit-reference';
import { CatalogModelStatus, MODEL_CATALOG, catalogBytes, catalogModel, catalogSource } from './model-catalog';

@Component({
  selector: 'app-budget-assistant',
  templateUrl: './budget-assistant.component.html',
  styleUrls: ['./budget-assistant.component.scss']
})
export class BudgetAssistantComponent implements AfterViewInit, AfterViewChecked, OnDestroy {
  @ViewChild('conversation') private conversation?: ElementRef<HTMLElement>;
  private scrollPending = false;
  page: 'chat' | 'settings' | 'actions' | 'attachments' | 'setup' | 'models' | 'history' | 'alerts' = 'chat';
  readonly native = Capacitor.isNativePlatform();
  modelConsent = false;
  downloading = false;
  downloadPercent = 0;
  downloadBytes = 0;
  readonly modelCatalog = MODEL_CATALOG;
  readonly catalogSource = catalogSource;
  selectedModelId = 'gemma4-e4b';
  activeModelId: string | null = null;
  catalogStatuses: CatalogModelStatus[] = [];
  downloadPhase = '';
  modelActionBusy = false;
  modelManagerError = '';
  pendingModelAction?: { type: 'delete' | 'deactivate'; id: string };
  get selectedModel() { return catalogModel(this.selectedModelId)!; }
  get modelBytes(): number { return catalogBytes(this.selectedModel); }
  get selectedInstalled(): boolean {
    return this.catalogStatuses.some(s => s.id === this.selectedModelId && s.installed);
  }
  cancellingDownload = false;
  downloadError = '';
  messages: { id: string; role: 'user' | 'assistant'; text: string; at: string; durationMs?: number }[] = [];
  private turnStarted?: number;
  private messageSequence = 0;
  private chatWrites: Promise<void> = Promise.resolve();
  readingText?: string;
  localDay(at: string): string { return new Date(at).toLocaleDateString('pt-BR'); }
  responseSeconds(ms: number): string { return (ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' s'; }
  private currentMessage = 'Como posso ajudar?';
  get message(): string { return this.currentMessage; }
  set message(text: string) {
    this.currentMessage = text;
    if (text) this.addMessage('assistant', text);
  }
  private addMessage(role: 'user' | 'assistant', text: string): void {
    const at = new Date().toISOString();
    const durationMs = role === 'assistant' && this.turnStarted != null ? Math.max(0, performance.now() - this.turnStarted) : undefined;
    this.messages = [...this.messages, { id: at + '-' + (++this.messageSequence), role, text, at, durationMs }].slice(-50);
    if (this.contextReady && this.context) {
      const snapshot = this.messages.slice();
      const owner = this.context.ownerId();
      this.chatWrites = this.chatWrites.then(async () => this.context!.writeChat(snapshot, await owner)).catch(() => {});
    }
    this.scrollPending = true;
  }
  ngAfterViewChecked(): void {
    if (this.scrollPending && this.conversation) {
      this.conversation.nativeElement.scrollTop = this.conversation.nativeElement.scrollHeight;
      this.scrollPending = false;
    }
  }
  @HostBinding('class.placed') placed = false;
  left = 0;
  top = 0;
  panelLeft = 0;
  panelTop = 0;
  panelWidth = 360;
  panelHeight = 400;
  private normalized: Point = { x: 1, y: 1 };
  anchor: 'left' | 'right' | null = null;
  @HostBinding('class.revealing') revealing = false;
  menuOpen = false;
  visible = !document.hidden;
  @HostBinding('class.motion-paused') get motionPaused(): boolean { return !this.visible; }
  private readonly visibilityChanged = () => { this.visible = !document.hidden; if (this.visible) void this.checkScheduledInsights(); };
  private insightTimer?: ReturnType<typeof setInterval>;
  private appStateListener?: PluginListenerHandle;
  private routeListener?: Subscription;
  private contextReady = false;
  private contextLoading?: Promise<void>;
  private inferenceActive = false;
  private resetPending = false;
  private insightLoading = false;
  private revealTimer?: ReturnType<typeof setTimeout>;
  private bounds: Bounds = { left: 12, top: 12, width: 320, height: 560 };
  private drag?: { id: number; x: number; y: number; start: Point; moved: boolean; anchor: 'left' | 'right' | null };
  private suppressClick = false;
  private safeProbe?: HTMLElement;
  private destroyed = false;
  @HostBinding('style.left.px') get hostLeft(): number | null { return this.placed ? this.left : null; }
  @HostBinding('style.top.px') get hostTop(): number | null { return this.placed ? this.top : null; }
  private readonly resize = () => this.updateBounds();
  open = false;
  voice = false;
  listening = false;
  readonly speech = new SpeechSession();
  voiceOptions: LocalVoiceInfo[] = [];
  selectedVoice = '';
  voiceSettingsMessage = '';
  voiceSettingsLoading = false;
  voiceSettingsLoaded = false;
  private speechListener?: PluginListenerHandle;
  private neuralListener?: PluginListenerHandle;
  neuralInstalled = false;
  neuralEnabled = false;
  neuralBusy = false;
  neuralConsent = false;
  settingsStatus = '';
  async loadNeuralStatus(): Promise<void> {
    if (!this.native) return;
    try {
      const status = await NeuralVoice.status();
      this.neuralInstalled = status.installed;
      this.neuralEnabled = status.installed && localStorage.getItem('budget_ai_neural_voice') === 'true';
    } catch { this.neuralInstalled = false; this.neuralEnabled = false; }
  }
  async installNeural(): Promise<void> {
    if (!this.neuralConsent || this.neuralBusy) return;
    this.neuralBusy = true;
    try {
      await NeuralVoice.install({ consent: true });
      await this.loadNeuralStatus();
      this.voiceSettingsLoaded = false;
    } catch { this.voiceSettingsMessage = 'Não foi possível instalar a voz neural.'; }
    finally { this.neuralBusy = false; this.neuralConsent = false; }
  }
  async cancelNeural(): Promise<void> {
    try { await NeuralVoice.cancelInstall(); } catch { this.voiceSettingsMessage = 'Não foi possível cancelar o download.'; }
  }
  async useNeural(enabled: boolean): Promise<void> {
    if (this.speech.current) await this.stopSpeech();
    this.neuralEnabled = enabled && this.neuralInstalled;
    localStorage.setItem('budget_ai_neural_voice', String(this.neuralEnabled));
    await this.loadVoices();
  }
  async removeNeural(): Promise<void> {
    if (!window.confirm('Remover o pacote de voz neural deste aparelho?')) return;
    try {
      await this.stopSpeech(); await NeuralVoice.remove({ confirm: true });
      this.neuralInstalled = false; await this.useNeural(false);
    } catch { this.voiceSettingsMessage = 'Não foi possível remover o pacote.'; }
  }
  private speechSequence = 0;
  input = '';
  review = new PurchaseReview();
  query = '';
  busy = false;
  modelInstalled = false;
  model = LocalModel;
  toolsEnabled = false;
  advancedEnabled = false;
  insightsEnabled = false;
  insights: LocalInsight[] = [];
  cachedInsightSummary?: { summary: string; updatedAt: string };
  private lastInsightAt = 0;
  evidence: ToolEvidence[] = [];
  report = '';
  ocr = '';
  hasImage = false;
  documentNotice = '';
  useVision = false;
  drafts: ImageDraft[] = [];
  catalog: DraftCatalog = { cards: [], accounts: [], categories: [] };
  duplicateMessage = '';
  preferenceText = '';
  projectionReference = '';
  initialBalance = 0;
  simulatedCost = 0;
  installments = 1;
  projection: ProjectionMonth[] = [];
  cashProjection: ProjectionMonth[] = [];
  categoryProposal?: Extract<AssistantAction, { action: 'propose_category' }>;
  recordProposal?: Extract<AssistantAction, { action: 'propose_record' }>;
  recordApproval?: ReturnType<AssistantTools['previewRecord']> extends Promise<infer T> ? T : never;
  undoRecord?: { token: string; kind: 'expense' | 'income' };
  undoRequested = false;
  approval?: { token: string; plan: { operation: string; id: number | null; name: string | null; previousName: string | null } };
  adjustmentProposal?: Extract<AssistantAction, { action: 'propose_adjustment' }>;
  entryProposal?: Extract<AssistantAction, { action: 'propose_entry' }>;
  movementProposal?: Extract<AssistantAction, { action: 'propose_movement' }>;
  navigation?: NavigationProposal;
  movementApproval?: ReturnType<AssistantTools['previewMovement']> extends Promise<infer T> ? T : never;
  entryApproval?: { token: string; category: string | null; account: string | null };
  adjustmentApproval?: {
    token: string; state: { kind: string; id: number; reference: string; description: string | null;
      amount: number; settled: number; linkedId: number | null }; delta: number; newAmount: number;
  };
  private turns = 0;
  private keys: string[] = [];
  private position = 0;
  private successes = 0;
  private failures = 0;
  private manualCategories = new Set<string>();

  constructor(private service: BudgetAssistantService, private router: Router, @Optional() private tools?: AssistantTools,
    @Optional() public context?: AssistantContext) {
    void LocalVoice.available().then(result => this.voice = result.available).catch(() => {});
    if (this.native) {
      void NeuralVoice.addListener('speechState', event => this.speech.event(event)).then(handle => {
        if (this.destroyed) void handle.remove(); else this.neuralListener = handle;
      }).catch(() => {});
      void this.loadNeuralStatus();
      void LocalVoice.addListener('speechState', event => {
        this.speech.event(event);
        if (event.state === 'error') this.voiceSettingsMessage = 'Não foi possível reproduzir a voz local.';
      }).then(handle => {
        if (this.destroyed) void handle.remove();
        else this.speechListener = handle;
      }).catch(() => {});
    }
    void LocalModel.status().then(result => this.modelInstalled = result.installed).catch(() => {});
    if (this.native) void this.refreshCatalog();
  }

  ngAfterViewInit(): void {
    if (typeof window === 'undefined') return;
    try {
      const stored = JSON.parse(localStorage.getItem('budget_ai_position_v1') || 'null');
      if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) {
        this.normalized = { x: Math.max(0, Math.min(1, stored.x)), y: Math.max(0, Math.min(1, stored.y)) };
        this.anchor = stored.anchor === 'left' || stored.anchor === 'right' ? stored.anchor : null;
      }
    } catch {}
    this.safeProbe = document.createElement('div');
    this.safeProbe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
    document.body.appendChild(this.safeProbe);
    Promise.resolve().then(() => { if (!this.destroyed) this.updateBounds(); });
    window.addEventListener('resize', this.resize);
    document.addEventListener('visibilitychange', this.visibilityChanged);
    if (this.context) {
      this.contextLoading = this.context.load();
      void this.contextLoading.then(async () => {
        const saved = await this.context?.readChat();
        if (Array.isArray(saved) && !this.messages.length) this.messages = saved.filter(m => m && typeof m.id === 'string' &&
          typeof m.text === 'string' && typeof m.at === 'string' && Number.isFinite(Date.parse(m.at)) &&
          (m.role === 'user' || m.role === 'assistant')).slice(-50);
        this.contextReady = true;
        this.toolsEnabled = this.context?.apiReadEnabled === true;
        if (this.context?.insightsEnabled) {
          this.insightsEnabled = true;
          const cached = await ScheduledLocalInsights.read(await this.context.ownerId());
          if (cached && !this.destroyed) this.cachedInsightSummary = cached;
        }
        await this.consumeInsightOpen();
        await this.checkScheduledInsights();
      });
      this.insightTimer = setInterval(() => void this.checkScheduledInsights(), 15 * 60 * 1000);
    }
    if (this.native) {
      this.routeListener = this.router.events?.subscribe(event => {
        if (event instanceof NavigationStart && /^\/?login(?:[?#/]|$)/.test(event.url)) {
          this.messages = [];
          this.toolsEnabled = false;
          this.open = false;
          void ScheduledLocalInsights.configure(false).catch(() => {});
          this.requestModelReset();
        }
      });
      void App.addListener('appStateChange', state => {
        if (state.isActive) void this.consumeInsightOpen();
      }).then(handle => { if (this.destroyed) void handle.remove(); else this.appStateListener = handle; }).catch(() => {});
    }
    window.visualViewport?.addEventListener('resize', this.resize);
    window.visualViewport?.addEventListener('scroll', this.resize);
  }

  private updateBounds(): void {
    const viewport = window.visualViewport;
    const style = this.safeProbe ? getComputedStyle(this.safeProbe) : undefined;
    const inset = (value?: string) => Math.max(12, parseFloat(value || '0') || 0);
    const l = inset(style?.paddingLeft), r = inset(style?.paddingRight);
    const t = inset(style?.paddingTop), b = inset(style?.paddingBottom);
    const mobile = (viewport?.width ?? window.innerWidth) <= 600;
    this.bounds = {
      left: (viewport?.offsetLeft ?? 0) + l, top: (viewport?.offsetTop ?? 0) + t,
      width: Math.max(BUTTON_SIZE, (viewport?.width ?? window.innerWidth) - l - r),
      height: Math.max(BUTTON_SIZE, (viewport?.height ?? window.innerHeight) - t - b - (mobile ? 72 : 0))
    };
    this.place(restorePoint(this.normalized, this.bounds));
    this.applyAnchor();
    this.placed = true;
  }

  private place(point: Point): void {
    const p = clampPoint(point, this.bounds);
    this.left = p.x; this.top = p.y;
    if ((window.visualViewport?.width ?? window.innerWidth) <= 600) {
      this.panelWidth = this.bounds.width;
      this.panelHeight = Math.min(680, this.bounds.height * 0.94);
      this.panelLeft = this.bounds.left;
      this.panelTop = this.bounds.top + this.bounds.height - this.panelHeight;
      return;
    }
    this.panelWidth = Math.min(360, this.bounds.width);
    this.panelHeight = Math.min(600, this.bounds.height * 0.75);
    this.panelLeft = Math.max(this.bounds.left, Math.min(p.x + BUTTON_SIZE - this.panelWidth,
      this.bounds.left + this.bounds.width - this.panelWidth));
    const above = p.y - this.bounds.top >= this.panelHeight + 8;
    const desiredTop = above ? p.y - this.panelHeight - 8 : p.y + BUTTON_SIZE + 8;
    this.panelTop = Math.max(this.bounds.top, Math.min(desiredTop, this.bounds.top + this.bounds.height - this.panelHeight));
  }

  pointerStart(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) return;
    this.suppressClick = false;
    this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: { x: this.left, y: this.top }, moved: false, anchor: this.anchor };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  pointerMove(event: PointerEvent): void {
    if (!this.drag || event.pointerId !== this.drag.id) return;
    const dx = event.clientX - this.drag.x, dy = event.clientY - this.drag.y;
    if (!this.drag.moved && Math.hypot(dx, dy) < 8) return;
    this.drag.moved = true;
    this.anchor = null;
    this.place({ x: this.drag.start.x + dx, y: this.drag.start.y + dy });
  }

  pointerEnd(event: PointerEvent, cancelled = false): void {
    if (!this.drag || event.pointerId !== this.drag.id) return;
    if (cancelled) { this.anchor = this.drag.anchor; this.place(restorePoint(this.normalized, this.bounds)); this.applyAnchor(); }
    else if (this.drag.moved) {
      this.suppressClick = true;
      if (this.left <= this.bounds.left + 20) this.anchor = 'left';
      else if (this.left >= this.bounds.left + this.bounds.width - BUTTON_SIZE - 20) this.anchor = 'right';
      this.persistPosition();
      this.applyAnchor();
    }
    this.drag = undefined;
  }

  private persistPosition(): void {
    this.normalized = normalizePoint({ x: this.left, y: this.top }, this.bounds);
    try { localStorage.setItem('budget_ai_position_v1', JSON.stringify({ ...this.normalized, anchor: this.anchor })); } catch {}
  }

  private applyAnchor(): void {
    if (this.anchor === 'left') this.left = this.bounds.left - (BUTTON_SIZE - DOCK_VISIBLE);
    if (this.anchor === 'right') this.left = this.bounds.left + this.bounds.width - DOCK_VISIBLE;
  }

  private reveal(): void {
    this.anchor = null;
    this.revealing = true;
    this.place(restorePoint(this.normalized, this.bounds));
    this.persistPosition();
    if (this.revealTimer) clearTimeout(this.revealTimer);
    this.revealTimer = setTimeout(() => this.revealing = false, 220);
  }

  backFromPanel(): void {
    if (this.menuOpen) { this.menuOpen = false; return; }
    if (this.page !== 'chat') { this.page = 'chat'; return; }
    void this.toggle();
  }

  fabClick(event: MouseEvent): void {
    if (this.suppressClick && event.detail !== 0) { this.suppressClick = false; event.preventDefault(); return; }
    this.suppressClick = false;
    if (this.anchor) { this.reveal(); return; }
    if (!this.busy) void this.toggle();
  }

  fabKey(event: KeyboardEvent): void {
    const delta: Record<string, Point> = { ArrowLeft: { x: -16, y: 0 }, ArrowRight: { x: 16, y: 0 },
      ArrowUp: { x: 0, y: -16 }, ArrowDown: { x: 0, y: 16 } };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    if (this.anchor) this.reveal();
    this.place({ x: this.left + move.x, y: this.top + move.y });
    this.persistPosition();
  }

  async toggle(): Promise<void> {
    this.open = !this.open;
    if (this.open) {
      if (this.contextLoading) await this.contextLoading;
      if (this.context && !await this.context.ownerId()) {
        this.messages = [];
        this.toolsEnabled = false;
        this.contextLoading = this.context.load();
        await this.contextLoading;
        this.toolsEnabled = this.context.apiReadEnabled;
        const saved = await this.context.readChat();
        if (Array.isArray(saved)) this.messages = saved.filter(m => m && typeof m.id === 'string' &&
          typeof m.text === 'string' && typeof m.at === 'string' && Number.isFinite(Date.parse(m.at)) &&
          (m.role === 'user' || m.role === 'assistant')).slice(-50);
      }
      this.page = 'chat'; this.scrollPending = true;
      this.insightsEnabled = this.context?.insightsEnabled === true;
      if (this.insightsEnabled && Date.now() - this.lastInsightAt > 900000) void this.refreshInsights();
    }
    else {
      this.menuOpen = false;
      this.advancedEnabled = false;
        this.insightsEnabled = false;
      this.approval = undefined;
      this.recordApproval = undefined;
      this.recordProposal = undefined;
      this.undoRecord = undefined; this.undoRequested = false;
      this.categoryProposal = undefined;
      this.adjustmentProposal = undefined;
      this.entryProposal = undefined;
      this.entryApproval = undefined;
      this.adjustmentApproval = undefined;
      this.turns = 0;
      this.clearImage();
      this.requestModelReset();
      void LocalVoice.stop().catch(() => {});
    }
  }

  async refreshInsights(): Promise<void> {
    if (!this.context?.insightsEnabled || !this.tools || this.insightLoading || !this.visible) return;
    this.insightLoading = true;
    try {
      const insights = await this.tools.insights();
      if (!this.context?.insightsEnabled || this.destroyed) return;
      this.insights = insights;
      this.lastInsightAt = Date.now();
      try {
        const owner = await this.context.ownerId();
        if (!owner || !this.context.insightsEnabled) return;
        await ScheduledLocalInsights.configure(true, insights, owner);
        this.cachedInsightSummary = await ScheduledLocalInsights.read(owner);
      } catch { /* Foreground insights remain available without native scheduling. */ }
    } catch { /* Keep the last successful summary; retry at the next scheduled check. */ }
    finally { this.insightLoading = false; }
  }

  private async checkScheduledInsights(): Promise<void> {
    if (!this.destroyed && this.visible && this.context?.insightsEnabled && Date.now() - this.lastInsightAt >= 6 * 60 * 60 * 1000)
      await this.refreshInsights();
  }

  private async consumeInsightOpen(): Promise<void> {
    if (!this.contextReady || !await this.context?.ownerId()) return;
    if (!await ScheduledLocalInsights.consumeOpen() || this.destroyed) return;
    const cached = await ScheduledLocalInsights.read(await this.context?.ownerId());
    if (cached) this.cachedInsightSummary = cached;
    if (!this.open) await this.toggle();
    this.page = 'chat';
    if (!cached && !this.insights.length) this.message = 'Ainda não há um resumo local disponível.';
  }
  async updateInsightConsent(enabled: boolean): Promise<void> {
    this.insightsEnabled = enabled;
    if (this.context) {
      this.context.insightsEnabled = enabled;
      try { await this.context.save(); } catch { this.settingsStatus = 'Não foi possível salvar a preferência de alertas.'; return; }
    }
    try { await ScheduledLocalInsights.configure(enabled, enabled ? this.insights : [], enabled ? await this.context?.ownerId() : undefined); }
    catch (error) {
      const denied = (error as { code?: string })?.code === 'NOTIFICATIONS_DENIED';
      this.settingsStatus = denied ? 'Permissão de notificações negada no Android.' : 'Não foi possível agendar os alertas locais.';
      if (enabled) {
        this.insightsEnabled = false;
        if (this.context) {
          this.context.insightsEnabled = false;
          try { await this.context.save(); } catch { this.settingsStatus += ' Não foi possível salvar a preferência.'; }
        }
      }
      return;
    }
    if (enabled) await this.refreshInsights();
    else { this.insights = []; this.cachedInsightSummary = undefined; }
  }

  async updateApiConsent(enabled: boolean): Promise<void> {
    if (this.contextLoading) await this.contextLoading;
    if (!await this.context?.ownerId()) {
      this.toolsEnabled = false;
      this.settingsStatus = 'Sessão indisponível para salvar a permissão de consultas.';
      return;
    }
    this.toolsEnabled = enabled;
    if (!enabled) this.advancedEnabled = false;
    if (!this.context) { this.toolsEnabled = false; return; }
    this.context.apiReadEnabled = enabled;
    try { await this.context.save(); }
    catch { this.context.apiReadEnabled = false; this.toolsEnabled = false; this.settingsStatus = 'Não foi possível salvar a permissão de consulta.'; }
  }

  async saveMemory(): Promise<void> {
    try { await this.context?.save(); this.settingsStatus = 'Preferências locais salvas.'; }
    catch { this.settingsStatus = 'Não foi possível salvar a memória nesta sessão.'; }
  }

  async addPreference(): Promise<void> {
    try { await this.context?.add('preference', this.preferenceText); this.preferenceText = ''; }
    catch { this.settingsStatus = 'Não foi possível salvar a preferência.'; }
  }

  async removeMemory(id: string): Promise<void> {
    try { await this.context?.remove(id); } catch { this.settingsStatus = 'Não foi possível remover a memória.'; }
  }

  async send(text = this.input): Promise<void> {
    this.input = '';
    if (this.busy || !text.trim()) return;
    this.page = 'chat';
    this.turnStarted = performance.now();
    this.addMessage('user', text.trim());
    if (this.review.state === 'review' && /^(confirmo|confirmar|confirmado)$/i.test(text.trim())) {
      this.confirm();
      return;
    }
    if (!this.modelInstalled) {
      this.message = 'Ative a Budget AI para conversar ou use a revisão manual.';
      return;
    }
    this.busy = true;
    if (this.contextLoading) {
      await this.contextLoading;
      if (!await this.context?.ownerId()) {
        this.busy = false; this.requestModelReset();
        this.message = 'A sessão local não está disponível. Entre novamente para usar o Budget AI.'; return;
      }
    }
    if (this.toolsEnabled && (!this.context?.apiReadEnabled || !await this.context.ownerId())) {
      this.toolsEnabled = false; this.advancedEnabled = false; this.busy = false; this.requestModelReset();
      this.message = 'A sessão mudou. Revise a permissão de consultas à API.'; return;
    }
    this.inferenceActive = true;
    try {
      if (this.turns >= 8) { await this.model.reset(); this.turns = 0; }
      const conversationContext = { budget: this.context?.promptContext(),
        history: this.messages.slice(-5, -1).map(m => ({ role: m.role, text: m.text.slice(0, 160) })) };
      const classified = await this.model.generate({ prompt: intentPrompt(text, this.review.state, conversationContext) });
      if (this.destroyed || this.resetPending) throw new Error('Sessão encerrada');
      this.turns++;
      const decision = parseIntent(classified.text, this.review.state);
      const intent = decision.intent;
      const explicit = explicitReferences(text);
      if (intent === 'budget_read' && decision.reference && explicit.length === 1) decision.reference = explicit[0];
      if (intent === 'budget_read' && decision.reference && !referenceMatchesRequest(text, decision.reference)) {
        this.message = 'Não consegui confirmar a referência solicitada. Informe o mês e o ano.'; return;
      }
      if ((intent === 'budget_read' || intent === 'budget_write') && !this.toolsEnabled) {
        this.message = 'Ative as consultas à API nas configurações para trabalhar com dados do Budget.'; return;
      }
      let toolResult: string | undefined;
      const results: { name: string; result: unknown }[] = [];
      let requestedRead = false;
      let action = parseAction('{"action":"reply","message":"Limite de consultas atingido."}', this.review.state, this.review.categories);
      for (let round = 0; round < 6; round++) {
        const result = await this.model.generate({ prompt: agentPrompt(text, this.review.state, this.review.categories,
          this.review.next?.description, decision, this.toolsEnabled, this.advancedEnabled, toolResult, conversationContext) });
        if (this.destroyed || this.resetPending) throw new Error('Sessão encerrada');
        this.turns++;
        action = parseAction(result.text, this.review.state, this.review.categories);
        if (action.action === 'tool' && ['forecast', 'projection', 'yields', 'budget_records'].includes(action.name) &&
            action.reference && !referenceMatchesRequest(text, action.reference)) {
          toolResult = JSON.stringify({ error: 'Referência divergente. Use uma das referências explícitas do pedido.', references: explicit });
          continue;
        }
        if (!intentAllows(decision, action, this.review.state, requestedRead)) {
          if (round === 5) throw new Error('Ação incompatível com a intenção');
          toolResult = '{"error":"A ação não corresponde à intenção. Consulte os dados necessários ou peça esclarecimento."}';
          continue;
        }
        if (action.action !== 'tool') {
          break;
        }
        if (!this.toolsEnabled || !this.tools || round === 5) throw new Error('Ferramenta indisponível');
        try {
          const response = await this.tools.execute(action, this.advancedEnabled);
          this.evidence.push(makeToolEvidence(action.name, 'ok', action.source, response));
          const parsed = compactToolResult(response);
          if (action.name === 'forecast' && decision.target === 'forecast' && parsed && typeof parsed === 'object' &&
              Array.isArray((parsed as { months?: unknown }).months)) {
            this.message = formatForecast((parsed as { months: Parameters<typeof formatForecast>[0] }).months); return;
          }
          if (['forecast', 'budget_records', 'accounts', 'cards', 'categories', 'yields', 'projection', 'query'].includes(action.name)) requestedRead = true;
          results.push({ name: action.name, result: parsed });
          while (results.length > 1 && JSON.stringify(results).length > 5500) results.shift();
          toolResult = JSON.stringify(results);
        } catch {
          this.evidence.push(makeToolEvidence(action.name, 'failed', action.source));
          this.message = 'A consulta foi recusada ou está indisponível. Confira a conexão e as permissões antes de tentar novamente.';
          return;
        }
        this.evidence = this.evidence.slice(-50);
      }
      if (action.action === 'tool') throw new Error('Limite de ferramentas');
      if (action.action === 'navigate') {
        this.navigation = action;
        this.message = 'Posso abrir a tela solicitada.';
        return;
      }
      if (action.action === 'propose_record') {
        if (!this.toolsEnabled) throw new Error('Ferramentas desabilitadas');
        this.recordApproval = undefined; this.recordProposal = action;
        this.message = 'Revise a operação antes de preparar a prévia.'; return;
      }
      if (action.action === 'propose_entry') {
        if (!this.toolsEnabled) throw new Error('Ferramentas desabilitadas');
        this.entryApproval = undefined;
        this.entryProposal = action;
        this.message = 'Revise a proposta antes de preparar a prévia.';
        return;
      }
      if (action.action === 'propose_movement') {
        if (!this.toolsEnabled) throw new Error('Ferramentas desabilitadas');
        this.movementApproval = undefined;
        this.movementProposal = action;
        this.message = 'Revise a operação. A baixa ocorre somente no Budget.';
        return;
      }
      if (action.action === 'propose_adjustment') {
        if (!this.toolsEnabled) throw new Error('Ferramentas desabilitadas');
        this.adjustmentApproval = undefined;
        this.adjustmentProposal = action;
        this.message = 'Revise o ajuste antes de preparar a prévia.';
        return;
      }
      if (action.action === 'propose_category') {
        if (!this.toolsEnabled) throw new Error('Ferramentas desabilitadas');
        this.approval = undefined;
        this.categoryProposal = action;
        this.message = 'Revise a proposta de categoria antes de preparar a prévia.';
        return;
      }
      if (action.action === 'reply') { this.message = action.message; return; }
      if (action.action === 'choose_category') { this.choose(action.categoryId); this.message = 'Categoria selecionada.'; return; }
      if (action.action === 'skip') { this.skip(); this.message = 'Compra pulada.'; return; }
      if (action.action === 'cancel') { this.review.cancel(); this.message = 'Revisão cancelada.'; return; }
      await this.startReview();
    } catch {
      this.message = 'Não foi possível interpretar o pedido localmente. Use a revisão manual ou tente novamente.';
    } finally {
      this.busy = false; this.turnStarted = undefined; this.finishInference();
    }
  }

  private requestModelReset(): void {
    if (this.inferenceActive) { this.resetPending = true; return; }
    void this.model.reset().catch(() => {});
  }

  private finishInference(): void {
    this.inferenceActive = false;
    if (this.resetPending) { this.resetPending = false; void this.model.reset().catch(() => {}); }
  }

  makeReport(): void { this.report = technicalReport(this.evidence, appVersion.versionName); }

  async previewRecord(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.recordProposal || this.busy) return;
    this.busy = true;
    try { this.recordApproval = await this.tools.previewRecord(this.recordProposal); }
    catch { this.message = 'Prévia recusada. O registro pode ter vínculos ou alterações que exigem revisão manual.'; }
    finally { this.busy = false; }
  }

  async confirmRecord(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.recordApproval || !this.recordProposal || this.busy) return;
    const token = this.recordApproval.token, kind = this.recordProposal.kind;
    this.recordApproval = undefined; this.recordProposal = undefined; this.busy = true;
    try {
      const result = await this.tools.confirmRecord(token);
      this.undoRecord = result.undoToken ? { token: result.undoToken, kind } : undefined;
      this.undoRequested = false;
      this.context?.notifyChange(kind); this.message = 'Operação confirmada no Budget.';
    }
    catch { this.message = 'Operação recusada ou alterada. Confira o registro antes de repetir.'; }
    finally { this.busy = false; }
  }

  async confirmUndo(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.undoRecord || !this.undoRequested || this.busy) return;
    const { token, kind } = this.undoRecord;
    this.undoRecord = undefined; this.undoRequested = false; this.busy = true;
    try { await this.tools.undoRecord(token); this.context?.notifyChange(kind); this.message = 'Alteração desfeita.'; }
    catch { this.message = 'Não foi possível desfazer. Confira o registro no Budget.'; }
    finally { this.busy = false; }
  }

  async openNavigation(): Promise<void> {
    const target = this.navigation;
    if (!target) return;
    const navigated = await this.router.navigate(['/' + target.destination], { queryParams: navigationQuery(target) });
    if (navigated) {
      this.context?.record('navigation_requested');
      this.navigation = undefined;
      await this.toggle();
    } else this.message = 'Não foi possível abrir a tela.';
  }

  async previewMovement(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.movementProposal || this.busy) return;
    this.busy = true;
    try { this.movementApproval = await this.tools.previewMovement(this.movementProposal); }
    catch { this.message = 'Operação recusada. Confira conta, saldo e lançamento.'; }
    finally { this.busy = false; }
  }

  async confirmMovement(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.movementApproval || this.busy) return;
    const token = this.movementApproval.token;
    const kind = this.movementProposal?.kind;
    this.movementApproval = undefined; this.movementProposal = undefined; this.busy = true;
    try {
      await this.tools.confirmMovement(token);
      if (kind === 'expense' || kind === 'income') this.context?.notifyChange(kind);
      this.message = 'Movimentação registrada no Budget.';
    } catch { this.message = 'Operação recusada ou alterada. Confira o extrato antes de repetir.'; }
    finally { this.busy = false; }
  }

  async calculateProjection(): Promise<void> {
    if (!this.tools || this.busy || !this.toolsEnabled) return;
    this.busy = true;
    try {
      const reference = this.projectionReference || this.context?.snapshot()?.selection?.reference || '';
      const count = Math.min(12, Math.max(3, this.installments));
      const totals = await this.tools.projection(reference, count);
      this.projection = projectMonths(reference, totals, this.initialBalance, this.simulatedCost, this.installments);
      this.cashProjection = projectMonths(reference, totals, this.initialBalance, this.simulatedCost, 1);
      this.message = 'Simulação calculada sem alterar lançamentos.';
    } catch { this.message = 'Informe uma referência válida e confira os valores da simulação.'; }
    finally { this.busy = false; }
  }

  prepareDraft(draft: ImageDraft): void {
    if (!this.toolsEnabled || !['expense', 'income'].includes(draft.type) || draft.cardId != null ||
        (draft.installments != null && draft.installments > 1) || !draft.date || !draft.amount) return;
    try {
      const action = parseAction(JSON.stringify({ action: 'propose_entry', kind: draft.type,
        description: draft.description, amount: draft.amount, reference: draft.date.slice(0, 7).replace('-', ''),
        categoryId: draft.type === 'expense' ? draft.categoryId : null, accountId: draft.accountId, dueDate: null }),
        this.review.state, this.review.categories);
      if (action.action === 'propose_entry') { this.entryProposal = action; this.entryApproval = undefined; }
    } catch { this.duplicateMessage = 'Confira data, valor e categoria da proposta.'; }
  }
  async previewEntry(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.entryProposal || this.busy) return;
    this.busy = true;
    try { this.entryApproval = await this.tools.previewEntry(this.entryProposal); }
    catch { this.message = 'Prévia recusada. Confira os dados, permissões e possíveis duplicatas.'; }
    finally { this.busy = false; }
  }
  async confirmEntry(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.entryApproval || this.busy) return;
    const token = this.entryApproval.token;
    const kind = this.entryProposal?.kind;
    this.entryApproval = undefined; this.entryProposal = undefined; this.busy = true;
    try {
      await this.tools.confirmEntry(token);
      if (kind) this.context?.notifyChange(kind);
      this.message = 'Lançamento criado no Budget.';
    }
    catch { this.message = 'Criação recusada ou prévia expirada. Confira antes de tentar novamente.'; }
    finally { this.busy = false; }
  }
  async previewAdjustment(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.adjustmentProposal || this.busy) return;
    this.busy = true;
    try { this.adjustmentApproval = await this.tools.previewAdjustment(this.adjustmentProposal); }
    catch { this.message = 'Ajuste indisponível. Confira o registro e as permissões.'; }
    finally { this.busy = false; }
  }
  async confirmAdjustment(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.adjustmentApproval || this.busy) return;
    const token = this.adjustmentApproval.token;
    const kind = this.adjustmentProposal?.kind;
    this.adjustmentApproval = undefined;
    this.adjustmentProposal = undefined;
    this.busy = true;
    try {
      await this.tools.confirmAdjustment(token);
      if (kind) this.context?.notifyChange(kind);
      this.message = 'Valor ajustado no Budget.';
    }
    catch { this.message = 'Ajuste recusado ou registro alterado. Gere uma nova prévia.'; }
    finally { this.busy = false; }
  }

  async previewCategory(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.categoryProposal || this.busy) return;
    this.busy = true;
    try { this.approval = await this.tools.previewCategory(this.categoryProposal); }
    catch { this.message = 'Prévia indisponível. Escritas podem estar desabilitadas.'; }
    finally { this.busy = false; }
  }

  async confirmCategory(): Promise<void> {
    if (!this.toolsEnabled || !this.tools || !this.approval || this.busy) return;
    const token = this.approval.token;
    this.approval = undefined;
    this.categoryProposal = undefined;
    this.busy = true;
    try { await this.tools.confirmCategory(token); this.context?.notifyChange('category'); this.message = 'Categoria atualizada.'; }
    catch { this.message = 'Operação recusada ou expirada. Gere uma nova prévia.'; }
    finally { this.busy = false; }
  }

  async attachImage(source: 'select' | 'camera' | 'shared'): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await BudgetImage[source]();
      this.documentNotice = '';
      this.useVision = false;
      this.ocr = result.text;
      this.hasImage = true;
      this.page = 'chat';
      this.drafts = [];
      this.message = 'Texto reconhecido localmente. Confira antes de analisar.';
    } catch { this.message = 'Imagem indisponível ou seleção cancelada.'; }
    finally { this.busy = false; }
  }

  async attachDocument(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await BudgetImage.document();
      this.ocr = result.text.slice(0, 5000);
      this.documentNotice = result.truncated || result.text.length > 5000
        ? 'Leitura parcial. Foram consideradas até 5 páginas e 5.000 caracteres.' : 'PDF lido localmente por OCR.';
      this.useVision = false; this.hasImage = true; this.drafts = []; this.page = 'chat';
      this.message = this.documentNotice;
    } catch { this.message = 'PDF indisponível ou seleção cancelada.'; }
    finally { this.busy = false; }
  }

  async analyzeImage(): Promise<void> {
    if (this.busy || !this.modelInstalled || !this.hasImage) return;
    this.busy = true;
    this.inferenceActive = true;
    try {
      const permitted = this.toolsEnabled && this.context?.apiReadEnabled && await this.context.ownerId();
      this.catalog = permitted && this.tools ? await this.tools.catalog() : { cards: [], accounts: [], categories: [] };
      if (this.destroyed || this.resetPending) throw new Error('Sessão encerrada');
      const prompt = imagePrompt(this.ocr, this.catalog);
      const result = this.useVision ? await this.model.generateVision({ prompt }) : await this.model.generate({ prompt });
      this.drafts = parseDrafts(result.text, this.catalog);
      this.message = 'Confira e edite as propostas. Nenhum lançamento foi salvo.';
      void BudgetImage.clear().catch(() => {});
      this.hasImage = false;
      this.ocr = '';
    } catch {
      this.message = this.useVision ? 'Visão indisponível ou resposta inválida. Desative a visão para analisar o OCR.' :
        'Não foi possível analisar ou consultar o cadastro. Tente novamente.';
    } finally {
      this.busy = false;
      this.finishInference();
    }
  }

  async checkCardDraft(draft: ImageDraft): Promise<void> {
    if (!this.tools || this.busy || !this.toolsEnabled || !this.context?.apiReadEnabled || !await this.context.ownerId()) return;
    this.busy = true;
    try {
      const rows = await this.tools.cardCandidates(draft);
      this.duplicateMessage = possibleDuplicate(draft, rows) ? 'Possível duplicata. Confira no cartão.' :
        'Nenhuma correspondência exata nas referências consultadas. Confira manualmente.';
    } catch { this.duplicateMessage = 'Não foi possível verificar duplicidade.'; }
    finally { this.busy = false; }
  }

  clearImage(): void {
    this.documentNotice = ''; this.useVision = false;
    this.hasImage = false; this.ocr = ''; this.drafts = []; this.duplicateMessage = '';
    void BudgetImage.clear().catch(() => {});
  }

  async shareReport(): Promise<void> {
    if (navigator.share) {
      try { await navigator.share({ title: 'Relatório técnico Budget', text: this.report }); } catch {}
    } else if (navigator.clipboard) {
      try { await navigator.clipboard.writeText(this.report); } catch { this.message = 'Selecione o relatório para copiar.'; }
    }
  }

  async importModel(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.model.selectModel();
      this.modelInstalled = true;
      this.turns = 0;
      this.message = 'Modelo importado. A primeira resposta pode demorar.';
    } catch (error) {
      try { this.modelInstalled = (await this.model.status()).installed; } catch { /* Keep the last known state. */ }
      const failure = error as { code?: string; message?: string };
      if (failure?.code === 'CANCELLED' || failure?.message === 'Seleção cancelada.') return;
      this.message = 'Não foi possível importar o modelo. O modelo anterior foi preservado.';
    }
    finally { this.busy = false; }
  }

  async downloadModel(): Promise<void> {
    if (!this.native || !this.modelConsent || this.downloading) return;
    const id = this.selectedModelId;
    this.downloading = true;
    this.downloadError = '';
    this.downloadPercent = 0;
    this.downloadBytes = 0;
    this.downloadPhase = 'checking';
    this.cancellingDownload = false;
    const timer = setInterval(() => {
      void this.refreshCatalog().then(() => {
        if (!this.downloading || this.selectedModelId !== id) return;
        const status = this.catalogStatuses.find(s => s.id === id);
        if (!status) return;
        this.downloadBytes = Math.max(0, Math.min(this.modelBytes, status.bytes || 0));
        this.downloadPercent = Math.min(100, Math.floor(this.downloadBytes / this.modelBytes * 100));
        this.downloadPhase = status.phase;
      });
    }, 1000);
    try {
      if (!Capacitor.isPluginAvailable('BudgetLocalModel')) {
        this.downloadError = modelDownloadMessage({ code: 'UNIMPLEMENTED' });
        return;
      }
      await this.model.downloadCatalogModel({ id, accepted: true });
      if (this.cancellingDownload) return;
      await this.model.activateCatalogModel({ id });
      this.activeModelId = id;
      this.modelInstalled = true;
      await this.refreshCatalog();
      this.page = 'chat';
      this.currentMessage = 'Budget AI ativada.';
    } catch (error) {
      this.downloadError = modelDownloadMessage(error);
    } finally { clearInterval(timer); this.downloading = false; this.cancellingDownload = false; this.modelConsent = false; }
  }

  async cancelDownload(): Promise<void> {
    if (this.cancellingDownload) return;
    this.cancellingDownload = true;
    try { await this.model.cancelCatalogDownload(); }
    catch { this.cancellingDownload = false; this.downloadError = 'Não foi possível cancelar o download. Tente novamente.'; }
  }

  async refreshCatalog(): Promise<void> {
    try {
      const status = await this.model.catalogStatus();
      this.catalogStatuses = status.models;
      this.activeModelId = status.activeModelId;
    } catch { /* Legacy or browser builds may not expose the catalog. */ }
  }

  openModelManager(): void {
    this.modelManagerError = '';
    this.pendingModelAction = undefined;
    this.page = 'models';
    void this.refreshCatalog();
  }

  modelStatus(id: string): CatalogModelStatus | undefined {
    return this.catalogStatuses.find(status => status.id === id);
  }

  modelState(id: string): string {
    const status = this.modelStatus(id);
    if (this.activeModelId === id) return 'Ativo';
    if (status?.downloading) return 'Baixando';
    if (status?.installed) return 'Instalado';
    if ((status?.partialBytes || 0) > 0) return 'Download parcial';
    return 'Não instalado';
  }

  modelStorage(id: string): number {
    const status = this.modelStatus(id);
    return status?.storageBytes ?? status?.bytes ?? 0;
  }

  catalogSize(id: string): number {
    const model = catalogModel(id);
    return model ? catalogBytes(model) : 0;
  }

  configureModel(id: string): void {
    if (this.downloading || this.modelActionBusy || !catalogModel(id)) return;
    this.selectCatalogModel(id);
    this.pendingModelAction = undefined;
    this.page = 'setup';
  }

  requestModelAction(type: 'delete' | 'deactivate', id: string): void {
    if (this.modelActionBusy || this.downloading || !catalogModel(id)) return;
    if (type === 'delete' && (id === this.activeModelId || this.modelStorage(id) <= 0)) return;
    if (type === 'deactivate' && id !== this.activeModelId) return;
    this.modelManagerError = '';
    this.pendingModelAction = { type, id };
  }

  async confirmModelAction(): Promise<void> {
    const action = this.pendingModelAction;
    if (!action || this.modelActionBusy || this.downloading) return;
    // Recheck the latest local state. Android repeats this check before deletion.
    if (action.type === 'delete' && action.id === this.activeModelId ||
        action.type === 'deactivate' && action.id !== this.activeModelId) {
      this.pendingModelAction = undefined;
      this.modelManagerError = 'O estado do modelo mudou. Atualize a lista e tente novamente.';
      await this.refreshCatalog();
      return;
    }
    this.modelActionBusy = true;
    this.modelManagerError = '';
    try {
      if (action.type === 'delete') {
        await this.model.deleteCatalogModel({ id: action.id, confirmed: true });
      } else {
        await this.model.deactivateCatalogModel({ confirmed: true });
        this.modelInstalled = false;
      }
      this.pendingModelAction = undefined;
      await this.refreshCatalog();
    } catch {
      this.modelManagerError = action.type === 'delete'
        ? 'Não foi possível excluir o modelo. Verifique se ele está ativo e tente novamente.'
        : 'Não foi possível desativar o modelo. Tente novamente.';
    } finally { this.modelActionBusy = false; }
  }

  selectCatalogModel(id: string): void {
    if (this.downloading || !catalogModel(id)) return;
    this.selectedModelId = id;
    this.modelConsent = false;
    this.downloadError = '';
  }

  async activateSelectedModel(): Promise<void> {
    if (!this.native || !this.selectedInstalled || this.downloading) return;
    this.downloading = true;
    this.downloadPhase = 'verifying';
    this.downloadError = '';
    try {
      await this.model.activateCatalogModel({ id: this.selectedModelId });
      await this.refreshCatalog();
      this.modelInstalled = true;
      this.turns = 0;
      this.page = 'chat';
      this.settingsStatus = 'Modelo ativado.';
    } catch (error) { this.downloadError = modelDownloadMessage(error); }
    finally { this.downloading = false; this.downloadPhase = ''; }
  }

  formatDownloadBytes(bytes: number): string {
    const large = bytes >= 1000000000;
    return (bytes / (large ? 1000000000 : 1000000)).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + (large ? ' GB' : ' MB');
  }

  async startReview(): Promise<void> {
    this.manualCategories.clear();
    const wasBusy = this.busy;
    this.busy = true;
    try {
      if (!this.service.bridge) {
        await this.router.navigate(['/cards']);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { subscription.unsubscribe(); reject(); }, 12000);
          const subscription = this.service.ready.subscribe(ready => {
            if (ready) { clearTimeout(timer); setTimeout(() => { subscription.unsubscribe(); resolve(); }, 0); }
          });
        });
      }
      await this.service.bridge!.refresh?.();
      const snapshot = this.service.bridge!.snapshot();
      this.review.start(snapshot.purchases, snapshot.categories);
      this.context?.record('review_started');
      this.message = this.review.state === 'idle' ? 'Nenhuma compra identificada em aberto.' : 'Revise as compras abaixo.';
      this.query = '';
    } catch {
      this.message = 'Abra Cartões e tente novamente.';
    } finally { this.busy = wasBusy; }
  }

  get options() {
    const query = this.query.toLocaleLowerCase('pt-BR');
    return this.review.categories.filter(c => c.name.toLocaleLowerCase('pt-BR').includes(query));
  }

  get suggestedCategoryId(): number | undefined {
    const item = this.review.next;
    return item ? this.context?.suggestedCategory(item.description, this.review.categories) : undefined;
  }

  categoryName(id?: number): string {
    return this.review.categories.find(category => category.id === id)?.name ?? '';
  }

  choose(id: number, manual = false): void {
    if (manual && this.review.next && this.review.categories.some(c => c.id === id)) this.manualCategories.add(this.review.next.key);
    this.review.choose(id); this.query = ''; this.context?.record('category_chosen');
  }
  skip(): void { this.review.skip(); this.query = ''; }
  cancel(): void {
    if (this.busy) return;
    this.manualCategories.clear();
    this.review.cancel();
    this.context?.record('review_cancelled');
    this.message = 'Revisão cancelada.';
  }

  confirm(): void {
    if (this.busy || !this.review.confirm(true)) return;
    this.keys = this.review.items.map(item => item.key);
    this.position = 0;
    this.successes = 0;
    this.failures = 0;
    this.busy = true;
    this.openNext();
  }

  private openNext(): void {
    if (this.position >= this.keys.length || !this.service.bridge) {
      this.busy = false;
      this.context?.record('review_completed');
      this.message = 'Concluídas: ' + this.successes + '. Não concluídas: ' + (this.failures + this.keys.length - this.position) + '.';
      return;
    }
    const item = this.review.items[this.position++];
    this.service.bridge.open(item.key, item.categoryId!, success => {
      if (success) {
        this.successes++;
        if (this.manualCategories.delete(item.key))
          void this.context?.rememberCategory(item.description, { id: item.categoryId!, name: this.categoryName(item.categoryId) }).catch(() => {});
      } else this.failures++;
      setTimeout(() => this.openNext(), 0);
    });
  }

  async listen(): Promise<void> {
    if (!this.voice || this.listening) return;
    this.listening = true;
    try {
      const result = await LocalVoice.listen();
      await this.send(result.text);
    } catch { this.message = 'Voz local indisponível. Use o campo de texto.'; }
    finally { this.listening = false; }
  }

  async loadVoices(): Promise<void> {
    if (this.neuralEnabled && this.neuralInstalled) {
      const result = await NeuralVoice.listVoices();
      this.selectedVoice = result.selectedVoice;
      this.voiceOptions = result.voices.map(v => ({ name: v.name, language: 'pt-BR', installed: true, networkRequired: false }));
      this.voiceSettingsLoaded = true;
      return;
    }
    if (this.voiceSettingsLoading) return;
    this.voiceSettingsLoading = true;
    this.voiceSettingsMessage = '';
    try {
      const result = await LocalVoice.listVoices();
      this.voiceOptions = offlinePortugueseVoices(result.voices);
      this.selectedVoice = this.voiceOptions.some(v => v.name === result.selectedVoice)
        ? result.selectedVoice! : '';
      this.voiceSettingsLoaded = true;
      if (!this.voiceOptions.length) this.voiceSettingsMessage = 'Nenhuma voz pt-BR offline instalada foi encontrada.';
    } catch {
      this.voiceSettingsMessage = 'Não foi possível consultar as vozes locais. Tente novamente no Android.';
    } finally { this.voiceSettingsLoading = false; }
  }

  async selectVoice(name: string): Promise<void> {
    if (!this.voiceOptions.some(v => v.name === name)) return;
    const previous = this.selectedVoice;
    this.voiceSettingsLoading = true;
    try {
      if (this.neuralEnabled && this.neuralInstalled) await NeuralVoice.setVoice({ name });
      else await LocalVoice.setVoice({ name });
      this.selectedVoice = name;
      this.voiceSettingsMessage = 'Voz selecionada.';
    } catch {
      this.selectedVoice = previous;
      this.voiceSettingsMessage = 'Não foi possível selecionar esta voz.';
    } finally { this.voiceSettingsLoading = false; }
  }

  private async readLocally(text: string): Promise<void> {
    if (!text.trim()) return;
    if (this.speech.current) await this.stopSpeech();
    const id = 'budget-ai-' + (++this.speechSequence);
    this.speech.begin(id);
    try {
      if (this.neuralEnabled && this.neuralInstalled) await NeuralVoice.speak({ text, utteranceId: id });
      else await LocalVoice.speak({ text, utteranceId: id });
    }
    catch {
      this.speech.finish(id);
      this.voiceSettingsMessage = 'Síntese local indisponível.';
    }
  }

  async stopSpeech(): Promise<void> {
    const id = this.speech.current;
    if (!id) return;
    try { await Promise.all([LocalVoice.stopSpeech(), NeuralVoice.stopSpeech().catch(() => {})]); }
    catch { this.voiceSettingsMessage = 'Não foi possível parar a leitura.'; return; }
    this.speech.finish(id);
  }

  previewVoice(): void { void this.readLocally('Olá! Esta é a voz do Budget AI. Como posso ajudar?'); }
  async previewOption(name: string): Promise<void> {
    await this.selectVoice(name);
    if (this.selectedVoice === name) this.previewVoice();
  }

  toggleSpeech(): void {
    if (this.speech.current) void this.stopSpeech();
    else this.speak();
  }

  async toggleMessageSpeech(text: string): Promise<void> {
    if (this.speech.current && this.readingText === text) {
      await this.stopSpeech();
      return;
    }
    if (this.speech.current) await this.stopSpeech();
    this.readingText = text;
    await this.readLocally(text);
  }

  speak(): void {
    const item = this.review.next;
    const details = this.review.state === 'categorizing' && item
      ? item.description + ', ' + item.amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) +
        ', ' + item.cardName + ', ' + new Date(item.date).toLocaleDateString('pt-BR') +
        '. Categorias: ' + this.options.map(category => category.name).join(', ')
      : this.review.state === 'review'
        ? this.review.items.map(p => p.description + ', ' + p.amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) +
          ', ' + p.cardName + ', ' + this.categoryName(p.categoryId)).join('. ') + '. Confirme o lote para revisar os lançamentos.'
        : this.message;
    void this.readLocally(details);
  }
  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.revealTimer) clearTimeout(this.revealTimer);
    if (this.insightTimer) clearInterval(this.insightTimer);
    if (this.appStateListener) void this.appStateListener.remove();
    if (this.speechListener) void this.speechListener.remove();
    if (this.neuralListener) void this.neuralListener.remove();
    this.routeListener?.unsubscribe();
    window.removeEventListener('resize', this.resize);
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    window.visualViewport?.removeEventListener('resize', this.resize);
    window.visualViewport?.removeEventListener('scroll', this.resize);
    this.safeProbe?.remove();
    void LocalVoice.stop().catch(() => {});
    this.requestModelReset();
    this.clearImage();
  }
}
