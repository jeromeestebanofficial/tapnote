import { type ComponentRef, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TurboModule,
  TurboModuleRegistry,
  useWindowDimensions,
  View,
} from 'react-native';
import { addressFromBundleUrl, formatAddress, parseAddress } from './address.js';
import { TapnoteRequestError } from './client.js';
import { type Frame, viewAtPoint } from './inspect.js';
import {
  buildTarget,
  memoryStorage,
  shortSource,
  TapnoteSession,
  type TapnoteStorage,
  TwoFingerPress,
} from './session.js';
import { type Described, describeFiber, metroSymbolicate, type Symbolicate } from './source.js';

export interface TapnoteProps {
  children?: ReactNode;
  /** Where to keep the address and device key, such as `AsyncStorage`. Without it the app pairs again after a full reload. */
  storage?: TapnoteStorage;
  /** The daemon's address, such as `192.168.1.20:4711`. Default: the computer the JavaScript bundle came from, port 4711. */
  address?: string;
  /**
   * Takes a screenshot of the app for the note, such as
   * `(view) => captureRef(view, { format: 'jpg', quality: 0.8, result: 'data-uri' })` from `react-native-view-shot`.
   */
  captureScreenshot?: (view: ComponentRef<typeof View>) => Promise<string>;
  /** The current route path, such as `/order/42` (Expo Router's `usePathname()`), to tell the page. */
  path?: string;
  /** Set false to disable the overlay in development. Always disabled in release builds. */
  enabled?: boolean;
}

type Mode = 'idle' | 'picking' | 'note' | 'pair';

interface Picked {
  described: Described;
  frame: Frame;
  screenshot?: string;
}

const C = {
  bg: '#0d0e11',
  panel: '#15171c',
  panel2: '#1b1e25',
  line: '#2a2f3a',
  line2: '#373d4b',
  text: '#e9ebef',
  muted: '#8e95a3',
  accent: '#ffd24a',
  ink: '#1d1700',
  green: '#3dd68c',
  red: '#ff6b6b',
};
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
const PLATFORM = `react-native-${Platform.OS}`;

/** Wrap your app's root: `<Tapnote storage={AsyncStorage}><App /></Tapnote>`. Does nothing outside dev builds. */
export function Tapnote(props: TapnoteProps): ReactNode {
  if (typeof __DEV__ === 'undefined' || !__DEV__ || props.enabled === false) return props.children ?? null;
  return <TapnoteOverlay {...props} />;
}

function bundleUrl(): string | undefined {
  try {
    const sourceCode = TurboModuleRegistry.get<{ getConstants(): { scriptURL?: string } } & TurboModule>(
      'SourceCode',
    );
    return sourceCode?.getConstants?.().scriptURL;
  } catch {
    return undefined;
  }
}

function deviceName(): string {
  const c = Platform.constants as { Model?: string; Brand?: string; systemName?: string };
  if (Platform.OS === 'android') return [c.Brand, c.Model].filter(Boolean).join(' ') || 'Android device';
  return c.systemName ? `${c.systemName} device` : `${Platform.OS} device`;
}

function TapnoteOverlay(props: TapnoteProps): ReactNode {
  const { storage, address, captureScreenshot, path } = props;
  const appRef = useRef<ComponentRef<typeof View>>(null);
  const pickId = useRef(0);
  const scriptUrl = useMemo(bundleUrl, []);
  const symbolicate = useMemo<Symbolicate | undefined>(() => {
    const m = scriptUrl ? /^https?:\/\/[^/]+\//.exec(scriptUrl) : null;
    return m ? metroSymbolicate(m[0]) : undefined;
  }, [scriptUrl]);
  const session = useMemo(
    () =>
      new TapnoteSession(
        storage ?? memoryStorage(),
        (address && parseAddress(address)) || addressFromBundleUrl(scriptUrl),
      ),
    [storage, address, scriptUrl],
  );

  const [state, setState] = useState(session.state);
  const visits = session.visits;
  useEffect(() => {
    void visits.change(path, session.state === 'paired' ? session.client : undefined);
  }, [visits, path, session]);
  const [mode, setMode] = useState<Mode>('idle');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [highlight, setHighlight] = useState<Frame | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const say = useCallback((text: string, error = false) => {
    setToast({ text, error });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), error ? 5000 : 2500);
  }, []);

  useEffect(() => {
    let live = true;
    session.load().then((s) => live && setState(s));
    return () => {
      live = false;
      pickId.current++;
      clearTimeout(toastTimer.current);
    };
  }, [session]);

  const startPicking = useCallback(() => {
    if (session.state !== 'paired') {
      setMode('pair');
      return;
    }
    setPicked(null);
    setMode('picking');
    session.refresh().then((next) => {
      setState(next);
      if (next === 'unpaired') {
        pickId.current++;
        setHighlight(null);
        setMode((current) => (current === 'picking' ? 'pair' : current));
      }
    });
  }, [session]);

  const twoFinger = useMemo(() => new TwoFingerPress(startPicking), [startPicking]);
  useEffect(() => () => twoFinger.cancel(), [twoFinger]);
  const onTouches = (e: GestureResponderEvent) => {
    if (mode !== 'idle') return;
    twoFinger.touches(e.nativeEvent.touches.map((t) => ({ x: t.pageX, y: t.pageY })));
  };

  const pick = async (x: number, y: number) => {
    const id = ++pickId.current;
    const hit = await viewAtPoint(appRef.current, x, y);
    if (pickId.current !== id) return;
    if (!hit) {
      say('Nothing found there. Try again, or tap Cancel.', true);
      return;
    }
    setHighlight(hit.frame);
    const described = await describeFiber(hit.fiber, symbolicate);
    if (pickId.current !== id) return;
    let screenshot: string | undefined;
    if (captureScreenshot && appRef.current) {
      try {
        screenshot = normalizeImage(await captureScreenshot(appRef.current));
      } catch {
        // a note without a screenshot is still useful
      }
    }
    if (pickId.current !== id) return;
    setHighlight(null);
    setPicked({ described, frame: hit.frame, ...(screenshot ? { screenshot } : {}) });
    setMode('note');
  };

  const send = async (text: string, next: boolean, linkTo?: string) => {
    if (!picked) return;
    const target = buildTarget(picked.described, session.pages, { platform: PLATFORM, path });
    try {
      const id = await session.client.addNote({
        text,
        target,
        next,
        ...(linkTo ? { linkTo } : {}),
        ...(picked.screenshot ? { screenshot: picked.screenshot } : {}),
      });
      setMode('idle');
      setPicked(null);
      say(next ? `Note #${id} is next in the queue.` : `Note #${id} added to the queue.`);
    } catch (e) {
      if (e instanceof TapnoteRequestError && e.needsPairing) {
        setState(await session.refresh());
        setMode('pair');
      }
      say((e as Error).message, true);
    }
  };

  return (
    <View
      style={s.fill}
      onTouchStart={onTouches}
      onTouchMove={onTouches}
      onTouchEnd={onTouches}
      onTouchCancel={() => twoFinger.cancel()}
    >
      <View
        ref={appRef}
        style={s.fill}
        collapsable={false}
        onTouchStart={(event) => {
          if (!path || session.state !== 'paired' || mode !== 'idle') return;
          const { pageX, pageY } = event.nativeEvent;
          visits.touch(viewAtPoint(appRef.current, pageX, pageY, 350).then((hit) => hit?.label));
        }}
      >
        {props.children}
      </View>

      {highlight && (
        <View
          pointerEvents="none"
          style={[
            s.highlight,
            { left: highlight.left, top: highlight.top, width: highlight.width, height: highlight.height },
          ]}
        />
      )}

      {mode === 'picking' && (
        <View
          style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true}
          onResponderRelease={(e) => void pick(e.nativeEvent.locationX, e.nativeEvent.locationY)}
        >
          <View style={s.banner} pointerEvents="box-none">
            <Text style={s.bannerText}>Tap the element to leave a note on</Text>
            <Pressable
              onPress={() => {
                pickId.current++;
                setHighlight(null);
                setMode('idle');
              }}
              hitSlop={8}
            >
              <Text style={s.bannerCancel}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}

      {mode === 'idle' && <Bubble state={state} onPress={startPicking} onLongPress={() => setMode('pair')} />}

      {mode === 'note' && picked && (
        <NotePanel
          picked={picked}
          pages={session.pages}
          page={buildTarget(picked.described, session.pages, { platform: PLATFORM, path }).page}
          onCancel={() => {
            setMode('idle');
            setPicked(null);
          }}
          onSend={send}
        />
      )}

      {mode === 'pair' && (
        <PairPanel
          address={formatAddress(session.address)}
          onCancel={() => setMode('idle')}
          onPair={async (addr, code) => {
            await session.pair({ address: addr, code, name: deviceName(), platform: PLATFORM });
            setState(session.state);
            setMode('idle');
            say(session.project ? `Paired with ${session.project}.` : 'Paired.');
          }}
        />
      )}

      {toast && (
        <View pointerEvents="none" style={[s.toast, toast.error && { borderColor: C.red }]}>
          <Text style={s.toastText}>{toast.text}</Text>
        </View>
      )}
    </View>
  );
}

/** The data URL the daemon wants. `react-native-view-shot` gives one with `result: 'data-uri'`. */
function normalizeImage(image: string): string | undefined {
  if (image.startsWith('data:image/')) return image;
  if (/^[A-Za-z0-9+/=\s]+$/.test(image)) return `data:image/png;base64,${image.replace(/\s/g, '')}`;
  return undefined;
}

function Bubble(props: { state: string; onPress: () => void; onLongPress: () => void }): ReactNode {
  const { width, height } = useWindowDimensions();
  const [pos, setPos] = useState({ right: 16, bottom: 96 });
  const start = useRef(pos);
  const current = useRef(pos);
  const right = Math.min(pos.right, Math.max(0, width - 48));
  const bottom = Math.min(pos.bottom, Math.max(0, height - 80));
  current.current = { right, bottom };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 8,
        onPanResponderGrant: () => {
          start.current = current.current;
        },
        onPanResponderMove: (_e, g) =>
          setPos({
            right: Math.max(0, start.current.right - g.dx),
            bottom: Math.max(0, start.current.bottom - g.dy),
          }),
      }),
    [],
  );
  const dot = props.state === 'paired' ? C.green : props.state === 'unreachable' ? C.red : C.muted;
  return (
    <View style={[s.bubbleWrap, { right, bottom }]} {...responder.panHandlers}>
      <Pressable
        onPress={props.onPress}
        onLongPress={props.onLongPress}
        accessibilityRole="button"
        accessibilityLabel="tapnote: leave a note"
        style={s.bubble}
      >
        <Text style={s.bubbleText}>T</Text>
        <View style={[s.bubbleDot, { backgroundColor: dot }]} />
      </Pressable>
    </View>
  );
}

function NotePanel(props: {
  picked: Picked;
  pages: { id: string; name: string }[];
  page: string | undefined;
  onCancel: () => void;
  onSend: (text: string, next: boolean, linkTo?: string) => Promise<void>;
}): ReactNode {
  const [text, setText] = useState('');
  const [linkTo, setLinkTo] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const { described } = props.picked;
  const where = shortSource(described);
  const send = async (next: boolean) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    await props.onSend(text.trim(), next, linkTo);
    setBusy(false);
  };
  const others = props.pages.filter((p) => p.id !== props.page);
  return (
    <Sheet onCancel={props.onCancel}>
      <Text style={s.title}>{described.component ?? 'Element'}</Text>
      {(where || described.selector) && (
        <Text style={s.meta} numberOfLines={2}>
          {[where, described.selector].filter(Boolean).join('  ·  ')}
        </Text>
      )}
      <TextInput
        style={s.input}
        value={text}
        onChangeText={setText}
        placeholder="What should happen here?"
        placeholderTextColor={C.muted}
        multiline
        maxLength={4000}
        autoFocus
      />
      {others.length > 0 && (
        <>
          <Text style={s.label}>Connect to page</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {others.map((p) => (
              <Pressable
                key={p.id}
                onPress={() => setLinkTo(linkTo === p.id ? undefined : p.id)}
                style={[s.chip, linkTo === p.id && s.chipOn]}
              >
                <Text style={[s.chipText, linkTo === p.id && { color: C.ink }]}>{p.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}
      <View style={s.row}>
        <Button label="Cancel" onPress={props.onCancel} />
        <Button label="Send now" onPress={() => send(true)} disabled={!text.trim() || busy} />
        <Button label="Add to queue" primary onPress={() => send(false)} disabled={!text.trim() || busy} />
      </View>
    </Sheet>
  );
}

function PairPanel(props: {
  address: string;
  onCancel: () => void;
  onPair: (address: string, code: string) => Promise<void>;
}): ReactNode {
  const [address, setAddress] = useState(props.address);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pair = async () => {
    if (busy || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      await props.onPair(address, code);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet onCancel={props.onCancel}>
      <Text style={s.title}>Pair with tapnote</Text>
      <Text style={s.meta}>
        On your computer run <Text style={s.code}>tapnote pair</Text> or click Devices in the Inbox, then type
        the code.
      </Text>
      <Text style={s.label}>Address</Text>
      <TextInput
        style={[s.input, s.single]}
        value={address}
        onChangeText={setAddress}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <Text style={s.label}>Pairing code</Text>
      <TextInput
        style={[s.input, s.single, s.codeInput]}
        value={code}
        onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        placeholder="123456"
        placeholderTextColor={C.muted}
        autoFocus
        onSubmitEditing={pair}
      />
      {error && <Text style={s.error}>{error}</Text>}
      <View style={s.row}>
        <Button label="Cancel" onPress={props.onCancel} />
        <Button
          label={busy ? 'Pairing…' : 'Pair'}
          primary
          onPress={pair}
          disabled={code.length !== 6 || busy}
        />
      </View>
    </Sheet>
  );
}

function Sheet(props: { children: ReactNode; onCancel: () => void }): ReactNode {
  return (
    <View style={StyleSheet.absoluteFill}>
      <Pressable style={[StyleSheet.absoluteFill, s.scrim]} onPress={props.onCancel} />
      <KeyboardAvoidingView behavior="padding" style={s.sheetWrap} pointerEvents="box-none">
        <ScrollView
          style={{ flexGrow: 0 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.sheet}
        >
          {props.children}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function Button(props: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}): ReactNode {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      style={[s.button, props.primary && s.buttonPrimary, props.disabled && { opacity: 0.45 }]}
    >
      <Text style={[s.buttonText, props.primary && { color: C.ink }]}>{props.label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  highlight: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: C.accent,
    backgroundColor: 'rgba(255,210,74,0.12)',
    borderRadius: 4,
  },
  banner: {
    position: 'absolute',
    top: 48,
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: C.panel,
    borderColor: C.accent,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: { color: C.text, fontSize: 14, flexShrink: 1 },
  bannerCancel: { color: C.accent, fontSize: 14, fontWeight: '600', marginLeft: 12 },
  bubbleWrap: { position: 'absolute' },
  bubble: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: C.accent,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  bubbleText: { color: C.ink, fontSize: 20, fontWeight: '800' },
  bubbleDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: C.accent,
  },
  scrim: { backgroundColor: 'rgba(0,0,0,0.45)' },
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.panel,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderColor: C.line,
    borderWidth: 1,
    padding: 18,
    paddingBottom: 28,
    gap: 8,
  },
  title: { color: C.text, fontSize: 17, fontWeight: '700' },
  meta: { color: C.muted, fontSize: 12, fontFamily: mono },
  code: { color: C.accent, fontFamily: mono },
  label: { color: C.muted, fontSize: 12, marginTop: 6 },
  input: {
    backgroundColor: C.panel2,
    borderColor: C.line2,
    borderWidth: 1,
    borderRadius: 10,
    color: C.text,
    fontSize: 15,
    minHeight: 84,
    padding: 12,
    textAlignVertical: 'top',
  },
  single: { minHeight: 0, paddingVertical: 10 },
  codeInput: { fontFamily: mono, fontSize: 22, letterSpacing: 6 },
  chip: {
    borderColor: C.line2,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 8,
  },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipText: { color: C.text, fontSize: 13 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 10 },
  button: {
    borderColor: C.line2,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  buttonPrimary: { backgroundColor: C.accent, borderColor: C.accent },
  buttonText: { color: C.text, fontSize: 14, fontWeight: '600' },
  error: { color: C.red, fontSize: 13 },
  toast: {
    position: 'absolute',
    bottom: 40,
    alignSelf: 'center',
    maxWidth: '90%',
    backgroundColor: C.panel,
    borderColor: C.green,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  toastText: { color: C.text, fontSize: 14 },
});
