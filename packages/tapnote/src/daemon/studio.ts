import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { TapnoteError } from '../core/errors.js';

const exec = promisify(execFile);
const serial = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const pixel = z.number().int().min(0).max(16383);
export const ScreenRequest = z.object({ serial }).strict();
export const Gesture = z.discriminatedUnion('type', [
  z.object({ serial, type: z.literal('tap'), x: pixel, y: pixel }).strict(),
  z.object({ serial, type: z.literal('swipe'), x: pixel, y: pixel, endX: pixel, endY: pixel }).strict(),
  z.object({ serial, type: z.literal('back') }).strict(),
]);

export function previewOrigins(origins: string[], port: number) {
  return origins.filter((value) => {
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        url.origin === value &&
        /^[a-z0-9.:[\]-]+$/i.test(url.hostname) &&
        !(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && Number(url.port) === port)
      );
    } catch {
      return false;
    }
  });
}

function adbPath() {
  const binary = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const roots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), 'AppData', 'Local', 'Android', 'sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ];
  return (
    roots
      .filter(Boolean)
      .map((root) => join(String(root), 'platform-tools', binary))
      .find(existsSync) ?? binary
  );
}

async function adb(args: string[]) {
  try {
    const { stdout } = await exec(adbPath(), args, {
      encoding: 'buffer',
      timeout: 8000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    throw new TapnoteError(
      'IO_ERROR',
      missing
        ? 'Install Android SDK platform-tools and set ANDROID_HOME or put adb on PATH.'
        : 'Android did not respond. Unlock your device, check USB debugging and reconnect.',
    );
  }
}

/** Only fixed adb commands. Device identifiers are checked against adb's current list. */
export class AndroidStudio {
  private readonly frames = new Map<string, { width: number; height: number; time: number }>();
  constructor(private readonly run = adb) {}

  async devices() {
    const result = [];
    for (const line of (await this.run(['devices', '-l'])).toString().split(/\r?\n/)) {
      const match = /^(\S+)\s+(device|unauthorized|offline)\b/.exec(line);
      if (!match || !serial.safeParse(match[1]).success) continue;
      const id = String(match[1]);
      const model = /\bmodel:(\S+)/.exec(line)?.[1]?.replaceAll('_', ' ');
      result.push({ serial: id, name: model || id, state: match[2] });
    }
    return result;
  }

  async reverse(id: string, port: number) {
    if (!(await this.devices()).some((d) => d.serial === id && d.state === 'device'))
      throw new TapnoteError('NOT_FOUND', 'Choose an authorized device.');
    await this.run(['-s', id, 'reverse', `tcp:${port}`, `tcp:${port}`]);
    return { port };
  }

  async frame(id: string) {
    const devices = await this.devices();
    if (!devices.some((d) => d.serial === id && d.state === 'device')) {
      this.frames.delete(id);
      throw new TapnoteError('NOT_FOUND', 'Device disconnected or unauthorized. Refresh the device list.');
    }
    const png = await this.run(['-s', id, 'exec-out', 'screencap', '-p']);
    if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47)
      throw new TapnoteError('IO_ERROR', 'Android returned no screen image.');
    this.frames.set(id, { width: png.readUInt32BE(16), height: png.readUInt32BE(20), time: Date.now() });
    return png;
  }

  async input(action: z.infer<typeof Gesture>) {
    const frame = this.frames.get(action.serial);
    if (!frame || Date.now() - frame.time > 10000)
      throw new TapnoteError('CONFLICT', 'Wait for a fresh screen before controlling this device.');
    const args = ['-s', action.serial, 'shell', 'input'];
    const point = (x: number, y: number) => {
      if (x >= frame.width || y >= frame.height)
        throw new TapnoteError('INVALID', 'Point outside the screen.');
      return [String(x), String(y)];
    };
    if (action.type === 'back') args.push('keyevent', '4');
    else {
      args.push(action.type, ...point(action.x, action.y));
      if (action.type === 'swipe') args.push(...point(action.endX, action.endY), '320');
    }
    await this.run(args);
    return { ok: true };
  }
}
