import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { componentIndex, componentsIn } from '../src/core/components.js';
import { type TempProject, tempProject } from './helpers.js';

const projects: TempProject[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((p) => p.cleanup()));
});

describe('component registry', () => {
  it('finds function, arrow, wrapped and class components with their lines', () => {
    const text = [
      "import { memo, forwardRef } from 'react';",
      'export default function HomePage() { return <main />; }',
      'export const PriceTag = ({ price }: Props) => <b>{price}</b>;',
      'const Row: FC<RowProps> = (props) => <tr />;',
      'export const Fancy = memo(function Inner() { return <i />; });',
      'const Field = forwardRef((p, ref) => <input ref={ref} />);',
      'class Legacy extends React.Component { render() { return <div />; } }',
      '// function Commented() {}',
      "const label = 'function Quoted() {}';",
      'function helper() {}',
      'const MAX = 3;',
    ].join('\n');
    expect(componentsIn('src/app/page.tsx', text).map(([n, l]) => `${n}:${l.line}`)).toEqual([
      'HomePage:2',
      'PriceTag:3',
      'Row:4',
      'Fancy:5',
      'Inner:5',
      'Field:6',
      'Legacy:7',
    ]);
  });

  it('skips non-UI modules and registers project components only', async () => {
    const p = await tempProject({ init: false });
    projects.push(p);
    const files: Record<string, string> = {
      'src/components/Card.tsx': 'export function Card() { return <div />; }',
      'src/lib/Money.ts': 'export function Money() { return 1; }',
      'src/legacy/Old.js': "export function Old() { return React.createElement('p'); }",
      'node_modules/lib/Button.jsx': 'export function Button() { return <button />; }',
      'src/Card.stories.tsx': 'export function Card() { return <div />; }',
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(p.root, path)), { recursive: true });
      await writeFile(join(p.root, path), text);
    }
    const index = await componentIndex(p.root);
    expect(Object.keys(index).sort()).toEqual(['Card', 'Old']);
    expect(index.Card).toEqual([{ file: 'src/components/Card.tsx', line: 1 }]);
  });
});
