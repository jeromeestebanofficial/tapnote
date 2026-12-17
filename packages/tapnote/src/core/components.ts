import { mask, webSources } from './scan.js';

/**
 * Component registry: every UI component declared in the project's own source, so a picked element
 * can be traced to the file that implements it without per-element setup. React 19 no longer
 * exposes `_debugSource`, so the web overlay matches the component names on its fiber chain here.
 */
export interface ComponentLocation {
  file: string;
  line: number;
}
export type ComponentIndex = Record<string, ComponentLocation[]>;

const NAME = '([A-Z][A-Za-z0-9_]*)';
const DECLARATIONS = [
  // function Card(  ·  export default async function Card(
  new RegExp(
    `(?:^|[\\s;(,])(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${NAME}\\s*[<(]`,
    'g',
  ),
  // const Card = (  ·  const Card: FC<Props> = ({  ·  const Card = memo(  ·  const Card = forwardRef(
  new RegExp(
    `(?:^|[\\s;])(?:export\\s+)?(?:const|let|var)\\s+${NAME}\\s*(?::[^=\\n]+)?=\\s*(?:async\\s+)?(?:\\(|function\\b|[A-Za-z_$][\\w$]*\\s*=>|(?:React\\.)?(?:memo|forwardRef|observer|styled)\\b)`,
    'g',
  ),
  // class Card extends React.Component
  new RegExp(
    `(?:^|[\\s;])(?:export\\s+)?(?:default\\s+)?class\\s+${NAME}\\s+extends\\s+(?:React\\.)?(?:Pure)?Component\\b`,
    'g',
  ),
];
const MAX_PER_NAME = 8;
const MAX_NAMES = 5_000;

/** Line numbers by offset, from one pass over the text. */
function lines(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (index: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Looks like UI code: JSX files, or JS that renders elements. */
function rendersUi(file: string, text: string): boolean {
  if (/\.(tsx|jsx)$/.test(file)) return true;
  return /<\/[A-Za-z]|\/>|createElement\(|\bjsxs?\(/.test(text);
}

/** Finds component declarations in one file. Strings and comments are ignored. */
export function componentsIn(file: string, text: string): [string, ComponentLocation][] {
  if (!rendersUi(file, text)) return [];
  const masked = mask(text);
  const lineAt = lines(text);
  const found: [string, ComponentLocation, number][] = [];
  const seen = new Set<string>();
  for (const pattern of DECLARATIONS) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(masked); m; m = pattern.exec(masked)) {
      const name = m[1] as string;
      const at = m.index + m[0].indexOf(name);
      const line = lineAt(at);
      const key = `${name}:${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push([name, { file, line }, at]);
    }
  }
  return found.sort((a, b) => a[2] - b[2]).map(([name, location]) => [name, location]);
}

/** Registers every component in the project's regular JS and TS files, found by the bounded route walk. */
export async function componentIndex(root: string): Promise<ComponentIndex> {
  const index: ComponentIndex = Object.create(null);
  let names = 0;
  for (const [file, text] of await webSources(root)) {
    for (const [name, location] of componentsIn(file, text)) {
      let list = index[name];
      if (!list) {
        if (names >= MAX_NAMES) continue;
        names++;
        list = index[name] = [];
      }
      if (list.length < MAX_PER_NAME) list.push(location);
    }
  }
  return index;
}
