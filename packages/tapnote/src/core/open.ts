import { spawn } from 'node:child_process';

/**
 * Opens a URL in the default browser. Resolves false if no opener could be started, or when
 * `BROWSER=none` is set (headless machines, CI), so the caller can print the link instead.
 */
export function openInBrowser(url: string): Promise<boolean> {
  if (process.env.BROWSER?.toLowerCase() === 'none') return Promise.resolve(false);
  // rundll32 passes the URL as is; `start` in cmd would need extra quoting for "&" and "#".
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

/** The Inbox link. The token goes in the fragment, which browsers never send to the server. */
export function inboxUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/#token=${token}`;
}

/** Runs a program and collects its output. `missing` is true when the program was not found. */
export function runCommand(
  command: string,
  args: string[],
): Promise<{ code: number; output: string; missing: boolean }> {
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (c) => {
      output += c;
    });
    child.stderr.on('data', (c) => {
      output += c;
    });
    child.once('error', (error: NodeJS.ErrnoException) =>
      resolve({ code: -1, output: error.message, missing: error.code === 'ENOENT' }),
    );
    child.once('close', (code) => resolve({ code: code ?? -1, output, missing: false }));
  });
}
