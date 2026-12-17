# tapnote

[![CI on GitHub Actions](docs/badges/ci.svg)](https://github.com/jeromeestebanofficial/tapnote/actions/workflows/ci.yml)
[![License: MIT](docs/badges/license.svg)](LICENSE)

**Point at any element in your running app, say what should happen, and your AI coding agent builds it.**

![Tapnote highlights Tuluyan’s rent dropdown and opens a draft note asking for a custom amount option.](docs/screenshots/note.png)

tapnote runs next to your app while you develop. You right-click a button (or long-press it on a phone), write a note like *"ask for confirmation before charging the card"*, and the note joins a queue. Claude Code, Codex or another agent works through the queue one note at a time, with the selected element and available component, file and line information. When one note is done, it starts the next.

tapnote also keeps a **flow map** of your app (`.tapnote/flow.json`): which pages exist and how users move between them. Your agent reads it before changing code, so every change fits the flow you agreed on.

> **Early release (v0.2).** The CLI, daemon, MCP server, background runner, Inbox and Flow Studio are stable enough for daily use. Expect breaking changes before 1.0. See the [roadmap](docs/ROADMAP.md) and [changelog](CHANGELOG.md).

[Install Tapnote](#install-tapnote-from-npm) · [Choose your framework](#choose-your-project) · [Send a note](#send-your-first-note) · [Troubleshooting](#troubleshooting)

## Packages

| Package | What it is |
|---|---|
| [`tapnote`](packages/tapnote) | CLI, daemon, MCP server, background runner and the web dashboard |
| [`@tapnote/web`](packages/adapter-web) | Vite plugin, Next.js helper and Babel plugin for web apps |
| [`@tapnote/react-native`](packages/adapter-react-native) | Picker for React Native and Expo development builds |
| [`tapnote_flutter`](packages/tapnote_flutter) | Picker for Flutter debug builds |

---

## How it works

```
 Your app (dev mode)            Your computer                        Your AI agent
┌────────────────────┐   ┌──────────────────────────────┐   ┌────────────────────┐
│ tapnote adapter    │──▶│ tapnote daemon (tapnote)     │◀─▶│ Claude Code        │
│ right-click / tap  │   │  • note queue, auto-next     │MCP│ Codex              │
│ element + file:line│   │  • .tapnote/flow.json        │or │ any MCP agent      │
│ + screenshot       │   │  • localhost only, token auth│CLI│                    │
└────────────────────┘   └──────────────────────────────┘   └────────────────────┘
```

The queue and screenshots live on your machine. Your chosen coding agent may send project context to its provider. Review notes and attachments before submitting them.

## Getting started

### Install Tapnote from npm

With **Node.js 22+** installed, run

```bash
npm install -g tapnote
tapnote --version
```

Install your app’s dependencies, then [open the dashboard](#open-your-dashboard). You can collect notes without an agent. To apply changes, sign in to Claude Code, Codex CLI or another MCP-compatible agent.

### Install Tapnote from source

To work on Tapnote itself, use a checkout with repository access, **Node.js 22+**, npm and **pnpm 11**.

```bash
git clone https://github.com/jeromeestebanofficial/tapnote.git
cd tapnote
pnpm install --frozen-lockfile
pnpm build
cd packages/tapnote
npm link
tapnote --version
```

Already have the checkout? Start with `pnpm install` in its root. Keep the checkout in place because `npm link` points the CLI at it. On Windows, you can skip `npm link` and use **Open tapnote.cmd** from the built checkout for dashboard tasks.

### Choose your project

Look at your app's `package.json` → `scripts.dev`. A React app running `next dev` uses the Next.js instructions. A React app running `vite` uses the Vite instructions.

| Your app | What to add | How to launch |
|---|---|---|
| [Next.js App Router or Pages Router](#nextjs) | Nothing for a supported managed run | **Run project** |
| [React, Vue, Svelte, Preact or vanilla JS with Vite](#vite) | Web adapter and one plugin in your Vite config | **Run project** or your dev server |
| [Plain HTML or another web server](#plain-html-and-other-web-servers) | One development script and an allowed origin | Your local HTTP server |
| [Flutter web](#flutter-web) | Flutter package and `TapnoteLive` | **Run project** |
| [Flutter mobile or desktop](#flutter-mobile-and-desktop) | Flutter package and `Tapnote` | Debug build and pairing code |
| [React Native or Expo](#react-native-and-expo) | React Native adapter and `<Tapnote>` | Development build and pairing code |
| [Other apps](#other-apps) | Nothing | Inbox screenshot or text note |

### Open your dashboard

Choose **one** of these paths. Only run projects you trust. **Run project** executes the project's local build scripts.

- **Terminal (npm or source)** — Run `tapnote init` once per project. Keep `tapnote start --open` running while you work.
- **Windows launcher (source checkout only)** — Open **Open tapnote.cmd**, select **your app folder**, then choose **Start or open** to initialize it and open the dashboard. Choose **Run project** instead if the app is ready for a managed launch.

```bash
cd path/to/my-app
tapnote init
tapnote start --open
```

The folder containing `.tapnote/` is the project root. Run setup commands in a second terminal. Only the Flutter path dependency examples assume a Tapnote checkout beside your app folder.

## Framework setup

### Next.js

**Automatic setup** works with Next.js client instrumentation. Tested with Next.js 16.1.6 and React 19.2.3 on both routers.

1. Check that your app has a dev script starting with `next dev`. Stop any separately started copy of that server so Tapnote can launch it.
2. In **Live app → Web**, click **Run project**. Wait for **Picker installed** and **Connected**.
3. Click **Pick element**, then click a button or heading in the preview. The floating form should open. [Send your first note](#send-your-first-note).

No adapter install or layout edit is needed for this path. Tapnote temporarily creates `instrumentation-client.js` beside `app/` or `pages/`, including under `src/`. It loads the picker only inside a development frame. Click **Stop** before committing to remove the unchanged file. If you edit it, Tapnote keeps it.

**Manual setup** is useful if you already have a client instrumentation file, your Next.js version lacks that hook, or you want picking in a standalone browser tab. Tapnote leaves existing instrumentation alone.

1. From your Next.js app folder, install the web adapter as a regular dependency because your layout imports it during production builds.

   ```bash
   npm install @tapnote/web
   ```

2. Wrap your existing config in `next.config.mjs`. Keep your current options.

   ```js
   import { withTapnote } from '@tapnote/web/next';

   const nextConfig = { /* existing options */ };
   export default withTapnote(nextConfig);
   ```

3. Import the component in the server-rendered root layout (`app/layout.tsx` or `src/app/layout.tsx`) or in `pages/_document.tsx`. Place it inside the layout's `<head>` or the Pages Router's `<Head>`.

   ```tsx
   import { TapnoteScript } from '@tapnote/web/next';

   // Inside the existing head
   <TapnoteScript />
   ```

4. Restart `npm run dev`. The wrapper registers localhost and 127.0.0.1 on port 3000 or `PORT`. For a different fixed port, use `withTapnote(nextConfig, { port: 3001 })`. [Open the running app](#open-a-server-you-started-yourself).

### Vite

For **React, Vue, Svelte, Preact or vanilla JS** served by Vite, run this in the app folder.

```bash
npm install -D @tapnote/web
```

In `vite.config.ts` or `vite.config.js`, import `tapnote` and add `tapnote()` to the existing plugin list. Keep the rest of your config. For example, a React config looks like this.

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { tapnote } from '@tapnote/web/vite';

export default defineConfig({
  plugins: [tapnote(), react()],
});
```

| Framework | Plugin list using your existing framework import |
|---|---|
| React | `[tapnote(), react()]` |
| Vue | `[tapnote(), vue()]` |
| Svelte | `[tapnote(), svelte()]` |
| Preact | `[tapnote(), preact()]` |
| Vanilla JS or HTML served by Vite | `[tapnote()]` |

Restart Vite after changing the config. Use **Live app → Run project** if the dev script starts with `vite`, or run `npm run dev` and [open the server yourself](#open-a-server-you-started-yourself). The plugin adds the development overlay, registers the server origin and tags JSX/TSX elements with source locations. You don't need a second script tag.

### Plain HTML and other web servers

Use this for static HTML, server-rendered templates, or React and Vue apps that do not use Vite or Next.js. You only need a local HTTP server and a way to add a script to the development page.

1. Serve your site's **public folder** locally. For a plain site with `public/index.html` and Python 3 installed, run this from the app folder. Avoid serving the project root containing `.tapnote/`.

   ```bash
   python -m http.server 8080 --bind 127.0.0.1 --directory public
   ```

2. In `.tapnote/config.json`, add your **app origin** to `allowedOrigins`. Preserve other settings and trusted entries. For this example, the relevant field looks like this.

   ```json
   {
     "allowedOrigins": ["http://127.0.0.1:8080"]
   }
   ```

3. Add this tag before `</body>` in your **development-only** HTML or template. Use the **Tapnote daemon port** here (default `4711`). Keep `crossorigin="anonymous"`. Exclude the tag from production.

   ```html
   <script src="http://127.0.0.1:4711/tapnote.js" crossorigin="anonymous" async></script>
   ```

4. [Open the running app](#open-a-server-you-started-yourself) at `http://127.0.0.1:8080`. Opening the HTML file directly with `file://` won't work.

Optional attribution helps an agent find the right template when there is no framework metadata.

```html
<button data-tapnote-component="PayButton" data-tapnote-source="public/index.html:42">
  Pay now
</button>
```

### Open a server you started yourself

After adding an origin, reload the dashboard so the browser allows the preview. Choose **Live app → Web**, enter the app URL and click **Open**. Wait for **Connected**, then use **Pick element**. In a standalone tab with the manual overlay, hold **Alt** and right-click an element or use the yellow bubble.

### Flutter web

Add the local Flutter package under the existing `dependencies` in `pubspec.yaml`. Adjust the path relative to that file if your Flutter app lives in a subfolder. Then run `flutter pub get`.

```yaml
dependencies:
  tapnote_flutter:
    path: ../tapnote/packages/tapnote_flutter
```

For a GoRouter app, import `package:flutter/foundation.dart` and `package:tapnote_flutter/tapnote_flutter.dart`. In your root widget's `build` method, use the same router for the app and the inspector.

```dart
final app = MaterialApp.router(routerConfig: router);
if (!kDebugMode || !kIsWeb) return app;
return TapnoteLive(
  package: 'my_app', // name from pubspec.yaml
  sourceRoot: 'lib', // use 'app/lib' if .tapnote is above app/
  port: const int.fromEnvironment('TAPNOTE_PORT', defaultValue: 4711),
  router: router.routerDelegate,
  path: () => router.state.uri.path,
  child: app,
);
```

Click **Run project**. Tapnote passes its port to Flutter. Wait for **Connected**, then pick a widget. See [Flutter web setup](packages/tapnote_flutter/README.md#flutter-web-in-live-app) if you start Flutter yourself.

### Flutter mobile and desktop

Add the same [Flutter package](#flutter-web) and import `package:tapnote_flutter/tapnote_flutter.dart`. In your existing `MaterialApp`, wrap the child with the picker. If you already have a builder, wrap its result.

```dart
builder: (context, child) => Tapnote(child: child!),
```

Run `flutter run` in debug mode. Open **Devices** in the dashboard, tap the yellow bubble in the app and enter the pairing code. Tap the bubble again and select a widget. See [Flutter device setup](packages/tapnote_flutter/README.md#setup) for USB, Wi-Fi and emulator addresses.

### React Native and Expo

Install the React Native adapter from your app folder.

```bash
npm install @tapnote/react-native
```

Wrap your existing app at the entry point. In Expo Router, wrap the root layout's `<Slot />` or navigator instead of `<App />`.

```tsx
import { Tapnote } from '@tapnote/react-native';
import App from './App';

export default function Root() {
  return <Tapnote><App /></Tapnote>;
}
```

Start your development build as usual. In the dashboard, open **Devices**. Tap **T** in your app, confirm the address and enter the six-digit code. Tap **T** again to pick an element. See [React Native and Expo setup](packages/adapter-react-native/README.md#usage) for device networking and optional screenshots.

### Other apps

Use **Inbox → + Screenshot** or paste an image. Drag a box, choose **Attach**, and add the file or component if known. This works without an adapter. For Android devices you can also [annotate a mirrored screen](#android).

### Build adapter archives

To test unpublished changes, run the command for your adapter from the **Tapnote checkout root**. Each command builds and packs the adapter locally without publishing it.

```bash
# React, Vue, Svelte, Preact, vanilla Vite or manual Next.js
pnpm --dir packages/adapter-web pack --pack-destination ../../dist

# React Native or Expo
pnpm --dir packages/adapter-react-native pack --pack-destination ../../dist
```

From your app folder, run `npm install /path/to/archive.tgz` with the archive path printed by the pack command. Keep the archive accessible to everyone who installs your app.

## Send your first note

If you want to test capture without editing files, pause the queue before submitting.

1. In **Live app**, wait for **Connected**. Choose **Pick element** and click a visible button. On mobile, use the paired picker.
2. Check the highlighted element and any attached screenshot. Try *“Disable Save while the request is pending, and show an error if it fails.”* Choose **Add to queue** or press **Ctrl + Enter**.
3. Open **Show queue** or **Inbox**. A queued note confirms capture works.
4. To have an agent edit the code, open **Agents** and select **Connect & auto-run** for Codex or **Start worker** for a configured worker such as Claude Code. Wait for **Listening** and resume the queue if paused. Check **Needs answer** for questions and **Done** for results. [More agent options](#two-ways-to-run-your-agent).

For everyday use, `tapnote start --run-project` launches a supported project and opens Live App. Run `tapnote autorun on` once to make that the default for this project. Skip one launch with `tapnote start --no-run-project` or disable it with `tapnote autorun off`.

### Troubleshooting

| What you see | What to check |
|---|---|
| Package lookup returns 404 | Use the [source installation](#install-tapnote-from-source) and local adapters. Run `tapnote --version` to check the linked CLI. |
| “Choose an origin” | Match the app's scheme, host and port exactly. `localhost` and `127.0.0.1` are different origins. Omit paths and trailing slashes. Reload the dashboard after changes. |
| Preview loads but **Pick element** stays disabled | Check the framework steps above. Restart the dev server after setup. For manual HTML, verify the script uses the daemon port and includes `crossorigin`. |
| Next.js reports an external server | Stop that server and use **Run project**, or follow the manual Next.js setup. |
| The page refuses to load in a frame | Use the manual overlay in a standalone development tab if permitted by the app's security policy. |
| A note has a selector but no file or line | Source metadata varies by framework and compiler. Add the file path in the note or use the optional HTML attributes above. |
| A note stays queued | Check that the queue is running and an agent is **Listening**. A registered or idle MCP connection alone does not process notes. |

## Live App Studio

Start the daemon, run `tapnote open` and choose **Live app**. The queue beside the preview is the same Inbox, including replies, filters and drafts. **Split** shows web and Android together. Narrow screens put the queue below the previews.

![Live App Studio running the Tuluyan Next.js homepage with the picker installed and auto-refresh enabled.](docs/screenshots/live-app.png)

### Web

**Browser** fills the viewer at native size. **Show queue** brings back the sidebar. Use **Full window** for more room and **Exit full window** to return. Desktop, Tablet and Mobile keep their fixed viewport sizes.

Use **−** and **+** beside the viewport options to zoom the running project. Click the percentage to reset to 100% in Browser or fit a device preview to the viewer. Scroll to reach the edges of a magnified device preview. Changing viewport resets the zoom.

Right-click an element or use **Pick element**. Drag the note by its heading to move it out of the way. Choose **Frontend** for layout and interaction details, **Backend** for API, data and permission requirements, or **Full stack** for both. Describe how to verify the result in **Acceptance criteria**. Optional details and test requests go to the coding worker as part of the note. Review the screenshot before sending. Flutter widget crops are opt-in when available.

On Windows open **Open tapnote.cmd**, browse to a trusted project folder and click **Run project**. In an existing dashboard use **Live app → Run project**. This executes local build scripts on your computer. No agent prompt is required. The runner looks for Flutter or a Vite / Next.js npm dev script at the root or under `app`, `web` or `frontend`. Install the project's toolchain and dependencies first.

Tapnote uses the first configured local HTTP origin on a nonprivileged port. Projects with no configured origins need no setup: Tapnote runs them on `localhost` at their usual port (the port in the `dev` script or `vite.config`, else 3000 for Next.js and 5173 for Vite), and uses that address only while the server runs. If that port is busy, it picks the project's own free port between 51000 and 60999 instead. **Stop** only stops a server Tapnote launched. An existing external server keeps its own reload controls. **Auto-refresh** batches edits in watched source directories and waits for running notes to finish. Flutter previews reload after a successful rebuild. Turn it off to avoid losing unsaved input during edits.

For a manually started server, follow the [framework setup](#framework-setup) and [open its URL](#open-a-server-you-started-yourself).

Switching to Inbox, Flow or Android keeps the same web preview loaded, including its current route, scroll position and unsent form input. Live App remembers the last allowed URL per project in this browser, including navigation reported by the overlay. Reloading the dashboard or reopening it at the same address restores that route in a fresh preview. **Close** forgets it. Removing the origin from the allowlist or losing dashboard authorization also unloads the preview.

If the app blocks framing, use its own browser tab with the overlay. An app without the overlay can still be previewed if it allows framing.

### Android

Install Android SDK platform-tools and set `ANDROID_HOME` or put `adb` on PATH. Start an emulator or connect a phone and authorize USB debugging. Choose **Android → Refresh**, select the device and press **Start**. This shares the entire screen, including notifications, with the local dashboard.

- In **Annotate**, drag a box to select a region or click to select the full screen. Review the crop, attach it and submit the note. You can add a file or component before sending.
- In **Control**, clicks, swipes and **Back** operate the selected device. The preview refreshes through periodic screenshots, so allow time for updates.
- **Stop**, leaving the Android preview or hiding the dashboard tab clears the live screen. Attached drafts remain until removed or submitted.

**Record flow** shares the Flow tab's switch. Navigation between matching routes in `.tapnote/flow.json` is recorded through the web overlay or a paired Flutter or React Native adapter. ADB alone supplies pixels and input. For native source locations, use the adapter's picker inside the running app.

### Redesign one page

![Tapnote’s Redesign page dialog for Tuluyan Home with six style choices, preferences, an optional preview and the Queue redesign button.](docs/screenshots/redesign.png)

In **Live app**, open a connected preview and click **Redesign page** beside **Pick element**. In **Flow**, select a page card and click **Redesign page** in the toolbar. You can also choose the page in the form. For Android screen sharing, choose the matching Flow page.

Choose **Fresh take** for a new composition or pick **Minimal**, **Editorial**, **Bold**, **Compact** or **Warm**. Add preferences such as “Keep the totals visible while scrolling.” You can attach the saved Flow preview after reviewing it. This is optional and may show an earlier version of the page.

Expand **Review agent instructions** to see the request. **Request mockups** sends one note to your usual coding queue; connect a worker under **Agents** if none is active. The agent first builds at least two draft versions of the whole page from your app's own code: copies of the page under a `tapnote-draft` route (for example `app/tapnote-draft/note-<id>/option-1/page.tsx`) that reuse your components, styles, fonts and data, listed in `.tapnote/proposals/note-<id>/drafts.json`. The real page is not touched yet, and drafts are kept out of git through `.git/info/exclude`. The note then waits in **Inbox** with a live preview of each draft from your running dev server. Click **View full page** to inspect one at wide and narrow widths, then **Apply this design**, or type what to change to get revised drafts. Only after you choose does the agent apply it to the real page and delete the drafts; you review the result in Live app. Flutter apps get the same: each draft is a copy of the screen in `lib/tapnote_draft/note_<id>/option_N.dart`, opened in Live app at `/?tapnote-draft=note-<id>-option-N` through a few lines in your app file marked `// tapnote-draft`. Deleting the note also removes the listed draft files (only files inside a `tapnote-draft` or `tapnote_draft` folder). Apps with no web build get static HTML mockups instead, shown without scripts. The [design skill](packages/tapnote/skills/redesign-page/SKILL.md) is included in the note for every agent. It asks the agent to preserve interactions and data, check responsive layouts and verify the rendered result.

### Flow canvas

**Scan routes** discovers source routes and captures previews through a separate local frame. Start your development server and choose **Flow → Scan routes**. Tapnote uses the selected local Live App origin or the first allowed local origin. Progress shows captured pages and component links. Hover over the result for skipped routes. Select a page to reveal shared sidebar and back links. A scan runs independently of passive recording and replaces the captured page images. Cancel ends the scan and retains completed images.

![Tuluyan’s Flow map with 3 pages and 11 links. Gold wires connect listing titles on Home and the View listing button on the Owner dashboard to the Listing page.](docs/screenshots/flow.png)

For web apps with the overlay, the scanner visits local pages and measures links and elements marked with `data-tapnote-to="/destination"`. It uses a real link such as `/listings/sampaguita-house/` to preview a dynamic route like `/listings/:slug`. Each route gets one card. Multiple listing buttons can point to that card from their own positions. Select the source card to reveal shared header and navigation links.

**JavaScript navigation.** Scan routes inspects visible controls for direct click handlers such as `router.push('/dashboard')`, `router.replace('/login')`, `navigate('/orders')` and `window.location.href = '/settings'`. It can also match a template like ``router.push(`/orders/${order.id}`)`` to `/orders/:id`. These links count as **from code**. Tapnote reads the handler without clicking the control. An explicit `data-tapnote-to` takes priority.

**Dynamic pages without visible links.** If a route still has no sample, Tapnote looks for concrete paths in project navigation code, literal collections rendered with `.map()`, and Next.js `generateStaticParams` or `getStaticPaths` declarations. It can follow a relative named import to a local array. It reads source without executing those functions or guessing IDs. A sample provides a preview. A wire also needs a visible source control.

Use a development environment with safe GET routes. The scanner reads up to 100 links per page and expands the preview up to 3,600 CSS pixels tall. IDs available only from an API, hidden controls, redirects, delegated listeners and conditional or minified handlers may still need a live visit or explicit mapping. Run **Scan routes** again after layout changes. Live App preserves scanned previews with pinned links so a different viewport won’t move the pins.

For Flutter web, use `package:tapnote_flutter/scan.dart` in a debug-only branch before initializing production services. When `TapnoteScan.requested` is true, mount `TapnoteScan` with your app package name, a sample router and local fixture data. Keep widget creation tracking on. Reuse the app's own route definitions in the gallery so nested pages are found too.

After refreshing your debug build, click **Scan routes**. Tapnote matches rendered controls to the Dart code that created them. It recognizes navigation calls such as `context.go('/menu')`, `context.pushNamed('receipt')`, simple route arguments and unambiguous local methods. A custom widget can wrap a button or gesture detector. The scan measures its position without executing the callback. Select a link to see whether it came from Dart code. Computed paths, role-dependent actions and controls inside unopened dialogs can still need an explicit `linkFor` override or a manual wire.

Scan routes first. With **Record flow & previews** on, visit pages in **Live App** using the web overlay or Flutter debug web bridge. The latest snapshot of each recognized page is stored locally in `.tapnote/shots/flow/`. Treat these images as sensitive. They can include visible app data. Turn recording off before viewing private content. Select a card to replace or remove a preview.

Drag empty space to pan, scroll to zoom around the pointer, and use **Fit** to find the whole map. Drag a header to move a card. **Arrange** replaces the current layout with a grid. Drag from a button in a preview to its destination card and name the trigger. To adjust a wire, select its label, choose **Move component pin** or **Pin to component**, then click the source component. Pin positions are relative to the captured screen. After a responsive layout change, revisit the link or adjust the pin.

## Run without typing commands on Windows

In a built checkout, double-click **Open tapnote.cmd**. Browse to the project folder and choose **Start or open**. A new project gets a `.tapnote` folder. Port and LAN options apply when starting a new daemon. Leave its window open while you work. Opening an existing project uses its running daemon.

Select **Agents** in the dashboard header. The status shows whether someone is taking notes. An idle MCP session can be connected without requesting work.

For automatic Codex edits, select **Agents → MCP connections → Codex → Connect & auto-run**. If a dashboard worker is listening, choose **Switch to Codex Auto**. Review the project and queue, then confirm once. A signed-in Codex CLI with app-server support is required. Tapnote starts a dedicated MCP session without reopening your editor or sending prompts to a chat.

Wait for **Listening**, then add notes in Live App. Each queued note starts a Codex turn using your account. Idle listening uses no model turns. Check the Inbox for results or **Needs answer**. Closing the browser leaves the listener running.

Enable **Reconnect and listen when Tapnote starts for this project** once to start Codex Auto on future daemon launches, even without a browser. The setting is local to your user profile and project folder. Uncheck it to keep listening just for this run. **Stop Codex Auto** disconnects and turns off automatic startup.

- **Background worker** lets you choose Claude Code, Codex or a configured worker. Check the project, command and queue before pressing **Start worker**. Use **Run one note** for one request, or **Keep listening** until stopped. Hide terminal output keeps the Inbox log available. Stop affects only the dashboard's own worker. Interrupted runs may already have changed files, so review before retrying.
- For manual chat sessions, **Connect Claude Code** adds tapnote to the project's `.mcp.json`. **Register for Codex chat** adds it to `.codex/config.toml`. The entries use absolute paths to this build. Keep them local to this machine. Reopen the trusted project in your agent and approve MCP if prompted. Use **Copy agent prompt** to ask it to take the queue. For other clients use **Copy MCP JSON**. The dashboard shows the client after it completes the MCP handshake.
- **Project tools** previews the route scan without saving, opens device pairing and management, enables ADB reverse on a selected Android device and opens another dashboard. Use **Flow** to apply a scan or download Mermaid and Markdown. **Inbox** supports filtering, replies, requeue, redo of a finished note with feedback, removal, priority, page and destination. Pause and resume are in the header.

The header shows background work and MCP activity separately. Open **Agents → MCP connections** to see each client and the time since its last signal. **Registered · offline** means the project has a configuration entry. **Connected · idle** means the client has opened a session. **Listening** means a request for the next note is pending. **Working** shows the note number held by that session. Multiple sessions with the same name are tracked separately. Status refreshes every three seconds while visible.

Worker startup is explicit. An open dashboard alone does not start a paid agent. If a run reaches an account limit or fails, read **Needs answer** before requeueing.

## Two ways to run your agent

To connect a chat session manually, run the command for your agent from the app folder. On Windows, replace the final `tapnote mcp` with `cmd /c tapnote mcp`. Reopen the project in the agent and approve the connection if prompted.

```bash
claude mcp add tapnote -- tapnote mcp
codex mcp add tapnote -- tapnote mcp
```

| | **Open session** (recommended) | **Background** |
|---|---|---|
| Start | `claude`, then *"work through the tapnote queue"* | `tapnote run` (or `--worker codex`) |
| How | One agent session keeps calling `next_note` | A fresh `claude -p` / `codex exec` process per note |
| Best for | Watching and steering each change | Leaving it to work while you test |
| Note | Long sessions grow; restart it now and then | The agent edits without asking. Review the changes in git. |

The background worker commands live in `.tapnote/config.json` and can be changed or extended:

```json
{
  "port": 4711,
  "autoRun": true,
  "worker": "claude",
  "workers": {
    "claude": { "command": "claude", "args": ["-p", "--permission-mode", "acceptEdits"] },
    "codex": { "command": "codex", "args": ["exec", "--sandbox", "workspace-write", "-"] }
  },
  "allowedOrigins": []
}
```

The note prompt is written to the worker's standard input.

## CLI

With Tapnote running, use another terminal in your app folder to add notes, check progress or answer a question. Replace `12` with the waiting note's ID.

```bash
tapnote add "Ask for confirmation before charging the card" --file src/Order.tsx:88 --component PayButton
tapnote add "Add a Split bill button" --next
tapnote list
tapnote reply 12 "Use a dialog"
```

| Command | What it does |
|---|---|
| `tapnote init` | Set up `.tapnote/` in this project |
| `tapnote` / `tapnote start [--port] [--open] [--lan] [--[no-]run-project]` | Start the daemon (`--open` opens the Inbox, `--lan` lets paired phones on your Wi-Fi connect, `--run-project` starts your app and opens Live App once) |
| `tapnote autorun [on\|off]` | Start your app, open Live App and scan routes into Flow every time `tapnote` starts in this project |
| `tapnote open` | Open the Inbox in your browser |
| `tapnote mcp` | MCP server over stdio, for agents |
| `tapnote run [--worker] [--once] [--quiet]` | Work through the queue in the background |
| `tapnote add <text> [--file] [--component] [--page] [--link-to] [--next]` | Add a note |
| `tapnote list [--status]` | List notes |
| `tapnote reply <id> <answer>` | Answer an agent's question |
| `tapnote requeue <id>` · `remove <id>` | Retry or delete a note |
| `tapnote pause` · `resume` | Stop or restart handing out notes |
| `tapnote pair` | Show a code to pair a phone, emulator or desktop app (Flutter) |
| `tapnote devices [--revoke id]` | List paired devices, or take one's access away |
| `tapnote android` | Let an Android phone on USB reach tapnote (`adb reverse`) |
| `tapnote flow scan [--dry-run]` | Find the pages in your router code (React Router, Next.js, go_router) and add the new ones to the flow map |
| `tapnote flow export [--markdown] [-o file]` | Print the flow map as a Mermaid diagram, or as Markdown with tables of pages and links (for SPEC.md or a README) |

## MCP tools

| Tool | Purpose |
|---|---|
| `next_note` | Claim the next note (waits when the queue is empty) |
| `complete_note` | Mark a note done, with a summary and the files changed |
| `ask_question` | Park an unclear note with a question for the developer |
| `get_flow` | Read the page flow, or the links around one page |
| `list_notes` | List notes by status |

## What lives in your repo

```
.tapnote/
├─ config.json   # commit: port, workers, allowed origins
├─ flow.json     # commit: pages, links and what they should do
├─ notes/        # ignored: your personal queue, one JSON file per note
├─ shots/        # ignored: element screenshots
├─ runtime.json  # ignored: port and access token of the running daemon
└─ devices.json  # ignored: paired devices (hashed keys)
```

## Security

The daemon listens on `127.0.0.1` only, rejects requests addressed to other host names (DNS rebinding), requires a per-session token, and refuses browser requests from any origin you haven't listed in `allowedOrigins`. The web overlay gets the token only when it is loaded by a page from an allowed origin (the Vite plugin and `withTapnote` add your dev server's address). Apps (Flutter) pair once with a code from `tapnote pair` and get a key that can only send notes. `--lan` is opt-in and lets only paired devices in from the network. A random website can't add notes for your agent to run. See [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture notes](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
