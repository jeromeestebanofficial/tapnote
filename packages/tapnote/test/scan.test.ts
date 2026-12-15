import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ScanMap } from '../src/core/flow.js';
import { inferNavigation } from '../src/core/navigation.js';
import {
  addFoundPages,
  mask,
  nameFromComponent,
  nameFromRoute,
  nextAppRoute,
  nextPagesRoute,
  routeKey,
  scanRoutes,
} from '../src/core/scan.js';
import type { Flow } from '../src/core/schema.js';
import { type TempProject, tempProject } from './helpers.js';

const projects: TempProject[] = [];
async function project(files: Record<string, string>) {
  const p = await tempProject({ init: false });
  projects.push(p);
  for (const [path, text] of Object.entries(files)) {
    const full = join(p.root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, text);
  }
  return p.root;
}
afterEach(async () => {
  await Promise.all(projects.splice(0).map((p) => p.cleanup()));
});

const summary = (found: Awaited<ReturnType<typeof scanRoutes>>) =>
  found.map((f) => `${f.route} | ${f.name} | ${f.source} | ${f.kind}`);

describe('automatic Flutter navigation', () => {
  it('matches previously unseen components and methods to the rendered instance, never executing code', async () => {
    const root = await project({
      'app/lib/router.dart': `
        GoRoute(path:'/start',builder:(_,_)=>StartScreen()),
        GoRoute(path:'/info',name:'info',builder:(_,_)=>InfoScreen()),
        GoRoute(path:'/sale/:id',builder:(_,_)=>SaleScreen()),
        GoRoute(path:'/info-alias',redirect:(_,_)=>'/info'),
      `,
      'app/lib/widgets.dart': [
        "FancyTile(onActivate: () => context.go('/info'), title: 'New item')",
        'ActionChip(onPressed: openSale)',
        "void openSale() { context.push('/sale/$id'); }",
        "ActionCard(onTap: () => context.pushNamed('info'))",
        "Ribbon(destination: '/info')",
        "Foo(onTap: () => flag ? context.go('/info') : context.go('/start'))",
        "Banner(onTap: () => log(\"context.go('/info')\")) // context.go('/info')",
        "ActionCard(onTap: () => context.go('/info-alias'))",
        "Box(child: Nested(onPressed: () => context.go('/info')))",
        'Other(onTap: () => Navigator.push(context,MaterialPageRoute(builder: (_) => const InfoScreen())))',
      ].join('\n'),
    });
    const widgets = [
      'FancyTile',
      'ActionChip',
      '',
      'ActionCard',
      'Ribbon',
      'Foo',
      'Banner',
      'ActionCard',
      'Box',
      'Other',
    ].map((name, i) => ({
      name,
      file: 'widgets.dart',
      line: i + 1,
      column: 1,
      label: `${name} label`,
      anchor: { x: 0.1, y: (i + 1) / 12 },
    }));
    const input = ScanMap.parse({
      origin: 'http://localhost:1234',
      routes: [],
      captures: [{ route: '/start', links: [], widgets }],
    });
    expect(await inferNavigation(root, input)).toBe(6);
    expect(input.captures[0]?.links.map((l) => l.route)).toEqual([
      '/info',
      '/sale/:value',
      '/info',
      '/info',
      '/info',
      '/info',
    ]);
    expect(input.captures[0]?.links[0]).toMatchObject({ label: 'New item', anchor: widgets[0]?.anchor });
    expect(await inferNavigation(root, input)).toBe(0);
  });
});

describe('helpers', () => {
  it('names pages', () => {
    expect(nameFromComponent('OrderDetailsPage')).toBe('Order details');
    expect(nameFromComponent('HomeScreen')).toBe('Home');
    expect(nameFromComponent('FAQPage')).toBe('Faq');
    expect(nameFromRoute('/')).toBe('Home');
    expect(nameFromRoute('/orders/:id')).toBe('Orders id');
    expect(nameFromRoute('/order-history')).toBe('Order history');
  });

  it('maps Next.js files to routes', () => {
    expect(nextAppRoute('page.tsx')).toBe('/');
    expect(nextAppRoute('(shop)/orders/[id]/page.tsx')).toBe('/orders/:id');
    expect(nextAppRoute('docs/[...slug]/page.mdx')).toBe('/docs/:slug*');
    expect(nextAppRoute('orders/layout.tsx')).toBeUndefined();
    expect(nextAppRoute('@modal/(.)photo/page.tsx')).toBeUndefined();
    expect(nextAppRoute('_components/page.tsx')).toBeUndefined();
    expect(nextPagesRoute('index.tsx')).toBe('/');
    expect(nextPagesRoute('blog/[slug].tsx')).toBe('/blog/:slug');
    expect(nextPagesRoute('blog/index.js')).toBe('/blog');
    expect(nextPagesRoute('_app.tsx')).toBeUndefined();
    expect(nextPagesRoute('api/hello.ts')).toBeUndefined();
  });

  it('masks strings and comments but keeps positions', () => {
    const text = `a("(x", '{') // )\n/* ] */ b\`}\``;
    const masked = mask(text);
    expect(masked).toHaveLength(text.length);
    expect(masked.replace(/\s/g, '')).toBe(`a("",'')b\`\``);
  });

  it('matches routes whatever the parameter names', () => {
    expect(routeKey('/Orders/:id')).toBe(routeKey('/orders/:orderId'));
    expect(routeKey('/orders/')).toBe('/orders');
  });
});

describe('scanRoutes', () => {
  it('finds Next.js app and pages routes', async () => {
    const root = await project({
      'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
      'src/app/page.tsx': 'export default function HomePage() { return null }',
      'src/app/(shop)/orders/[id]/page.tsx': 'export default function OrderDetailsPage() {}',
      'src/app/orders/layout.tsx': 'export default function L() {}',
      'src/app/api/route.ts': 'export function GET() {}',
      'pages/about.tsx': 'export default () => null',
      'pages/_app.tsx': '',
      'node_modules/x/app/page.tsx': '',
    });
    expect(summary(await scanRoutes(root))).toEqual([
      '/ | Home | src/app/page.tsx | next-app',
      '/about | About | pages/about.tsx | next-pages',
      '/orders/:id | Order details | src/app/(shop)/orders/[id]/page.tsx | next-app',
    ]);
  });

  it('finds nested React Router JSX routes and resolves component files', async () => {
    const root = await project({
      'src/pages/Checkout.tsx': 'export default function Checkout() {}',
      'src/pages/OrderPage.tsx': 'export function OrderPage() {}',
      'src/App.tsx': `import { BrowserRouter, Routes, Route } from 'react-router-dom';
import Checkout from './pages/Checkout';
import { OrderPage } from './pages/OrderPage';
// <Route path="/commented" element={<Nope />} />
export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout title="It's here" />}>
          <Route index element={<Home />} />
          <Route path="checkout" element={<Checkout />} />
          <Route path="orders">
            <Route path=":id" element={<OrderPage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  );
}`,
      'src/App.test.tsx': `import { Route } from 'react-router-dom'; <Route path="/test-only" />`,
    });
    expect(summary(await scanRoutes(root))).toEqual([
      '/ | Home | src/App.tsx:10 | react-router',
      '/checkout | Checkout | src/pages/Checkout.tsx | react-router',
      '/orders | Orders | src/App.tsx:12 | react-router',
      '/orders/:id | Order | src/pages/OrderPage.tsx | react-router',
    ]);
  });

  it('finds React Router route objects', async () => {
    const root = await project({
      'src/router.tsx': `import { createBrowserRouter } from 'react-router';
const Settings = lazy(() => import('./Settings'));
export const router = createBrowserRouter([
  {
    path: '/',
    Component: Root,
    children: [
      { index: true, element: <Dashboard /> },
      { path: 'settings', element: <Settings /> },
      { path: 'users/:userId', Component: UserProfile, loader: () => fetch('/api', { path: '/not-a-route' }) },
    ],
  },
  { path: '/login', element: <LoginScreen /> },
]);`,
      'src/Settings.tsx': '',
      'src/api.ts': `export const opts = { path: '/api/x' };`,
    });
    expect(summary(await scanRoutes(root))).toEqual([
      '/ | Dashboard | src/router.tsx:8 | react-router',
      '/login | Login | src/router.tsx:13 | react-router',
      '/settings | Settings | src/Settings.tsx | react-router',
      '/users/:userId | User profile | src/router.tsx:10 | react-router',
    ]);
  });

  it('finds go_router routes and the widget files', async () => {
    const root = await project({
      'pubspec.yaml': 'name: app',
      'lib/router.dart': `import 'package:go_router/go_router.dart';
final router = GoRouter(
  routes: [
    ShellRoute(
      builder: (context, state, child) => AppShell(child: child),
      routes: [
        GoRoute(
          path: '/',
          builder: (context, state) => const HomeScreen(),
          routes: [
            GoRoute(
              path: 'orders/:id', // "a comment with GoRoute(path: '/x')"
              name: 'order',
              pageBuilder: (context, state) => MaterialPage(child: OrderScreen(id: state.pathParameters['id']!)),
            ),
          ],
        ),
      ],
    ),
    GoRoute(path: "/login", name: 'signIn', builder: (c, s) => LoginWidget()),
  ],
);`,
      'lib/screens/home.dart': 'class HomeScreen extends StatelessWidget {}',
      'lib/screens/order.dart': 'class OrderScreen extends StatefulWidget {}',
    });
    expect(summary(await scanRoutes(root))).toEqual([
      '/ | Home | lib/screens/home.dart | go_router',
      '/login | Login widget | lib/router.dart:20 | go_router',
      '/orders/:id | Order | lib/screens/order.dart | go_router',
    ]);
  });

  it('finds go_router pages kept in a list of route objects, and skips redirects', async () => {
    const root = await project({
      'lib/router.dart': `import 'package:go_router/go_router.dart';
final appPages = <AppPage>[
  AppPage(path: '/dashboard', title: (_) => 'Dashboard', builder: (_) => const DashboardScreen()),
  for (final t in MenuTab.values) AppPage(path: t.path, builder: (_) => MenuAdminScreen(tab: t)),
  AppPage(path: '/pay/:key', builder: (s) => PaymentScreen(orderKey: s.pathParameters['key']!)),
];
final router = GoRouter(routes: [
  GoRoute(path: '/', builder: (_, _) => const _Loading()),
  GoRoute(path: '/settings', redirect: (_, _) => '/settings/users'),
  GoRoute(path: '/not-staff', builder: (_, _) => Consumer(builder: (_, r, _) => NotStaffScreen(r: r))),
  for (final p in appPages) GoRoute(path: p.path, pageBuilder: (_, s) => NoTransitionPage(child: p.builder(s))),
]);
class _Loading extends StatelessWidget {}`,
      'lib/dashboard.dart': 'class DashboardScreen extends StatelessWidget {}',
    });
    expect(summary(await scanRoutes(root))).toEqual([
      '/ | Loading | lib/router.dart | go_router',
      '/dashboard | Dashboard | lib/dashboard.dart | go_router',
      '/not-staff | Not staff | lib/router.dart:10 | go_router',
      '/pay/:key | Payment | lib/router.dart:5 | go_router',
    ]);
  });

  it('returns nothing for a project without routes', async () => {
    const root = await project({ 'src/index.ts': `console.log({ path: '/x' })` });
    expect(await scanRoutes(root)).toEqual([]);
  });
});

describe('addFoundPages', () => {
  it('adds only new routes, as found pages with unique ids', () => {
    const flow: Flow = {
      version: 1,
      pages: [
        { id: 'order', name: 'My order', route: '/orders/:orderId', status: 'planned' },
        { id: 'login', name: 'Login', status: 'built' },
      ],
      links: [],
    };
    const { flow: next, added } = addFoundPages(flow, [
      { route: '/orders/:id', name: 'Order', source: 'a.tsx', kind: 'react-router' },
      { route: '/login', name: 'Login', source: 'b.tsx', kind: 'react-router' },
      { route: '/', name: 'Home', source: 'c.tsx', kind: 'react-router' },
    ]);
    expect(added).toEqual([
      { id: 'login-2', name: 'Login', route: '/login', source: 'b.tsx', status: 'found' },
      { id: 'home', name: 'Home', route: '/', source: 'c.tsx', status: 'found' },
    ]);
    expect(next.pages.slice(0, 2)).toEqual(flow.pages);
    expect(
      addFoundPages(next, [{ route: '/login', name: 'L', source: 'b', kind: 'next-app' }]).added,
    ).toEqual([]);
  });
});
