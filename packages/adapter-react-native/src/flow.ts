/** A page of `.tapnote/flow.json`, with only what the app needs. */
export interface FlowPage {
  id: string;
  name: string;
  route?: string;
  source?: string;
}

export function parseFlow(json: unknown): FlowPage[] {
  const pages = (json as { pages?: unknown } | null)?.pages;
  if (!Array.isArray(pages)) return [];
  const out: FlowPage[] = [];
  for (const p of pages as Record<string, unknown>[]) {
    if (!p || typeof p.id !== 'string') continue;
    out.push({
      id: p.id,
      name: typeof p.name === 'string' ? p.name : p.id,
      ...(typeof p.route === 'string' ? { route: p.route } : {}),
      ...(typeof p.source === 'string' ? { source: p.source } : {}),
    });
  }
  return out;
}

/**
 * The page whose route matches an address such as `/order/42?x=1`, like the daemon's
 * `pageForPath`: a route without parameters wins over one with them.
 */
export function pageForPath(pages: FlowPage[], address: string): FlowPage | undefined {
  const path = address.split(/[?#]/)[0] || '/';
  let best: { page: FlowPage; score: number } | undefined;
  for (const page of pages) {
    if (!page.route) continue;
    const { re, score } = routePattern(page.route);
    if (re.test(path) && (!best || score > best.score)) best = { page, score };
  }
  return best?.page;
}

/**
 * The page whose `source` file is one of `files` (nearest component first), such as
 * `src/screens/PayScreen.tsx`. Works without routes.
 */
export function pageForFiles(pages: FlowPage[], files: Iterable<string>): FlowPage | undefined {
  for (const file of files) {
    const normalized = file.replaceAll('\\', '/');
    for (const page of pages) {
      const source = page.source?.replaceAll('\\', '/');
      if (!source) continue;
      if (normalized === source || normalized.endsWith(`/${source}`)) return page;
    }
  }
  return undefined;
}

function routePattern(route: string): { re: RegExp; score: number } {
  let score = 0;
  let body = '';
  for (const part of route.split('/').filter(Boolean)) {
    if (part.startsWith(':') && part.endsWith('*')) {
      body += '(?:/.*)?';
    } else if (part.startsWith(':')) {
      score += 1;
      body += '/[^/]+';
    } else {
      score += 10;
      body += `/${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
    }
  }
  return { re: new RegExp(`^${body}/?$`, 'i'), score };
}
