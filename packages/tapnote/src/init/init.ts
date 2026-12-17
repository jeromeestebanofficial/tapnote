import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { writeJson } from '../core/fs.js';
import { tapnotePaths } from '../core/paths.js';
import { Config, DEFAULT_WORKERS, EMPTY_FLOW } from '../core/schema.js';

export type Platform = 'web' | 'flutter' | 'react-native' | 'ios' | 'android';

export interface Detection {
  platforms: Platform[];
  /** Human-readable names, such as `Next.js` or `Flutter`. */
  frameworks: string[];
}

const WEB_FRAMEWORKS: [dependency: string, name: string][] = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['astro', 'Astro'],
  ['@angular/core', 'Angular'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['react', 'React'],
  ['vite', 'Vite'],
];

export async function detectProject(root: string): Promise<Detection> {
  const platforms = new Set<Platform>();
  const frameworks: string[] = [];

  const pubspec = await readFile(join(root, 'pubspec.yaml'), 'utf8').catch(() => null);
  const isFlutter = pubspec !== null && /^\s*flutter\s*:/m.test(pubspec);
  if (isFlutter) {
    platforms.add('flutter');
    frameworks.push('Flutter');
  }

  const pkgText = await readFile(join(root, 'package.json'), 'utf8').catch(() => null);
  let isReactNative = false;
  if (pkgText) {
    let deps: Record<string, string> = {};
    try {
      const pkg = JSON.parse(pkgText) as Record<string, Record<string, string> | undefined>;
      deps = { ...pkg.dependencies, ...pkg.devDependencies };
    } catch {
      // An unreadable package.json is not our problem to report here.
    }
    if (deps.expo || deps['react-native']) {
      isReactNative = true;
      platforms.add('react-native');
      frameworks.push(deps.expo ? 'Expo' : 'React Native');
    } else {
      const found = WEB_FRAMEWORKS.filter(([dep]) => deps[dep]).map(([, name]) => name);
      if (found.length) {
        platforms.add('web');
        frameworks.push(...found);
      }
    }
  }

  // Native projects, unless the ios/ and android/ folders belong to Flutter or React Native.
  if (!isFlutter && !isReactNative) {
    const entries = await readdir(root).catch(() => [] as string[]);
    if (
      entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace') || e === 'Package.swift')
    ) {
      platforms.add('ios');
      frameworks.push('Swift / Xcode');
    }
    if (entries.some((e) => /^(build|settings)\.gradle(\.kts)?$/.test(e))) {
      platforms.add('android');
      frameworks.push('Android / Gradle');
    }
  }

  if (!platforms.size && existsSync(join(root, 'index.html'))) {
    platforms.add('web');
    frameworks.push('HTML');
  }
  return { platforms: [...platforms], frameworks };
}

export interface InitResult {
  created: string[];
  kept: string[];
  detection: Detection;
}

const GITIGNORE = `# Personal queue and runtime files. flow.json and config.json are meant to be committed.
notes/
shots/
proposals/
runtime.json
devices.json
*.tmp
`;

/** Creates `.tapnote/` in `root`. Safe to run again: existing files are kept. */
export async function initProject(root: string): Promise<InitResult> {
  const paths = tapnotePaths(root);
  const created: string[] = [];
  const kept: string[] = [];
  const rel = (p: string) => relative(paths.root, p).replaceAll('\\', '/');

  for (const dir of [paths.dir, paths.notesDir, paths.shotsDir]) await mkdir(dir, { recursive: true });

  const files: [path: string, write: () => Promise<void>][] = [
    [
      paths.config,
      () => writeJson(paths.config, { ...Config.parse({}), workers: structuredClone(DEFAULT_WORKERS) }),
    ],
    [paths.flow, () => writeJson(paths.flow, EMPTY_FLOW)],
    [paths.gitignore, () => writeFile(paths.gitignore, GITIGNORE, 'utf8')],
  ];
  for (const [file, write] of files) {
    if (existsSync(file)) {
      kept.push(rel(file));
    } else {
      await write();
      created.push(rel(file));
    }
  }
  return { created, kept, detection: await detectProject(paths.root) };
}
