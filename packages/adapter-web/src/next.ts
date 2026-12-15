import { createElement, type ReactElement } from 'react';
import { allowOrigins, findTapnoteRoot, localOrigins, overlayUrl } from './project.js';

export interface TapnoteNextOptions {
  /** Folder with `.tapnote/`. Default: found by walking up from the current folder. */
  root?: string;
  /** Dev server port. Default: `PORT` or 3000. */
  port?: number;
}

type NextConfigFn<C> = (phase: string, context: { defaultConfig: C }) => C | Promise<C>;

const DEV_PHASE = 'phase-development-server';

/**
 * Wrap your Next.js config with this. In `next dev` it adds the dev server's address to `allowedOrigins`
 * in `.tapnote/config.json`. Then put `<TapnoteScript />` in your root layout (or `_document`).
 */
export function withTapnote<C extends object>(
  config: C | NextConfigFn<C> = {} as C,
  options: TapnoteNextOptions = {},
): NextConfigFn<C> {
  return async (phase, context) => {
    if (phase === DEV_PHASE) {
      const root = options.root ?? findTapnoteRoot();
      if (root) {
        const port = options.port ?? (Number(process.env.PORT) || 3000);
        const added = allowOrigins(root, localOrigins(port));
        if (added.length > 0) console.log(`[tapnote] allowed ${added.join(', ')}`);
      } else {
        console.warn('[tapnote] No .tapnote folder found. Run `tapnote init` in your project.');
      }
    }
    return typeof config === 'function' ? (config as NextConfigFn<C>)(phase, context) : config;
  };
}

/**
 * Loads the tapnote overlay in development; renders nothing in production. Render it on the server
 * (root layout in the App Router, `_document` in the Pages Router), where it can read `.tapnote/`.
 */
export function TapnoteScript(props: TapnoteNextOptions = {}): ReactElement | null {
  if (process.env.NODE_ENV !== 'development') return null;
  const root = props.root ?? findTapnoteRoot();
  if (!root) return null;
  return createElement('script', { src: overlayUrl(root), crossOrigin: 'anonymous', async: true });
}
