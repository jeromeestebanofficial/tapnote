#!/usr/bin/env node
// Packs every publishable package exactly as `pnpm publish` would, checks what is inside each
// tarball, then installs the tarballs into an empty project and runs the CLI from there.
// Catches the "works in the monorepo, broken on npm" class of release bugs.
//
//   node scripts/pack-check.mjs            # pack, inspect and smoke-test
//   node scripts/pack-check.mjs --no-smoke # skip the install (offline)

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const packages = ['packages/tapnote', 'packages/adapter-web', 'packages/adapter-react-native'];
const smoke = !process.argv.includes('--no-smoke');
const work = mkdtempSync(join(tmpdir(), 'tapnote-pack-'));
const isWindows = process.platform === 'win32';
const failures = [];

function run(command, args, cwd) {
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  if (!isWindows) return execFileSync(command, args, options);
  // pnpm, npm and npx are .cmd shims on Windows and need a shell. Quote the arguments ourselves.
  const line = [command, ...args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))];
  return execFileSync(line.join(' '), { ...options, shell: true });
}

function check(condition, message) {
  if (!condition) failures.push(message);
}

function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

const tarballs = [];
try {
  for (const pkg of packages) {
    const dest = join(work, 'tarballs');
    mkdirSync(dest, { recursive: true });
    const before = new Set(readdirSync(dest));
    run('pnpm', ['pack', '--pack-destination', dest], join(root, pkg));
    const tarball = readdirSync(dest).find((name) => !before.has(name));
    if (!tarball) throw new Error(`pnpm pack produced no tarball for ${pkg}`);
    tarballs.push(join(dest, tarball));

    const out = join(work, 'unpacked', tarball);
    mkdirSync(out, { recursive: true });
    // Relative paths: Windows tar.exe reads "C:" in an absolute path as a remote host.
    execFileSync('tar', ['-xzf', join('..', '..', 'tarballs', tarball)], { cwd: out });
    const dir = join(out, 'package');
    const files = listFiles(dir);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const label = `${manifest.name}@${manifest.version}`;

    for (const required of ['README.md', 'LICENSE', 'package.json']) {
      check(files.includes(required), `${label}: ${required} is missing`);
    }
    check(!files.some((f) => f.endsWith('.map')), `${label}: ships source maps`);
    check(!files.some((f) => /^(src|test|scripts)\//.test(f)), `${label}: ships src/, test/ or scripts/`);
    check(manifest.repository?.url && manifest.license, `${label}: repository or license missing`);
    check(
      !manifest.name.startsWith('@') || manifest.publishConfig?.access === 'public',
      `${label}: scoped package needs publishConfig.access "public"`,
    );
    const deps = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
    for (const [dep, range] of Object.entries(deps)) {
      check(!String(range).startsWith('workspace:'), `${label}: ${dep} still uses ${range}`);
    }
    const entries = [manifest.main, manifest.types, ...Object.values(manifest.bin ?? {})];
    for (const value of Object.values(manifest.exports ?? {})) {
      if (typeof value === 'string') entries.push(value);
      else entries.push(value.types, value.default, value.import, value.require);
    }
    for (const entry of entries.filter(Boolean)) {
      check(existsSync(join(dir, entry)), `${label}: entry point ${entry} is not in the tarball`);
    }
    const readme = readFileSync(join(dir, 'README.md'), 'utf8');
    const relative = readme.match(/\]\((?!https?:|#|mailto:)[^)]+\)/g) ?? [];
    check(relative.length === 0, `${label}: README has relative links (${relative.slice(0, 3).join(', ')})`);

    console.log(`ok  ${label}  ${files.length} files`);
  }

  if (smoke && failures.length === 0) {
    const app = join(work, 'app');
    mkdirSync(app);
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({ name: 'smoke', private: true, type: 'module' }),
    );
    // Only the CLI and the web adapter: the React Native adapter needs react-native as a peer.
    run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', tarballs[0], tarballs[1]], app);
    const version = run('npx', ['--no-install', 'tapnote', '--version'], app).trim();
    const expected = JSON.parse(readFileSync(join(root, packages[0], 'package.json'), 'utf8')).version;
    check(version === expected, `tapnote --version printed "${version}", expected "${expected}"`);
    writeFileSync(join(app, 'imports.mjs'), "await import('tapnote');\nawait import('@tapnote/web/vite');\n");
    run('node', ['imports.mjs'], app);
    console.log(`ok  installed from tarballs, tapnote --version = ${version}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} problem(s):\n${failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
