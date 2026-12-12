import { requireOptionalNativeModule } from 'expo';
import { useEffect, useRef, useState } from 'react';
import { normalizedPartOfSpeech } from './phonetics.ts';
import { Platform } from 'react-native';

interface OfflineSpeech {
  listen(word: string, partOfSpeech: string): Promise<void>;
  stop(): Promise<void>;
}

// Native playback prefers bundled recordings, then installed offline English voices.
// Browser speech can send words to a remote service, so keep it disabled.
const speech = Platform.OS === 'android'
  ? requireOptionalNativeModule<OfflineSpeech>('OfflineSpeech')
  : null;

export const pronunciationAvailable = !!speech;

export function usePronunciation(headword: string, partOfSpeech: string, notify: (message: string) => void) {
  const [playing, setPlaying] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    setPlaying(false);
    return () => { request.current++; stopListening(); };
  }, [headword, partOfSpeech]);

  async function say() {
    if (!speech) return;
    const token = ++request.current;
    if (playing) { stopListening(); setPlaying(false); return; }
    setPlaying(true);
    try { await speech.listen(headword.trim(), normalizedPartOfSpeech(partOfSpeech)); }
    catch (error) {
      if (token === request.current && (error as { code?: string }).code !== 'ERR_SPEECH_CANCELLED') {
        notify((error as Error).message);
      }
    } finally { if (token === request.current) setPlaying(false); }
  }
  return { playing, say };
}

export function stopListening(): void {
  void speech?.stop().catch(() => {});
}
