/**
 * runProcess.ts
 *
 * One place to spawn an external command, capture its output and enforce a
 * hard timeout. `DownloadService` predates it and keeps its own version, but
 * every new caller (the audio-sticker encoder) uses this one instead of
 * copying the `spawn` + stderr block again.
 *
 * The timeout starts when the process is spawned, not while the caller waits
 * for a concurrency slot, and it kills the child. A hung ffmpeg must not
 * hold one of the shared process slots forever.
 *
 * @author **Carlos G**
 */

import { spawn } from 'child_process';

/** Keeps only the tail of stderr: the real error is written last. */
const MAX_STDERR_BYTES = 8 * 1024;

/** Options for {@link runProcess}. */
export interface RunProcessOptions {
  /** Working directory for the child process. */
  cwd?: string;
  /** Kill the process and reject after this many milliseconds. */
  timeoutMs?: number;
}

/**
 * Runs an external command to completion, never through a shell.
 *
 * @param command Executable name or path.
 * @param args Arguments passed as an array, so no quoting or escaping is
 *   needed and user input cannot become shell syntax.
 * @param options Working directory and timeout.
 * @returns The child's stdout, decoded as UTF-8.
 * @throws The spawn error itself (`code === 'ENOENT'` when the binary is
 *   missing), an `Error` with the stderr tail on a non-zero exit, or
 *   `Error('PROCESS_TIMEOUT')` when the timeout kills it.
 */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    /** Runs `fn` once: close, error and timeout can race each other. */
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        settle(() => reject(new Error('PROCESS_TIMEOUT')));
      }, options.timeoutMs);
    }

    child.stdout.on('data', data => {
      stdout += data.toString();
    });

    child.stderr.on('data', data => {
      stderr = (stderr + data.toString()).slice(-MAX_STDERR_BYTES);
    });

    child.on('close', code => {
      settle(() => {
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr || `Exit code: ${code}`));
      });
    });

    child.on('error', error => settle(() => reject(error)));
  });
}
