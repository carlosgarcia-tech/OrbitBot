/**
 * ttsAudio.ts
 *
 * Audio post-processing for TTS. WhatsApp only plays OGG/Opus voice notes
 * (an mp3 `ptt` is dropped silently), so every engine output goes through
 * ffmpeg before it is sent.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import { spawn } from 'child_process';

/** Transcodifica un Buffer mp3 a OGG/Opus (nota de voz de WhatsApp). */
export function mp3ToOggOpus(mp3: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      // La entrada por pipe no tiene header seekable: declara el formato o ffmpeg se cuelga.
      '-f',
      'mp3',
      '-i',
      'pipe:0',
      '-c:a',
      'libopus',
      '-b:a',
      '48k',
      '-application',
      'voip',
      '-f',
      'ogg',
      'pipe:1',
    ]);

    const chunks: Buffer[] = [];
    const errors: string[] = [];
    ffmpeg.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    ffmpeg.stderr.on('data', (chunk: Buffer) => errors.push(chunk.toString()));
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code: number) => {
      const output = Buffer.concat(chunks);
      if (code === 0 && output.length > 0) resolve(output);
      else reject(new Error(`ffmpeg opus failed (${code}): ${errors.join('')}`));
    });
    ffmpeg.stdin.on('error', () => {
      /* ffmpeg murió antes de leer todo; el error real llega por 'close' */
    });
    ffmpeg.stdin.end(mp3);
  });
}
