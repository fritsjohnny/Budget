import { offlinePortugueseVoices, LocalVoiceInfo, SpeechSession } from './local-voice';

describe('Budget AI local voice controls', () => {
  const voice = (name: string, language: string, installed = true, networkRequired = false): LocalVoiceInfo =>
    ({ name, language, installed, networkRequired });

  it('offers only installed offline Brazilian Portuguese voices', () => {
    const voices = [voice('local', 'pt-BR'), voice('network', 'pt-BR', true, true),
      voice('missing', 'pt-BR', false), voice('other', 'pt-PT'), voice('local2', 'pt_BR')];
    expect(offlinePortugueseVoices(voices).map(v => v.name)).toEqual(['local', 'local2']);
  });

  it('keeps the latest utterance active when an earlier one finishes', () => {
    const session = new SpeechSession();
    session.begin('one');
    session.begin('two');
    session.event({ state: 'stopped', utteranceId: 'one' });
    expect(session.current).toBe('two');
    session.event({ state: 'done', utteranceId: 'two' });
    expect(session.current).toBeUndefined();
  });

  it('clears reading state on error and ignores started events', () => {
    const session = new SpeechSession();
    session.begin('preview');
    session.event({ state: 'started', utteranceId: 'preview' });
    expect(session.current).toBe('preview');
    session.event({ state: 'error', utteranceId: 'preview' });
    expect(session.current).toBeUndefined();
  });
});
