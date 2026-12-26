import { Capacitor } from '@capacitor/core';
import { BudgetAssistantComponent } from './budget-assistant.component';
import { catalogBytes, catalogModel, catalogSource, MODEL_CATALOG } from './model-catalog';

describe('Catálogo local de modelos', () => {
  it('fixa origem, revisão, tamanho e hash de cada arquivo sem aceitar caminhos arbitrários', () => {
    expect(new Set(MODEL_CATALOG.map(m => m.id)).size).toBe(MODEL_CATALOG.length);
    for (const model of MODEL_CATALOG) {
      expect(model.repository).toMatch(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/);
      expect(model.revision).toMatch(/^[a-f0-9]{40}$/);
      expect(catalogSource(model)).toContain('/tree/' + model.revision);
      expect(catalogBytes(model)).toBeGreaterThan(0);
      expect(new Set(model.files.map(f => f.localName)).size).toBe(model.files.length);
      for (const file of model.files) {
        expect(file.name).toMatch(/^[A-Za-z0-9_.-]+$/);
        expect(file.localName).toMatch(/^(model\.litertlm|model\.gguf|mmproj\.gguf)$/);
        expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(Number.isSafeInteger(file.size)).toBeTrue();
      }
    }
    expect(catalogModel('qwen35-9b')!.files.map(f => f.localName)).toEqual(['model.gguf', 'mmproj.gguf']);
    expect(catalogModel('gemma4-12b-gguf')!.runtime).toBe('llama');
    expect(catalogModel('gemma4-e2b')).toBeDefined();
  });

  it('exige novo consentimento ao trocar modelo e ativa somente após download concluído', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    Object.defineProperty(component, 'native', { value: true });
    spyOn(Capacitor, 'isPluginAvailable').and.returnValue(true);
    const calls: string[] = [];
    component.model = {
      downloadCatalogModel: async ({ id, accepted }: any) => { calls.push('download:' + id + ':' + accepted); },
      activateCatalogModel: async ({ id }: any) => { calls.push('activate:' + id); },
      catalogStatus: async () => ({ activeModelId: 'qwen35-9b', models: [] })
    } as any;
    component.modelConsent = true;
    component.selectCatalogModel('qwen35-9b');
    expect(component.modelConsent).toBeFalse();
    await component.downloadModel();
    expect(calls).toEqual([]);
    component.modelConsent = true;
    await component.downloadModel();
    expect(calls).toEqual(['download:qwen35-9b:true', 'activate:qwen35-9b']);
    expect(component.modelInstalled).toBeTrue();
    expect(component.activeModelId).toBe('qwen35-9b');
  });

  it('não ativa modelo após falha no download', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    Object.defineProperty(component, 'native', { value: true });
    spyOn(Capacitor, 'isPluginAvailable').and.returnValue(true);
    const activate = jasmine.createSpy();
    component.model = {
      downloadCatalogModel: async () => { throw { code: 'HASH_MISMATCH' }; },
      activateCatalogModel: activate
    } as any;
    component.modelConsent = true;
    await component.downloadModel();
    expect(activate).not.toHaveBeenCalled();
    expect(component.downloadError).toContain('verificação');
    expect(component.downloading).toBeFalse();
  });

  it('mostra estado e armazenamento e exige confirmação para excluir ou desativar', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    const remove = jasmine.createSpy().and.resolveTo();
    const deactivate = jasmine.createSpy().and.resolveTo();
    component.model = {
      deleteCatalogModel: remove, deactivateCatalogModel: deactivate,
      catalogStatus: async () => ({ activeModelId: null, models: [] })
    } as any;
    component.activeModelId = 'gemma4-e2b';
    component.catalogStatuses = [
      { id: 'gemma4-e2b', installed: true, storageBytes: 100, partialBytes: 0 },
      { id: 'qwen35-9b', installed: false, storageBytes: 20, partialBytes: 20 }
    ] as any;
    expect(component.modelState('gemma4-e2b')).toBe('Ativo');
    expect(component.modelState('qwen35-9b')).toBe('Download parcial');
    component.requestModelAction('delete', 'gemma4-e2b');
    expect(component.pendingModelAction).toBeUndefined();
    component.requestModelAction('delete', 'qwen35-9b');
    expect(remove).not.toHaveBeenCalled();
    await component.confirmModelAction();
    expect(remove).toHaveBeenCalledOnceWith({ id: 'qwen35-9b', confirmed: true });
    component.requestModelAction('deactivate', 'gemma4-e2b');
    expect(deactivate).not.toHaveBeenCalled();
    await component.confirmModelAction();
    expect(deactivate).toHaveBeenCalledOnceWith({ confirmed: true });
  });

  it('impede excluir modelo que se tornou ativo antes da confirmação', async () => {
    const component = new BudgetAssistantComponent({} as any, {} as any);
    const remove = jasmine.createSpy();
    component.model = { deleteCatalogModel: remove, catalogStatus: async () => ({ activeModelId: 'qwen35-9b', models: [] }) } as any;
    component.catalogStatuses = [{ id: 'qwen35-9b', storageBytes: 20 }] as any;
    component.requestModelAction('delete', 'qwen35-9b');
    component.activeModelId = 'qwen35-9b';
    await component.confirmModelAction();
    expect(remove).not.toHaveBeenCalled();
    expect(component.modelManagerError).toContain('estado');
  });
});
