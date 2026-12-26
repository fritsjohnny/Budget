import { registerPlugin, PluginListenerHandle } from '@capacitor/core';

export interface LocalVoiceInfo {
  name: string;
  language: string;
  quality?: number;
  installed: boolean;
  networkRequired: boolean;
}
export interface SpeechState {
  state: 'started' | 'done' | 'error' | 'stopped';
  utteranceId: string;
}
export interface LocalVoicePlugin {
  available(): Promise<{ available: boolean }>;
  listen(): Promise<{ text: string }>;
  listVoices(): Promise<{ voices: LocalVoiceInfo[]; selectedVoice?: string }>;
  setVoice(options: { name: string }): Promise<void>;
  speak(options: { text: string; utteranceId?: string }): Promise<{ utteranceId: string }>;
  stopSpeech(): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'speechState', callback: (state: SpeechState) => void): Promise<PluginListenerHandle>;
}
export const LocalVoice = registerPlugin<LocalVoicePlugin>('BudgetLocalVoice');

export function offlinePortugueseVoices(voices: LocalVoiceInfo[]): LocalVoiceInfo[] {
  return voices.filter(v => v.installed && !v.networkRequired && /^pt[-_]BR$/i.test(v.language));
}

// Ignore completion events from an earlier utterance after a new one has started.
export class SpeechSession {
  current?: string;
  begin(id: string): void { this.current = id; }
  finish(id: string): void { if (this.current === id) this.current = undefined; }
  event(event: SpeechState): void {
    if (event.state !== 'started') this.finish(event.utteranceId);
  }
}
