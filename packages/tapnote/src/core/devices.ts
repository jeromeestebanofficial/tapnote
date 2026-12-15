import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { TapnoteError } from './errors.js';
import { readJson, writeJson } from './fs.js';
import type { TapnotePaths } from './paths.js';

/**
 * Apps on phones, emulators and desktops (the Flutter adapter) can't be handed the daemon's token
 * the way a web page is. Instead the developer pairs each device once: `tapnote pair` shows a short
 * code, the app sends it to `POST /api/pair` and gets a device key that keeps working after the
 * daemon restarts. Only a hash of each key is stored, in `.tapnote/devices.json` (never committed).
 */

export const PAIR_CODE_TTL_MS = 5 * 60_000;
/** Wrong codes allowed before the code stops working. */
export const PAIR_CODE_TRIES = 5;
/** `lastSeenAt` is saved at most this often. */
const SEEN_SAVE_MS = 60_000;
const KEY = /^tnd_([a-f0-9]{8})_([a-f0-9]{48})$/;

export const Device = z.object({
  id: z.string().regex(/^[a-f0-9]{8}$/),
  name: z.string().min(1).max(100),
  platform: z.string().max(50).optional(),
  /** SHA-256 of the key, hex. */
  keyHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string(),
  lastSeenAt: z.string().optional(),
});
export type Device = z.infer<typeof Device>;
/** A device without its key hash, as the API lists it. */
export type DeviceInfo = Omit<Device, 'keyHash'>;

const DevicesFile = z.object({ version: z.literal(1), devices: z.array(Device).default([]) });

export const PairBody = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(100),
  platform: z.string().trim().min(1).max(50).optional(),
});

export interface PairCode {
  code: string;
  expiresAt: string;
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const info = ({ keyHash: _, ...rest }: Device): DeviceInfo => rest;

export class Devices {
  private code?: { code: string; expires: number; triesLeft: number };
  private lastSave = new Map<string, number>();

  private constructor(
    private readonly paths: TapnotePaths,
    private devices: Device[],
  ) {}

  static async open(paths: TapnotePaths): Promise<Devices> {
    return new Devices(paths, await readDevices(paths));
  }

  list(): DeviceInfo[] {
    return this.devices.map(info);
  }

  /** Makes a new pairing code. Only the newest one works. */
  newCode(now = Date.now()): PairCode {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.code = { code, expires: now + PAIR_CODE_TTL_MS, triesLeft: PAIR_CODE_TRIES };
    return { code, expiresAt: new Date(this.code.expires).toISOString() };
  }

  /** Trades a pairing code for a new device key. The code works once. */
  async pair(
    input: z.infer<typeof PairBody>,
    now = Date.now(),
  ): Promise<{ device: DeviceInfo; key: string }> {
    const current = this.code;
    if (!current || current.expires < now) {
      this.code = undefined;
      throw new TapnoteError(
        'FORBIDDEN',
        'No pairing code is open. Run `tapnote pair` and enter the new code.',
      );
    }
    const given = input.code.replace(/\s+/g, '');
    if (!sameText(given, current.code)) {
      current.triesLeft -= 1;
      if (current.triesLeft <= 0) this.code = undefined;
      throw new TapnoteError(
        'FORBIDDEN',
        current.triesLeft > 0
          ? 'Wrong pairing code.'
          : 'Wrong pairing code. Too many tries: run `tapnote pair` for a new code.',
      );
    }
    this.code = undefined;
    let id: string;
    do id = randomBytes(4).toString('hex');
    while (this.devices.some((d) => d.id === id));
    const key = `tnd_${id}_${randomBytes(24).toString('hex')}`;
    const device: Device = {
      id,
      name: input.name,
      platform: input.platform,
      keyHash: hash(key),
      createdAt: new Date(now).toISOString(),
    };
    await this.save([...this.devices, device]);
    return { device: info(device), key };
  }

  /** The device a key belongs to, or `undefined`. */
  verify(key: string, now = Date.now()): DeviceInfo | undefined {
    const match = KEY.exec(key);
    if (!match) return undefined;
    const device = this.devices.find((d) => d.id === match[1]);
    if (!device || !sameText(hash(key), device.keyHash)) return undefined;
    device.lastSeenAt = new Date(now).toISOString();
    if (now - (this.lastSave.get(device.id) ?? 0) > SEEN_SAVE_MS) {
      this.lastSave.set(device.id, now);
      this.save(this.devices).catch(() => {}); // only the "last seen" time would be lost
    }
    return info(device);
  }

  async revoke(id: string): Promise<DeviceInfo> {
    const device = this.devices.find((d) => d.id === id);
    if (!device) throw new TapnoteError('NOT_FOUND', `No paired device "${id}".`);
    await this.save(this.devices.filter((d) => d !== device));
    return info(device);
  }

  private async save(devices: Device[]): Promise<void> {
    await saveDevices(this.paths, devices);
    this.devices = devices;
  }
}

export async function readDevices(paths: TapnotePaths): Promise<Device[]> {
  const raw = await readJson(paths.devices);
  if (raw === undefined) return [];
  const parsed = DevicesFile.safeParse(raw);
  if (!parsed.success) {
    throw new TapnoteError(
      'INVALID',
      `${paths.devices} is not valid. Delete it and pair your devices again.`,
    );
  }
  return parsed.data.devices;
}

/** Saves the device list and makes sure `.tapnote/.gitignore` keeps it out of git. */
export async function saveDevices(paths: TapnotePaths, devices: Device[]): Promise<void> {
  await ignoreDevicesFile(paths);
  await writeJson(paths.devices, { version: 1, devices });
}

/** Projects set up before pairing existed have a `.gitignore` without `devices.json`. */
async function ignoreDevicesFile(paths: TapnotePaths): Promise<void> {
  let text = '';
  try {
    text = await readFile(paths.gitignore, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (text.split(/\r?\n/).some((line) => line.trim() === 'devices.json')) return;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  await writeFile(paths.gitignore, `${text}${sep}devices.json\n`, 'utf8');
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
