/**
 * TTSService.ts
 *
 * Text-to-speech pipeline: normalize the text, decide whether it is mostly
 * Spanish or English, apply the matching phonetic respelling, synthesize with
 * the selected engine and transcode the result to the OGG/Opus voice note that
 * WhatsApp requires.
 *
 * The synthesis backend is injectable; production uses {@link EdgeTtsEngine}
 * and, when `TTS_ENGINE=rust`, the optional Rust sidecar with Edge as fallback.
 *
 * @author **Carlos G**
 */

import { env } from '@/config/env.js';
import { logError } from '@/utils/logger.js';
import { createDefaultTtsEngine } from './tts/defaultTtsEngine.js';
import { mp3ToOggOpus } from './tts/ttsAudio.js';
import type { TtsMp3Engine } from './tts/ttsEngine.js';
import {
  englishRatio,
  normalizeText,
  toEnglishVoiceText,
  toLatinSpanglish,
} from './tts/ttsText.js';

/** Voice for mostly-Spanish text. */
export const SPANISH_VOICE = 'es-MX-DaliaNeural';
/** Voice for mostly-English text. */
export const DEFAULT_ENGLISH_VOICE = 'en-US-AvaMultilingualNeural';
/** With more than this ratio of English words, the whole message uses it. */
const ENGLISH_VOICE_RATIO = 0.5;

/** Options for tests and for swapping the synthesis backend. */
export interface TtsServiceOptions {
  /** MP3 synthesizer; defaults to the engine selected by `TTS_ENGINE`. */
  engine?: TtsMp3Engine;
  /** Transcodes MP3 to OGG/Opus; defaults to ffmpeg. */
  transcode?: (mp3: Buffer) => Promise<Buffer>;
  /** Voice for mostly-English text; defaults to `TTS_EN_VOICE`. */
  englishVoice?: string;
}

/** Neural TTS with Spanglish handling. */
export class TTSService {
  private readonly engine: TtsMp3Engine;
  private readonly transcode: (mp3: Buffer) => Promise<Buffer>;
  private readonly englishVoice: string;

  constructor(options: TtsServiceOptions = {}) {
    this.engine = options.engine ?? createDefaultTtsEngine();
    this.transcode = options.transcode ?? mp3ToOggOpus;
    this.englishVoice = options.englishVoice ?? env.TTS_EN_VOICE ?? DEFAULT_ENGLISH_VOICE;
  }

  /**
   * Converts text into an OGG/Opus Buffer ready to send as a voice note.
   *
   * @param rawText User text, possibly with URLs, emojis and chat slang.
   * @returns OGG/Opus audio.
   * @throws When the text is empty after normalization or synthesis fails.
   */
  async synthesize(rawText: string): Promise<Buffer> {
    const text = normalizeText(rawText);
    if (!text) throw new Error('Texto vacío tras normalizar');

    const mp3 = await this.synthesizeMp3(text);
    return await this.transcode(mp3);
  }

  /** Chooses the voice and the respelling, then synthesizes the MP3. */
  private async synthesizeMp3(text: string): Promise<Buffer> {
    const spanish = toLatinSpanglish(text);

    if (englishRatio(text) <= ENGLISH_VOICE_RATIO) {
      return await this.engine.synthesize(SPANISH_VOICE, spanish);
    }

    try {
      return await this.engine.synthesize(this.englishVoice, toEnglishVoiceText(text));
    } catch (error) {
      // La voz inglesa no existe o falló: Dalia con el texto "latinizado".
      logError('[TTSService] voz inglesa falló, usando Dalia', error);
      return await this.engine.synthesize(SPANISH_VOICE, spanish);
    }
  }
}

export const ttsService = new TTSService();
export { mp3ToOggOpus };
