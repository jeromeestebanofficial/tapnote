/** Where the daemon is, as the developer types it: `127.0.0.1:4711`, `10.0.2.2:4711` or `192.168.1.20:4711`. */
export interface TapnoteAddress {
  host: string;
  port: number;
}

export const DEFAULT_PORT = 4711;

/** Parses `host`, `host:port` or `http://host:port/`. Returns null when it is not an address. */
export function parseAddress(text: string): TapnoteAddress | null {
  const value = text
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  if (!value) return null;
  const match = /^([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/.exec(value);
  if (!match?.[1]) return null;
  const port = match[2] === undefined ? DEFAULT_PORT : Number(match[2]);
  if (port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

export function formatAddress(address: TapnoteAddress): string {
  return `${address.host}:${address.port}`;
}

/** The Android emulator reaches the computer's 127.0.0.1 as 10.0.2.2 (Genymotion: 10.0.3.2). */
export function isEmulatorAlias(address: TapnoteAddress): boolean {
  return address.host === '10.0.2.2' || address.host === '10.0.3.2';
}

/** The daemon only answers requests addressed to itself, so the emulator says "127.0.0.1". */
export function hostHeader(address: TapnoteAddress): string {
  return isEmulatorAlias(address) ? `127.0.0.1:${address.port}` : formatAddress(address);
}

export function addressUrl(address: TapnoteAddress, path: string): string {
  return `http://${address.host}:${address.port}${path}`;
}

/**
 * The daemon's likely address, from the address the app loaded its JavaScript from (Metro):
 * the same computer, so the same host (`10.0.2.2` on the Android emulator, `localhost` on the
 * iOS simulator or with `adb reverse`, the computer's LAN address on a phone over Wi-Fi).
 */
export function addressFromBundleUrl(
  bundleUrl: string | null | undefined,
  port = DEFAULT_PORT,
): TapnoteAddress {
  const match = bundleUrl ? /^[a-z]+:\/\/([^/:?#]+|\[[^\]]+\])/i.exec(bundleUrl) : null;
  let host = match?.[1] ?? '127.0.0.1';
  if (host === 'localhost') host = '127.0.0.1';
  return { host, port };
}
