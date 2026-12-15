import { afterEach, expect, it, vi } from 'vitest';
import { viewAtPoint } from '../src/inspect.js';
import { buildTarget, memoryStorage, STORAGE_KEYS, TapnoteSession, TwoFingerPress } from '../src/session.js';
import { describeFiber } from '../src/source.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('requires two still fingers and fires once until release', () => {
  vi.useFakeTimers();
  const pick = vi.fn();
  const gesture = new TwoFingerPress(pick);
  const points = [
    { x: 10, y: 20 },
    { x: 40, y: 50 },
  ];
  gesture.touches(points);
  gesture.touches([
    { x: 100, y: 200 },
    { x: 40, y: 50 },
  ]);
  gesture.touches(points);
  vi.advanceTimersByTime(700);
  expect(pick).not.toHaveBeenCalled();
  gesture.touches([]);
  gesture.touches(points);
  vi.advanceTimersByTime(600);
  gesture.touches(points);
  vi.advanceTimersByTime(600);
  expect(pick).toHaveBeenCalledTimes(1);
  gesture.touches([]);
  gesture.touches(points);
  gesture.cancel();
  vi.advanceTimersByTime(600);
  expect(pick).toHaveBeenCalledTimes(1);
});

it('skips unavailable renderers and maps the picked component to a flow target', async () => {
  const root = {};
  const fiber = { type: function PayButton() {}, _debugSource: { fileName: 'src/Pay.tsx', lineNumber: 12 } };
  const frame = { left: 3, top: 8, width: 100, height: 45 };
  const finder = vi.fn((_view, _x, _y, reply) =>
    reply({ closestInstance: fiber, hierarchy: [fiber], frame }),
  );
  vi.stubGlobal('__REACT_DEVTOOLS_GLOBAL_HOOK__', {
    renderers: new Map([
      [
        1,
        {
          rendererConfig: {
            getInspectorDataForViewAtPoint: vi.fn(() => {
              throw new Error('unsupported');
            }),
          },
        },
      ],
      [2, { rendererConfig: { getInspectorDataForViewAtPoint: finder } }],
    ]),
  });
  const hit = await viewAtPoint(root, 11, 22);
  expect(finder).toHaveBeenCalledWith(root, 11, 22, expect.any(Function));
  expect(hit?.frame).toEqual(frame);
  const description = await describeFiber(hit?.fiber);
  const pages = [
    { id: 'pay', name: 'Pay', source: 'src/Pay.tsx' },
    { id: 'order', name: 'Order', route: '/order/:id' },
  ];
  const platform = 'react-native-android';
  expect(buildTarget(description, pages, { platform })).toMatchObject({
    page: 'pay',
    component: 'PayButton',
    source: { line: 12 },
    platform,
  });
  expect(buildTarget(description, pages, { platform, path: '/order/9' }).page).toBe('order');
});

it('times out if the native inspector never replies', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__REACT_DEVTOOLS_GLOBAL_HOOK__', {
    renderers: new Map([[1, { rendererConfig: { getInspectorDataForViewAtPoint: vi.fn() } }]]),
  });
  const hit = viewAtPoint({}, 2, 4);
  vi.advanceTimersByTime(1500);
  expect(await hit).toBeNull();
});

it('never sends a stored device key to a fallback host and clears revoked credentials', async () => {
  const storage = memoryStorage();
  const request = vi.fn(async () => ({ status: 401, text: async () => '{"error":{"message":"revoked"}}' }));
  const session = new TapnoteSession(storage, { host: 'localhost', port: 4711 }, request);
  await storage.setItem(STORAGE_KEYS.key, 'old');
  expect(await session.load()).toBe('unpaired');
  expect(request).not.toHaveBeenCalled();
  await storage.setItem(STORAGE_KEYS.address, 'localhost:4799');
  expect(await session.load()).toBe('unpaired');
  expect(await storage.getItem(STORAGE_KEYS.key)).toBe('');
  expect(session.client.key).toBeUndefined();
});
