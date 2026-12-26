import catalog from '../../assets/budget-model-catalog.json';

export interface CatalogFile {
  name: string;
  localName: string;
  size: number;
  sha256: string;
}
export interface CatalogModel {
  id: string;
  label: string;
  runtime: 'litert' | 'llama';
  license: string;
  repository: string;
  revision: string;
  files: CatalogFile[];
}
export interface CatalogModelStatus {
  id: string;
  installed: boolean;
  bytes: number;
  totalBytes: number;
  downloading: boolean;
  phase: string;
  storageBytes: number;
  partialBytes: number;
}
export interface CatalogStatus {
  activeModelId: string | null;
  models: CatalogModelStatus[];
}

// This same manifest is bundled as an Android asset. The native downloader
// accepts only an ID and never trusts URLs, hashes or paths supplied by the UI.
export const MODEL_CATALOG = catalog.models as CatalogModel[];
export function catalogModel(id: string): CatalogModel | undefined {
  return MODEL_CATALOG.find(model => model.id === id);
}
export function catalogBytes(model: CatalogModel): number {
  return model.files.reduce((sum, file) => sum + file.size, 0);
}
export function catalogSource(model: CatalogModel): string {
  return 'https://huggingface.co/' + model.repository + '/tree/' + model.revision;
}
