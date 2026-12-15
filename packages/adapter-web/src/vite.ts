import type { AddressInfo } from 'node:net';
import { transformAsync } from '@babel/core';
import type { Plugin } from 'vite';
import tapnoteBabel from './babel.js';
import { allowOrigins, findTapnoteRoot, localOrigins, overlayUrl } from './project.js';

export interface TapnoteViteOptions {
  /** Folder with `.tapnote/`. Default: found by walking up from Vite's root. */
  root?: string;
  /**
   * Add `data-tapnote-source` to JSX elements in `.jsx`/`.tsx` files, so notes point at the exact line.
   * Vue and Svelte don't need this. Default: true.
   */
  source?: boolean;
}

const JSX_FILE = /\.[jt]sx$/;

/**
 * tapnote for Vite, in `vite dev` only: loads the overlay from the tapnote daemon into your pages,
 * adds the dev server's address to `allowedOrigins`, and tags JSX elements with their source line.
 */
export function tapnote(options: TapnoteViteOptions = {}): Plugin {
  let root: string | null = null;
  return {
    name: 'tapnote',
    apply: 'serve',
    enforce: 'pre',
    configResolved(config) {
      root = options.root ?? findTapnoteRoot(config.root);
      if (!root) {
        config.logger.warn(
          '[tapnote] No .tapnote folder found. Run `tapnote init` in your project, then restart the dev server.',
        );
      }
    },
    configureServer(server) {
      if (!root) return;
      const project = root;
      server.httpServer?.once('listening', () => {
        const address = server.httpServer?.address() as AddressInfo | null;
        if (!address) return;
        const origins = localOrigins(address.port, Boolean(server.config.server.https));
        for (const url of server.resolvedUrls?.local ?? []) origins.push(new URL(url).origin);
        const added = allowOrigins(project, origins);
        if (added.length > 0) server.config.logger.info(`[tapnote] allowed ${added.join(', ')}`);
      });
    },
    transformIndexHtml() {
      if (!root) return [];
      return [
        {
          tag: 'script',
          attrs: { src: overlayUrl(root), crossorigin: 'anonymous', async: true },
          injectTo: 'head',
        },
      ];
    },
    async transform(code, id) {
      if (!root || options.source === false) return null;
      const file = id.split('?')[0] ?? id;
      if (!JSX_FILE.test(file) || file.includes('/node_modules/') || file.startsWith('\0')) return null;
      const result = await transformAsync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        parserOpts: { plugins: file.endsWith('.tsx') ? ['jsx', 'typescript'] : ['jsx'] },
        plugins: [[tapnoteBabel, { root }]],
      });
      if (!result?.code) return null;
      return { code: result.code, map: result.map ? JSON.stringify(result.map) : null };
    },
  };
}

export default tapnote;
