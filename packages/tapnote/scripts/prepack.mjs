// npm users may not have access to repository-relative assets or build instructions.
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (path) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

copyFileSync(here('npm.md'), here('README.md'));
copyFileSync(root('LICENSE'), here('LICENSE'));
