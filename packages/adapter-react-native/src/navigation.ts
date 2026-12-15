import type { TapnoteClient } from './client.js';

/** React Navigation can nest a stack inside a tab or drawer. */
export interface NavigationState {
  readonly index?: number;
  readonly routes: readonly { readonly name: string; readonly state?: NavigationState | undefined }[];
}

export function navigationPath(state?: NavigationState): string | undefined {
  const route = state?.routes[state.index ?? 0];
  if (!route) return undefined;
  return navigationPath(route.state) ?? `/${route.name}`;
}

/** Keep only a recent control label, never text input values or query strings. */
export class VisitTracker {
  private previous?: string;
  private tap?: { at: number; label: Promise<string | undefined> };
  private sending = Promise.resolve();

  touch(label: Promise<string | undefined>) {
    this.tap = { at: Date.now(), label };
  }

  change(path: string | undefined, client?: Pick<TapnoteClient, 'visit'>) {
    const to = path?.split(/[?#]/)[0];
    const from = this.previous;
    if (to === from) return this.sending;
    this.previous = to;
    const tap = this.tap;
    this.tap = undefined;
    if (!client || !from || !to) return this.sending;
    const recent = tap && Date.now() - tap.at < 3000 ? tap.label : undefined;
    this.sending = this.sending
      .then(async () => {
        const label = await recent;
        await client.visit({ from, to, ...(label ? { trigger: `tap ${label}` } : {}) });
      })
      .catch(() => {});
    return this.sending;
  }
}
