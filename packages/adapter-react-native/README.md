# @tapnote/react-native

Leave a note on an element in a React Native or Expo development app. The wrapper renders only its children in release builds.

## Install

[Build Tapnote](https://github.com/jeromeestebanofficial/tapnote#install-tapnote-from-source), then run this from the Tapnote checkout root.

```bash
pnpm --dir packages/adapter-react-native pack --pack-destination ../../dist
```

In your app folder, install the archive. This assumes the app and Tapnote checkout are siblings.

```bash
npm install ../tapnote/dist/tapnote-react-native-0.1.0.tgz
```

Run `tapnote init` once in the project and `tapnote start --open` to open the dashboard.

## Usage

Wrap the root of the app. No native module is required for pairing or picking.

```tsx
import { Tapnote } from '@tapnote/react-native';

export default function Root() {
  return <Tapnote><App /></Tapnote>;
}
```

1. Run `tapnote init` in your app folder once. Start the daemon with `tapnote start`.
2. Run `tapnote pair` in another terminal or open **Devices** in the Inbox.
3. Tap **T**, confirm the address and enter the six-digit code. Hold **T** to change the pairing later. Without a storage provider, a full reload requires pairing again.
4. Drag **T** to move it. Tap it or hold two fingers still for 600 ms, then tap the element. Enter a note and choose **Add to queue** or **Send now**. Send now gives the note priority after the current job.

The default address uses the Metro host and port 4711. For Android over USB run `tapnote android` and use `address="127.0.0.1:4711"`. An Android emulator can also use `10.0.2.2:4711`. For Wi-Fi, use `tapnote start --lan` and the address it prints. LAN traffic uses plain HTTP. Only use a trusted network.

## Optional integrations

- Pass `storage={AsyncStorage}` from your app's storage package to remember the device key and daemon address. Remove a device from **Devices** to revoke that key.
- Pass `captureScreenshot={view => captureRef(view, { format: 'jpg', quality: 0.8, result: 'data-uri' })}` with `captureRef` from `react-native-view-shot`. This captures the entire wrapped app. Leave it off for screens with sensitive content.
- For Expo Router, pass `path={usePathname()}` from a layout wrapping the route slot. For React Navigation, use the active screen name as a path.

```tsx
import { useState } from 'react';
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { Tapnote, navigationPath } from '@tapnote/react-native';

export function Root() {
  const ref = useNavigationContainerRef();
  const [path, setPath] = useState<string>();
  const update = () => setPath(navigationPath(ref.getRootState()));
  return (
    <Tapnote path={path}>
      <NavigationContainer ref={ref} onReady={update} onStateChange={update}>
        <AppNavigator />
      </NavigationContainer>
    </Tapnote>
  );
}
```

Create matching routes such as `/Pay` and `/Receipt` in Flow Studio. With recording enabled, navigation between known pages creates a link. A recent accessibility label or test ID can supply the trigger. Query strings and fragments are excluded.

Picking relies on the development renderer's inspector. Source locations come from React 18 debug metadata or React 19 stacks mapped by Metro. When mapping is unavailable, the component path may be the only location available.
