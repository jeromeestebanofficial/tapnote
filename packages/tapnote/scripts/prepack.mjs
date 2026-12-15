// Copies the repository README and LICENSE into this package before `npm pack` / `pnpm publish`.
// Relative links in the README point into the monorepo, so they are rewritten to absolute GitHub
// URLs; otherwise they would be broken on npmjs.com.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = 'https://github.com/jeromeestebanofficial/tapnote';
const root = (path) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

const readme = readFileSync(root('README.md'), 'utf8').replace(
  /\]\((?!https?:|#|mailto:)([^)\s]+)\)/g,
  (_match, target) => {
    const clean = target.replace(/^\.\//, '');
    const kind = /\.(png|jpe?g|gif|svg|webp)$/i.test(clean) ? 'raw' : 'blob';
    return `](${REPO}/${kind}/main/${clean})`;
  },
);

writeFileSync(here('README.md'), readme);
copyFileSync(root('LICENSE'), here('LICENSE'));
