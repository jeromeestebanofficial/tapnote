import { describe, expect, it } from 'vitest';
import { exitReason } from '../src/daemon/project.js';

describe('dev server exit reason', () => {
  it('recognizes older Next lock errors without advising deletion of the lock', () => {
    expect(
      exitReason(1, 'Unable to acquire lock at C:/site/.next/dev/lock, is another instance running?'),
    ).toContain('Next.js is already running');
  });
  it('only suggests a loopback origin from conflict output', () => {
    expect(
      exitReason(1, 'Another next dev server is already running.\nLocal: http://outside.example:3000'),
    ).not.toContain('outside.example');
  });
  it('preserves the real cause when npm adds trailing diagnostics', () => {
    expect(
      exitReason(1, "Error: Cannot find module 'next'\nnpm error code 1\nnpm error command failed"),
    ).toContain("Cannot find module 'next'");
    expect(exitReason(1, 'Error: listen EADDRINUSE: address already in use :::3000')).toContain('Port 3000');
  });
  it('does not expose credentials from failed startup commands', () => {
    expect(exitReason(1, 'Error: API_KEY=private-value')).not.toContain('private-value');
    expect(exitReason(1, 'Error: postgres://admin:private-value@localhost')).not.toContain('private-value');
  });
  it('explains a second Next.js dev server for the same project', () => {
    const output = [
      '▲ Next.js 16.5.1 (Turbopack)',
      '- Local:         http://127.0.0.1:59999',
      '\u001b[31m⨯\u001b[39m Another next dev server is already running.',
      '- Local:        http://localhost:3000',
      '- PID:          5104',
      '- Dir:          C:\\Projects\\tuluyan',
    ].join('\r\n');
    const message = exitReason(1, output);
    expect(message).toContain(
      'Next.js is already running for this project at http://localhost:3000 (PID 5104)',
    );
    expect(message).toContain('add "http://localhost:3000" to allowedOrigins');
    expect(message).not.toContain('59999');
  });

  it('explains a port that is taken', () => {
    expect(exitReason(1, 'error when starting dev server:\nError: Port 5173 is already in use')).toMatch(
      /^Port 5173 is already in use/,
    );
  });

  it('shows the last error line otherwise', () => {
    expect(exitReason(1, "> dev\n> vite\nError: Cannot find module 'vite'\n")).toBe(
      "Dev server exited (1): Error: Cannot find module 'vite'",
    );
  });

  it('falls back to the generic hint without output', () => {
    expect(exitReason(1, '')).toBe('Dev server exited (1). Check dependencies and build errors.');
  });
});
