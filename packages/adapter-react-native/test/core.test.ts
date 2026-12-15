import { describe, expect, it } from 'vitest';
import {
  addressFromBundleUrl,
  describeFiber,
  type Fiber,
  hostHeader,
  pageForFiles,
  pageForPath,
  parseAddress,
  parseFlow,
  parseStack,
  type StackFrame,
  TapnoteClient,
  TapnoteRequestError,
} from '../src/core.js';

describe('addresses', () => {
  it('parses what the developer types', () => {
    expect(parseAddress('127.0.0.1')).toEqual({ host: '127.0.0.1', port: 4711 });
    expect(parseAddress(' http://10.0.2.2:4799/ ')).toEqual({ host: '10.0.2.2', port: 4799 });
    expect(parseAddress('my-pc.local:80')).toEqual({ host: 'my-pc.local', port: 80 });
    expect(parseAddress('')).toBeNull();
    expect(parseAddress('a b')).toBeNull();
    expect(parseAddress('host:70000')).toBeNull();
  });

  it('says 127.0.0.1 in the Host header from the Android emulator', () => {
    expect(hostHeader({ host: '10.0.2.2', port: 4711 })).toBe('127.0.0.1:4711');
    expect(hostHeader({ host: '192.168.1.5', port: 4711 })).toBe('192.168.1.5:4711');
  });

  it('guesses the daemon from the address the bundle came from', () => {
    expect(addressFromBundleUrl('http://10.0.2.2:8081/index.bundle?platform=android')).toEqual({
      host: '10.0.2.2',
      port: 4711,
    });
    expect(addressFromBundleUrl('http://localhost:8081/index.bundle', 4799)).toEqual({
      host: '127.0.0.1',
      port: 4799,
    });
    expect(addressFromBundleUrl('http://192.168.1.20:8081/x').host).toBe('192.168.1.20');
    expect(addressFromBundleUrl(undefined).host).toBe('127.0.0.1');
    expect(addressFromBundleUrl('file:///data/main.jsbundle').host).toBe('127.0.0.1');
  });
});

describe('flow pages', () => {
  const pages = parseFlow({
    pages: [
      { id: 'home', name: 'Home', route: '/' },
      { id: 'order', name: 'Order', route: '/order/:id', source: 'src/screens/OrderScreen.tsx' },
      { id: 'new-order', name: 'New order', route: '/order/new' },
      { id: 'pay', name: 'Pay', source: 'src\\screens\\PayScreen.tsx' },
      { name: 'no id' },
    ],
  });

  it('reads pages and skips broken ones', () => {
    expect(pages.map((p) => p.id)).toEqual(['home', 'order', 'new-order', 'pay']);
    expect(parseFlow(null)).toEqual([]);
  });

  it('matches routes, static before parameters', () => {
    expect(pageForPath(pages, '/order/42?x=1')?.id).toBe('order');
    expect(pageForPath(pages, '/order/new')?.id).toBe('new-order');
    expect(pageForPath(pages, '')?.id).toBe('home');
    expect(pageForPath(pages, '/nothing')).toBeUndefined();
  });

  it('matches source files, nearest first', () => {
    expect(pageForFiles(pages, ['/home/me/app/src/screens/PayScreen.tsx'])?.id).toBe('pay');
    expect(pageForFiles(pages, ['src/ui/Button.tsx', 'src/screens/OrderScreen.tsx'])?.id).toBe('order');
    expect(pageForFiles(pages, ['src/ui/Button.tsx'])).toBeUndefined();
  });
});

describe('stacks', () => {
  it('parses Hermes, V8 and JSC frames with 0-based columns', () => {
    const stack = [
      'Error: react-stack-top-frame',
      '    at exports.jsxDEV (http://10.0.2.2:8081/index.bundle?platform=android&dev=true:1200:30)',
      '    at PayScreen (address at http://10.0.2.2:8081/index.bundle?platform=android:5000:12)',
      '    at http://localhost:8081/index.bundle:7:1',
      '    at anonymous (native)',
      'Card@http://localhost:8081/index.bundle:300:9',
    ].join('\n');
    expect(parseStack(stack)).toEqual([
      {
        methodName: 'exports.jsxDEV',
        file: 'http://10.0.2.2:8081/index.bundle?platform=android&dev=true',
        lineNumber: 1200,
        column: 29,
      },
      {
        methodName: 'PayScreen',
        file: 'http://10.0.2.2:8081/index.bundle?platform=android',
        lineNumber: 5000,
        column: 11,
      },
      { methodName: '', file: 'http://localhost:8081/index.bundle', lineNumber: 7, column: 0 },
      { methodName: 'Card', file: 'http://localhost:8081/index.bundle', lineNumber: 300, column: 8 },
    ]);
  });
});

/** A fiber chain, inner first. */
function chain(...fibers: Fiber[]): Fiber {
  for (let i = 0; i < fibers.length - 1; i++) (fibers[i] as Fiber).return = fibers[i + 1];
  return fibers[0] as Fiber;
}

function PayScreen() {}
function Card() {}
function Pressable() {}
const PayButton = {
  $$typeof: 'memo',
  type: { render: function PayButtonInner() {} },
  displayName: 'PayButton',
};

describe('describing what was tapped', () => {
  it('uses _debugSource (React 18) and skips node_modules', async () => {
    const tapped = chain(
      { type: 'RCTView' },
      {
        type: Pressable,
        _debugSource: { fileName: '/app/node_modules/react-native/Libraries/Button.js', lineNumber: 3 },
      },
      {
        type: PayButton,
        _debugSource: { fileName: '/app/src/PayButton.tsx', lineNumber: 9, columnNumber: 4 },
      },
      { type: Card, _debugSource: { fileName: '/app/src/screens/PayScreen.tsx', lineNumber: 20 } },
      { type: PayScreen },
    );
    expect(await describeFiber(tapped)).toEqual({
      component: 'PayButton',
      source: { file: '/app/src/PayButton.tsx', line: 9, column: 4 },
      selector: 'PayScreen > Card > PayButton > Pressable',
      files: ['/app/src/PayButton.tsx', '/app/src/screens/PayScreen.tsx'],
    });
  });

  it('maps _debugStack (React 19) through the symbolicator', async () => {
    const stack = (line: number) =>
      `Error: react-stack-top-frame\n    at jsxDEV (http://h:8081/index.bundle:1:1)\n    at X (http://h:8081/index.bundle:${line}:5)`;
    const tapped = chain(
      { type: 'RCTView' },
      { type: Pressable, _debugStack: { stack: stack(100) } },
      { type: Card, _debugStack: { stack: stack(200) } },
      { type: PayScreen },
    );
    const sent: StackFrame[] = [];
    const fake = async (frames: StackFrame[]) => {
      sent.push(...frames);
      return frames.map((f) =>
        f.lineNumber === 1
          ? { ...f, file: '/app/node_modules/react/cjs/react-jsx-dev-runtime.development.js' }
          : f.lineNumber === 100
            ? { ...f, file: '/app/node_modules/some-ui/Button.js', lineNumber: 7 }
            : { ...f, file: '/app/src/screens/PayScreen.tsx', lineNumber: 31, column: 6 },
      );
    };
    const described = await describeFiber(tapped, fake);
    expect(sent).toHaveLength(4);
    expect(described.component).toBe('Card');
    expect(described.source).toEqual({ file: '/app/src/screens/PayScreen.tsx', line: 31, column: 7 });
    expect(described.files).toEqual(['/app/src/screens/PayScreen.tsx']);
  });

  it('still gives a component path when Metro cannot be reached', async () => {
    const tapped = chain({ type: 'RCTText' }, { type: Card, _debugStack: { stack: '    at X (u:1:1)' } });
    const described = await describeFiber(tapped, async () => {
      throw new Error('offline');
    });
    expect(described).toEqual({ selector: 'Card', files: [] });
    expect(await describeFiber(null)).toEqual({ files: [] });
  });
});

describe('client errors', () => {
  it('reports an unreachable daemon and HTTP errors', async () => {
    const offline = new TapnoteClient(
      { host: '10.0.2.2', port: 1 },
      {
        fetch: async () => {
          throw new Error('ECONNREFUSED');
        },
      },
    );
    await expect(offline.project()).rejects.toSatisfy(
      (e) => e instanceof TapnoteRequestError && e.unreachable,
    );
    expect(await offline.isRunning()).toBe(false);

    let seen: Record<string, string> = {};
    const unauthorized = new TapnoteClient(
      { host: '10.0.2.2', port: 4711 },
      {
        key: 'k',
        fetch: async (_url, init) => {
          seen = init.headers;
          return {
            status: 401,
            text: async () => JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Pair again.' } }),
          };
        },
      },
    );
    await expect(unauthorized.flow()).rejects.toSatisfy(
      (e) => e instanceof TapnoteRequestError && e.needsPairing && e.message === 'Pair again.',
    );
    expect(seen).toEqual({ host: '127.0.0.1:4711', authorization: 'Bearer k' });
  });
});
