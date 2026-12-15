// Stands in for `claude -p` / `codex exec` in tests: reads the prompt from stdin and acts on it.
import { writeFileSync } from 'node:fs';

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const request = /^Request: (.*)$/m.exec(prompt)?.[1] ?? '';
  if (request.includes('unclear')) {
    console.log('Thinking about it...');
    console.log('TAPNOTE_QUESTION: Which colour should the button be?');
    return;
  }
  if (request.includes('slow')) {
    console.log('Starting a long job...');
    setTimeout(() => writeFileSync('slow.txt', 'finished'), 2500);
    return;
  }
  if (request.includes('huge question')) {
    process.stdout.write(`TAPNOTE_QUESTION: Choose ${'🌍'.repeat(120_000)}`);
    return;
  }
  if (request.includes('huge summary')) {
    process.stdout.write(`TAPNOTE_SUMMARY: Saved ${'a'.repeat(250_000)}\nlast log line`);
    return;
  }
  if (request.includes('failed burst')) {
    console.log('TAPNOTE_SUMMARY: success\nTAPNOTE_QUESTION: ignore failure');
    console.log(`${'a'.repeat(300_000)}actual cause`);
    process.exitCode = 7;
    return;
  }
  if (request.includes('huge error')) {
    console.error(`fatal: ${'x'.repeat(5000)}`);
    process.exit(3);
  }
  if (request.includes('crash')) {
    console.error('something went wrong');
    process.exit(2);
  }
  writeFileSync('changed.txt', request);
  console.log('Editing changed.txt');
  console.log('**TAPNOTE_SUMMARY:** Wrote the request to changed.txt');
});
