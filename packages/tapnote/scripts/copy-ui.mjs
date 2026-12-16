// Copies the web UI (plain HTML, not compiled by tsc) next to the compiled code.
import { appendFileSync, cpSync, readFileSync } from 'node:fs';

cpSync(new URL('../src/ui', import.meta.url), new URL('../dist/ui', import.meta.url), { recursive: true });

// Include the same brief for every worker, including MCP clients without local skills.
const skill = readFileSync(new URL('../skills/redesign-page/SKILL.md', import.meta.url), 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  .trim();
appendFileSync(
  new URL('../dist/ui/studio.js', import.meta.url),
  `\nwindow.redesignSkill = ${JSON.stringify(skill)};\n`,
);
