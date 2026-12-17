import { appendFile, lstat, readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { TapnotePaths } from './paths.js';

/** Mockup files the redesign skill writes, such as `.tapnote/proposals/note-12/option-1.html`. */
const OPTION = /^option-(\d{1,2})\.html$/;
export const MAX_PROPOSALS = 6;
export const MAX_PROPOSAL_BYTES = 1024 * 1024;

export interface Proposal {
  /** File name, such as `option-1.html`. */
  name: string;
  /** Path relative to the project root, for the developer's answer. */
  path: string;
  html: string;
}

/** A draft page the redesign skill built from the app's own code, served by the running dev server. */
export interface Draft {
  option: number;
  title: string;
  summary: string;
  /** URL path on the dev server, such as `/tapnote-draft/note-12/option-1` or, for Flutter, `/?tapnote-draft=note-12-option-1`. */
  path: string;
  /** Project-relative files the agent created for this draft. */
  files: string[];
}

/** Draft files must sit under a `tapnote-draft` (or Dart-style `tapnote_draft`) folder, so cleanup never touches real source. */
const DRAFT_SEGMENTS = ['tapnote-draft', 'tapnote_draft'];
const isDraftSegment = (part: string) => DRAFT_SEGMENTS.includes(part);

function draftFile(root: string, file: unknown): string | undefined {
  if (typeof file !== 'string' || !file || isAbsolute(file)) return undefined;
  const full = resolve(root, file);
  const rel = relative(root, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  const parts = rel.split(sep);
  if (!parts.slice(0, -1).some(isDraftSegment) || parts.includes('node_modules') || parts[0] === '.git')
    return undefined;
  return full;
}

/** Reads `drafts.json`. Entries without a safe same-origin path are skipped. */
export async function readDrafts(paths: TapnotePaths, noteId: number): Promise<Draft[]> {
  const file = join(proposalFolder(paths, noteId), 'drafts.json');
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_PROPOSAL_BYTES) return [];
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const drafts: Draft[] = [];
  for (const [index, entry] of data.entries()) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const path = typeof e.path === 'string' ? e.path.trim() : '';
    // A path only, never a full address or protocol-relative URL: the dashboard picks the origin.
    if (!/^\/(?!\/)[^\s\\]*$/.test(path) || path.length > 500) continue;
    drafts.push({
      option: Number.isInteger(e.option) && (e.option as number) > 0 ? (e.option as number) : index + 1,
      title: typeof e.title === 'string' ? e.title.trim().slice(0, 80) : '',
      summary: typeof e.summary === 'string' ? e.summary.trim().slice(0, 300) : '',
      path,
      files: Array.isArray(e.files)
        ? e.files.filter((f): f is string => draftFile(paths.root, f) !== undefined).slice(0, 50)
        : [],
    });
    if (drafts.length >= MAX_PROPOSALS) break;
  }
  return drafts.sort((a, b) => a.option - b.option);
}

export function proposalFolder(paths: TapnotePaths, noteId: number): string {
  return join(paths.proposalsDir, `note-${noteId}`);
}

/** Reads a note's mockups in option order. Links, folders and oversized files are skipped. */
export async function readProposals(paths: TapnotePaths, noteId: number): Promise<Proposal[]> {
  const folder = proposalFolder(paths, noteId);
  const dir = await lstat(folder).catch(() => undefined);
  if (!dir?.isDirectory()) return [];
  const names = (await readdir(folder))
    .filter((name) => OPTION.test(name))
    .sort((a, b) => Number(OPTION.exec(a)?.[1]) - Number(OPTION.exec(b)?.[1]))
    .slice(0, MAX_PROPOSALS);
  const found: Proposal[] = [];
  for (const name of names) {
    const file = join(folder, name);
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_PROPOSAL_BYTES) continue;
    const html = await readFile(file, 'utf8').catch(() => undefined);
    if (html?.trim()) found.push({ name, path: `.tapnote/proposals/note-${noteId}/${name}`, html });
  }
  return found;
}

/** Removes the mockups and the draft files listed in drafts.json (only those under a draft folder). */
export async function removeProposals(paths: TapnotePaths, noteId: number): Promise<void> {
  for (const draft of await readDrafts(paths, noteId)) {
    for (const file of draft.files) {
      const full = draftFile(paths.root, file);
      const info = full ? await lstat(full).catch(() => undefined) : undefined;
      if (!full || !info?.isFile()) continue;
      await rm(full, { force: true }).catch(() => {});
      // Remove folders left empty, up to and including the tapnote-draft folder.
      for (
        let dir = dirname(full);
        relative(paths.root, dir).split(sep).some(isDraftSegment);
        dir = dirname(dir)
      ) {
        if (
          !(await rmdir(dir).then(
            () => true,
            () => false,
          ))
        )
          break;
      }
    }
  }
  await rm(proposalFolder(paths, noteId), { recursive: true, force: true });
}

/** Projects set up before mockups existed keep them out of git too. */
export async function ignoreProposals(paths: TapnotePaths): Promise<void> {
  const current = await readFile(paths.gitignore, 'utf8').catch(() => undefined);
  if (current === undefined || /^proposals\/?\s*$/m.test(current)) return;
  await appendFile(paths.gitignore, `${current.endsWith('\n') ? '' : '\n'}proposals/\n`, 'utf8');
}
