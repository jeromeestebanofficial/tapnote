# @tapnote/web

tapnote for web apps. In development, hold **Alt and right-click** any element (or click the yellow bubble, or press **Alt+Shift+T** and click), write what should happen, and press **Ctrl + Enter**. The note goes to your tapnote queue with:

- the component name (React, Vue, Svelte),
- the source file and line,
- a CSS selector,
- the page from `.tapnote/flow.json` (matched by route),
- a screenshot of the element (best effort: images from other sites can't be drawn, and then the note has no picture).

The overlay itself is served by the tapnote daemon (`tapnote start`). This package only loads it in your dev server and tells the daemon your dev server may talk to it. Nothing is added to production builds.

## Install

First [build Tapnote and open the dashboard](https://github.com/jeromeestebanofficial/tapnote#install-tapnote-from-source). Next.js users can try [automatic setup](#nextjs) without installing this adapter. Plain HTML users can [add a development script](#anything-else).

For Vite or manual Next.js setup, run this from the Tapnote checkout root.

```bash
pnpm --dir packages/adapter-web pack --pack-destination ../../dist
```

From your Vite app folder, install the archive. These examples assume the app and Tapnote checkout are siblings.

```bash
npm install -D ../tapnote/dist/tapnote-web-0.1.0.tgz
```

For manual Next.js setup, use `npm install ../tapnote/dist/tapnote-web-0.1.0.tgz` instead. The layout imports `<TapnoteScript />` in production builds too. The component renders nothing there.

Run `tapnote init` once in the project, then `tapnote start --open` to open the dashboard.

## Vite (React, Vue, Svelte, Preact, plain HTML)

```js
// vite.config.js
import { tapnote } from '@tapnote/web/vite';

export default {
  plugins: [tapnote() /* , react() or vue() or svelte() */],
};
```

The plugin runs in `vite dev` only. It:

1. adds `<script src="http://127.0.0.1:<daemon port>/tapnote.js" crossorigin>` to your pages,
2. adds the dev server's address (such as `http://localhost:5173`) to `allowedOrigins` in `.tapnote/config.json`,
3. tags JSX elements in `.jsx`/`.tsx` files with `data-tapnote-source="src/App.tsx:12:5"`, so notes point at the exact line. Turn this off with `tapnote({ source: false })`. Vue and Svelte don't need it.

## Next.js

**Automatic setup** — In **Live app → Web**, click **Run project**. On Next.js with client instrumentation support, Tapnote adds a temporary development hook beside the router. Wait for **Connected**, then click **Pick element**. Stop the managed server before committing so Tapnote can remove its unchanged hook.

**Manual setup** — Use the [regular dependency](#install) and the steps below if you start your own server, need picking outside the dashboard, have existing client instrumentation or use a version without the hook.

```js
// next.config.mjs
import { withTapnote } from '@tapnote/web/next';
export default withTapnote({ /* your config */ });
```

```tsx
// app/layout.tsx (or pages/_document.tsx)
import { TapnoteScript } from '@tapnote/web/next';

export default function RootLayout({ children }) {
  return (
    <html>
      <head><TapnoteScript /></head>
      <body>{children}</body>
    </html>
  );
}
```

`withTapnote` adds `http://localhost:3000` (or `PORT`) to `allowedOrigins` in `next dev`. `<TapnoteScript />` renders nothing outside development.

Next.js compiles with SWC, so JSX is not tagged with source lines. Notes still name the component and the selector. On React 18, React's own debug info gives the file and line too. If you use Babel in Next.js anyway, add the plugin: `{ "plugins": ["@tapnote/web/babel"] }` (development only).

## Anything else

For a complete static HTML example, see [Plain HTML and other web servers](https://github.com/jeromeestebanofficial/tapnote#plain-html-and-other-web-servers).

Add the origin of your dev server to `allowedOrigins` in `.tapnote/config.json` and put this in your page in development:

```html
<script src="http://127.0.0.1:4711/tapnote.js" crossorigin="anonymous" async></script>
```

`crossorigin` is required: the daemon only hands out the overlay (which holds its access token) to pages from an allowed origin.

## Babel plugin

`@tapnote/web/babel` adds `data-tapnote-source` to HTML elements written in JSX. Options: `{ root }`, the folder paths are relative to (default: the current folder). Use it in development only.
