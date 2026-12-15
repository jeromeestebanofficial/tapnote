import type { Fiber } from './source.js';

/**
 * Hit testing through React Native's renderer, the way its own element inspector does it:
 * the renderers registered on the React DevTools hook offer `getInspectorDataForViewAtPoint`.
 * These are internals of React Native (present since 0.6x, on Paper and Fabric), so every step
 * is guarded and a failure just means "nothing found".
 */

export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Hit {
  label?: string;
  /** The fiber of the tapped host view. */
  fiber: Fiber;
  /** Where it is on the screen. */
  frame: Frame;
}

interface ViewData {
  props?: { accessibilityLabel?: unknown; testID?: unknown };
  closestInstance?: unknown;
  hierarchy?: unknown[];
  frame?: Frame;
}

// A tap on a Text child often belongs to its enclosing Pressable.
function controlLabel(data: ViewData, fiber: Fiber) {
  let label = data.props?.accessibilityLabel ?? data.props?.testID;
  let current: Fiber | null | undefined = fiber;
  for (let i = 0; !label && current && i < 8; i++, current = current.return) {
    const props = current.memoizedProps;
    label = props?.accessibilityLabel ?? props?.testID;
  }
  return label;
}

interface Renderer {
  rendererConfig?: {
    getInspectorDataForViewAtPoint?: (
      view: unknown,
      x: number,
      y: number,
      callback: (data: ViewData) => void,
    ) => void;
  };
}

interface DevToolsHook {
  renderers?: Map<unknown, Renderer>;
}

/**
 * Finds the view at `x`, `y` (relative to `rootView`, a host instance such as a `View` ref).
 * Resolves to null when nothing is found within `timeoutMs`.
 */
export function viewAtPoint(rootView: unknown, x: number, y: number, timeoutMs = 1500): Promise<Hit | null> {
  const hook = (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHook })
    .__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const renderers = hook?.renderers ? Array.from(hook.renderers.values()) : [];
  const finders = renderers
    .map((r) => r?.rendererConfig?.getInspectorDataForViewAtPoint)
    .filter((f): f is NonNullable<typeof f> => typeof f === 'function');
  if (!rootView || finders.length === 0) return Promise.resolve(null);

  return new Promise((resolve) => {
    let pending = finders.length;
    let done = false;
    const finish = (hit: Hit | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(hit);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    for (const find of finders) {
      try {
        find(rootView, x, y, (data) => {
          const fiber = data?.closestInstance as Fiber | undefined;
          if (fiber && typeof fiber === 'object' && (data.hierarchy?.length ?? 0) > 0) {
            const label = controlLabel(data, fiber);
            finish({
              fiber,
              frame: data.frame ?? { left: x, top: y, width: 0, height: 0 },
              ...(typeof label === 'string' && label.trim() ? { label: label.trim().slice(0, 76) } : {}),
            });
          } else if (--pending === 0) {
            finish(null);
          }
        });
      } catch {
        if (--pending === 0) finish(null);
      }
    }
  });
}
