import { relative } from 'node:path';
import type { PluginObject, types as t } from '@babel/core';

export interface TapnoteBabelOptions {
  /** Paths in `data-tapnote-source` are relative to this folder. Default: the current folder. */
  root?: string;
}

interface BabelApi {
  types: typeof t;
}

/**
 * Adds `data-tapnote-source="src/App.tsx:12:5"` to every HTML element written in JSX, so the tapnote
 * overlay knows which line made the element you clicked. Use it in development only.
 */
export default function tapnoteBabel(api: BabelApi, options: TapnoteBabelOptions = {}): PluginObject {
  const { types } = api;
  const root = options.root ?? process.cwd();
  return {
    name: 'tapnote-source',
    visitor: {
      JSXOpeningElement(path, state) {
        const node = path.node;
        // Only plain HTML tags (div, button, …): components don't pass unknown props to the DOM.
        if (node.name.type !== 'JSXIdentifier' || !/^[a-z]/.test(node.name.name)) return;
        const has = node.attributes.some(
          (a) =>
            a.type === 'JSXAttribute' &&
            a.name.type === 'JSXIdentifier' &&
            a.name.name === 'data-tapnote-source',
        );
        const loc = node.loc;
        const filename = state.filename;
        if (has || !loc || !filename) return;
        const file = relative(root, filename).split('\\').join('/');
        node.attributes.push(
          types.jsxAttribute(
            types.jsxIdentifier('data-tapnote-source'),
            types.stringLiteral(`${file}:${loc.start.line}:${loc.start.column + 1}`),
          ),
        );
      },
    },
  };
}
