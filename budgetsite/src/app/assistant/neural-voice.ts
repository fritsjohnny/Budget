import { registerPlugin, PluginListenerHandle } from '@capacitor/core';
import { SpeechState } from './local-voice';

export interface NeuralVoicePlugin {
  status(): Promise<{ installed: boolean; downloading: boolean; approxBytes: number; selectedVoice: string }>;
  install(options: { consent: boolean }): Promise<void>;
  cancelInstall(): Promise<void>;
  remove(options: { confirm: boolean }): Promise<void>;
  listVoices(): Promise<{ voices: { name: string; label: string }[]; selectedVoice: string }>;
  setVoice(options: { name: string }): Promise<void>;
  speak(options: { text: string; utteranceId: string }): Promise<void>;
  stopSpeech(): Promise<void>;
  addListener(event: 'speechState', callback: (state: SpeechState) => void): Promise<PluginListenerHandle>;
}
export const NeuralVoice = registerPlugin<NeuralVoicePlugin>('BudgetNeuralVoice');
