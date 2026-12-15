import { describe, expect, it, vi } from 'vitest';
import { AndroidStudio, Gesture, previewOrigins, ScreenRequest } from '../src/daemon/studio.js';

describe('Live app', () => {
  it('only frames configured web origins, excluding the local dashboard', () => {
    expect(
      previewOrigins(
        [
          'http://localhost:3000',
          'https://dev.example',
          'https://*.example',
          'https://app.example;script-src',
          'http://127.0.0.1:7777',
          'http://localhost:7777',
          'http://localhost:3000/path',
          'file:///tmp',
          'bad',
        ],
        7777,
      ),
    ).toEqual(['http://localhost:3000', 'https://dev.example']);
  });
  it('rejects malformed serials, coordinates and arbitrary inputs', () => {
    for (const serial of ['-a', 'device;', 'a b', ''])
      expect(ScreenRequest.safeParse({ serial }).success).toBe(false);
    const tap = { serial: 'usb', type: 'tap', x: 1, y: 2 };
    for (const patch of [{ x: -1 }, { type: 'shell' }, { y: 2.4 }, { args: ['other'] }])
      expect(Gesture.safeParse({ ...tap, ...patch }).success).toBe(false);
  });
  it('requires a ready device, fresh screen and bounded gestures', async () => {
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x89504e47, 0);
    png.writeUInt32BE(100, 16);
    png.writeUInt32BE(200, 20);
    const run = vi.fn(async (args: string[]) =>
      args[0] === 'devices'
        ? Buffer.from(
            'List of devices attached\r\nusb device model:Test_Phone\r\nemulator-5554 offline\nother unauthorized\n',
          )
        : png,
    );
    const studio = new AndroidStudio(run);
    expect((await studio.devices())[0]?.name).toBe('Test Phone');
    for (const id of ['emulator-5554', 'other', 'unknown'])
      await expect(studio.frame(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(run.mock.calls.every(([args]) => args[0] === 'devices')).toBe(true);
    const tap = { serial: 'usb', type: 'tap' as const, x: 99, y: 199 };
    await expect(studio.input(tap)).rejects.toMatchObject({ code: 'CONFLICT' });
    await studio.frame('usb');
    expect(run).toHaveBeenLastCalledWith(['-s', 'usb', 'exec-out', 'screencap', '-p']);
    await expect(studio.input({ ...tap, x: 100 })).rejects.toMatchObject({ code: 'INVALID' });
    await studio.input(tap);
    expect(run).toHaveBeenLastCalledWith(['-s', 'usb', 'shell', 'input', 'tap', '99', '199']);
    await studio.input({ ...tap, type: 'swipe', endX: 0, endY: 0 });
    expect(run).toHaveBeenLastCalledWith([
      '-s',
      'usb',
      'shell',
      'input',
      'swipe',
      '99',
      '199',
      '0',
      '0',
      '320',
    ]);
    await studio.input({ type: 'back', serial: 'usb' });
    expect(run).toHaveBeenLastCalledWith(['-s', 'usb', 'shell', 'input', 'keyevent', '4']);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000);
    try {
      await expect(studio.input(tap)).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      clock.mockRestore();
    }
  });
});
