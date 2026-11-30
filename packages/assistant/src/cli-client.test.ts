import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliFailure, createCliClient, systemOf, transcriptOf } from './cli-client';
import { friendlyError } from './sdk-client';

/** A stand-in for Claude Code: checks what it was given and answers like `claude -p --output-format stream-json`. */
function fakeCli(answer: unknown, opts: { error?: string } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
  const file = path.join(dir, 'claude.mjs');
  fs.writeFileSync(
    file,
    `let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  const sys = require('node:fs').readFileSync(args[args.indexOf('--system-prompt-file') + 1], 'utf8');
  const msg = JSON.parse(input.trim());
  const seen = { tools: args[args.indexOf('--tools') + 1], model: args[args.indexOf('--model') + 1], sys, blocks: msg.message.content.map((b) => b.type) };
  console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
  ${opts.error ? `console.log(JSON.stringify({ type: 'result', is_error: true, result: ${JSON.stringify(opts.error)} }));` : `console.log(JSON.stringify({ type: 'result', is_error: false, session_id: 's1', usage: { input_tokens: 5, output_tokens: 7 }, structured_output: { ...${JSON.stringify(answer)}, text: ${JSON.stringify((answer as { text: string }).text)} + ' ' + JSON.stringify(seen) } }));`}
});`.replace("require('node:fs')", "(await import('node:fs'))").replace("process.stdin.on('end', () => {", "process.stdin.on('end', async () => {"),
  );
  return file;
}

const request = {
  model: 'claude-opus-5-5',
  max_tokens: 1000,
  system: 'You are the dungeon master.',
  tools: [{ name: 'roll', description: 'Roll dice', input_schema: { type: 'object', properties: { sides: { type: 'number' } } } }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'I attack' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'roll', input: { sides: 20 } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '17' }] },
  ],
};

describe('Claude through Claude Code', () => {
  it('writes the tools into the system prompt and the conversation as blocks, pictures kept', () => {
    expect(systemOf(request)).toContain('## roll');
    expect(systemOf(request)).toContain('"sides"');
    const blocks = transcriptOf(request);
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image', 'text']);
    expect(JSON.stringify(blocks)).toContain('result of call t1');
  });

  it('turns the answer into a Messages API message with tool calls', async () => {
    const client = createCliClient({ command: process.execPath, prefixArgs: [fakeCli({ text: 'You hit.', tool_calls: [{ name: 'roll', input: { sides: 8 } }, { name: 'nope', input: {} }] })] });
    let streamed = '';
    const m = await client.stream({ request: request as never, signal: new AbortController().signal, fallback: false, onText: (t) => (streamed += t), onThinking: () => undefined });
    expect(m.stop_reason).toBe('tool_use');
    const text = m.content[0] as { type: string; text: string };
    expect(text.text).toContain('You hit.');
    expect(text.text).toContain('"tools":""');
    expect(text.text).toContain('"model":"claude-opus-5-5"');
    expect(text.text).toContain('"blocks":["text","image","text"]');
    expect(m.content.filter((b) => b.type === 'tool_use').map((b) => (b as { name: string }).name)).toEqual(['roll']);
    expect(m.usage.output_tokens).toBe(7);
    expect(streamed).toContain('You hit.');
  });

  it('says plainly when Claude Code is not signed in', async () => {
    const client = createCliClient({ command: process.execPath, prefixArgs: [fakeCli({}, { error: 'Not logged in. Please run /login' })] });
    const e = await client.stream({ request: request as never, signal: new AbortController().signal, fallback: false, onText: () => undefined, onThinking: () => undefined }).catch((x) => x);
    expect(friendlyError(e).kind).toBe('key');
    expect(cliFailure('Claude usage limit reached').kind).toBe('rate');
  });
});
