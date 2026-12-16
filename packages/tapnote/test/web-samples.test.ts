import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Flow } from '../src/core/schema.js';
import { webSamples } from '../src/core/web-samples.js';
import { tempProject } from './helpers.js';

const routes = [
  '/orders/:id',
  '/orders/new',
  '/posts/:slug',
  '/docs/:sections*',
  '/items/:sku',
  '/archive/:year/:month',
];
const flow: Flow = {
  version: 1,
  links: [],
  pages: routes.map((route, i) => ({
    route,
    id: `p${i}`,
    name: route,
    status: 'found',
    source: `p${i}.tsx`,
  })),
};

it('reads Next samples without executing code and respects more specific static routes', async () => {
  const project = await tempProject();
  const file = (name: string, src: string) => writeFile(join(project.root, name), src);
  try {
    await file(
      'p0.tsx',
      "export function generateStaticParams(){throw Error(); return [{id:'new'},{id:42}]}",
    );
    await file('data.ts', "export const listings: Listing[] = [{slug:'blue-house'}] as const");
    await file(
      'p2.tsx',
      "import {listings} from './data'; export function generateStaticParams(){return listings.map(({slug})=>({slug}))}",
    );
    await file(
      'p3.tsx',
      "export async function getStaticPaths(){return {paths:[{params:{sections:['a','b']}}],fallback:false}}",
    );
    await file(
      'p4.tsx',
      "const products=[{skuCode:'abc'}];export function generateStaticParams(){return products.map(p=>({sku:p.skuCode}))}",
    );
    await file('p5.tsx', "export const generateStaticParams = () => [{year:'2026',month:'01'}]");
    expect((await webSamples(project.root, flow)).sort()).toEqual([
      '/archive/2026/01',
      '/docs/a/b',
      '/items/abc',
      '/orders/42',
      '/posts/blue-house',
    ]);
  } finally {
    await project.cleanup();
  }
});

it('resolves a list button template only against its own literal collection', async () => {
  const project = await tempProject();
  try {
    await writeFile(
      join(project.root, 'List.tsx'),
      `const orders=[{id:12}]; orders.map(order => <button onClick={() => router.push(\`/orders/\${order.id}\`)}>View</button>); router.push(\`/posts/\${order.id}\`);`,
    );
    expect(await webSamples(project.root, flow)).toEqual(['/orders/12']);
  } finally {
    await project.cleanup();
  }
});
it('only suggests safe concrete project routes and ignores comments, foreign URLs and unsupported code', async () => {
  const project = await tempProject();
  try {
    await writeFile(
      join(project.root, 'links.jsx'),
      "// router.push('/orders/secret')\nrouter.push('/orders/new'); router.push('/orders/delete'); router.push('//example.org/orders/45'); navigate('/items/7'); const a=<Link href='/posts/one'/>;",
    );
    await writeFile(
      join(project.root, 'p0.tsx'),
      "export function generateStaticParams(){return [{id:'..'},{id:process.env.SECRET}]}",
    );
    await writeFile(join(project.root, 'broken.js'), "router.push('/orders/1'");
    expect((await webSamples(project.root, flow)).sort()).toEqual(['/items/7', '/posts/one']);
  } finally {
    await project.cleanup();
  }
});
