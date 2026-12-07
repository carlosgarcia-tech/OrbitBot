/**
 * ttsEngine.ts
 *
 * Contract shared by the TTS synthesis backends. The service only needs an
 * engine that turns one voice + text into MP3 bytes; chunking, retries and
 * transport details stay inside each engine.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

/** MP3 synthesizer used by {@link TTSService}. */
export interface TtsMp3Engine {
  /**
   * Synthesizes one text with the given Edge voice.
   *
   * @param voice Edge voice short name, e.g. `es-MX-DaliaNeural`.
   * @param text Already normalized and phonetically respelled text.
   * @returns MP3 bytes.
   * @throws When the service cannot produce audio.
   */
  synthesize(voice: string, text: string): Promise<Buffer>;
}
