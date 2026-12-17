# tapnote

Point at an element in your running app and tell your coding agent what to change. Tapnote keeps notes, screenshots and a navigation map in your project's local `.tapnote/` folder.

## Quick start

Install Node.js 22 or later and your app's dependencies. In a trusted project folder, run

```sh
npm install -g tapnote
tapnote init
tapnote start --open
```

In **Live app**, select **Run project** to start a supported Next.js, Vite or Flutter development server. This runs your project's development scripts on this computer.

- **Next.js** with a `next dev` script can use the automatic picker. Stop any existing server first. Tapnote creates a temporary client instrumentation file when supported and removes it when you stop the preview.
- **Vite** projects can install `npm install -D @tapnote/web` and add `tapnote()` from `@tapnote/web/vite` to the Vite plugins. See the [web adapter](https://www.npmjs.com/package/@tapnote/web) for manual Next.js setup and other web apps.
- **React Native and Expo** development builds can use the [React Native adapter](https://www.npmjs.com/package/@tapnote/react-native).

When the preview says **Connected**, choose **Pick element**, select a control and describe the change. Review the screenshot before choosing **Add to queue**. To apply changes, sign in to your coding agent locally and connect it under **Agents**. Review edits before committing.

In **Flow**, choose **Scan routes** to capture page previews and map navigation. Tapnote can read simple JavaScript navigation handlers and find dynamic route examples in Next.js static parameters. Use a development environment with safe GET routes. Hidden controls, conditional handlers and data available only from an API may need a manual link.

## Redesign one page

Choose **Redesign page** in a connected Live app preview or select a page in Flow. Pick a style, add preferences and optionally attach the saved preview. Review the instructions, then choose **Request mockups**. Your coding agent builds at least two draft versions of the whole page from your app's own components and styles, and Inbox shows them live from your dev server. Pick one with **Apply this design**, or describe changes, and only then does the agent edit the page. Check the result in Live app.

## Privacy

Keep the local dashboard URL and token private. Allow only trusted development origins. Your coding agent can edit files and may send project context to its provider. Turn off recording before opening sensitive pages.

Run `tapnote --help` for commands. Licensed under MIT.
