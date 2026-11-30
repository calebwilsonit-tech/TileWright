import type Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelCall, ModelClient } from './agent';
import type { Failure } from './sdk-client';

/**
 * Claude through Claude Code (the `claude` command) instead of an API key: the person's own Claude subscription answers,
 * so nobody has to buy API usage to use the assistant or a game's AI. Only the main process uses this.
 *
 * Each request runs `claude -p` once, with Claude Code's own tools, settings, memory and plugins switched off, so it is
 * the bare model. The Messages request becomes:
 *   - the system prompt (through a file: Windows limits a command line to 32 767 characters), followed by the tools the
 *     request offers, each with its input schema;
 *   - the conversation as one user message of content blocks (stream-json), so pictures and PDFs go along as they are;
 *   - an answer in a fixed JSON shape (--json-schema): what to say, and which tools to call now.
 * The answer is turned back into a Messages API message (text and tool_use blocks), so the rest of the engine cannot tell
 * the difference.
 */

export interface CliOptions {
  /** The program to run (found with findClaudeCli when left out). */
  command?: string;
  /** Arguments before Claude Code's own (tests run a stand-in script with node). */
  prefixArgs?: string[];
  /** Stop waiting after this long (default 10 minutes). */
  timeoutMs?: number;
}

/** Where Claude Code is on this computer, or null. TILEWRIGHT_CLAUDE_CLI names it outright. */
export function findClaudeCli(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.TILEWRIGHT_CLAUDE_CLI;
  if (named && fs.existsSync(named)) return named;
  const win = process.platform === 'win32';
  const names = win ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  }
  const home = os.homedir();
  const known = [path.join(home, '.local', 'bin', win ? 'claude.exe' : 'claude'), path.join(home, '.claude', 'local', win ? 'claude.exe' : 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  for (const p of known) if (fs.existsSync(p)) return p;
  // the copy the Claude desktop app keeps for itself (Windows): the newest one
  if (win && env.LOCALAPPDATA) {
    const base = path.join(env.LOCALAPPDATA, 'Claude-Data');
    const found: { file: string; time: number }[] = [];
    try {
      for (const a of fs.readdirSync(base)) {
        const cc = path.join(base, a, 'claude-code');
        if (!fs.existsSync(cc)) continue;
        for (const v of fs.readdirSync(cc)) {
          for (const h of fs.readdirSync(path.join(cc, v))) {
            const file = path.join(cc, v, h, 'claude.exe');
            if (fs.existsSync(file)) found.push({ file, time: fs.statSync(file).mtimeMs });
          }
        }
      }
    } catch {
      // nothing there
    }
    found.sort((p, q) => q.time - p.time);
    if (found[0]) return found[0].file;
  }
  return null;
}

/** An error from the CLI side, already in plain English. */
export class CliError extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

type Block = Anthropic.ContentBlockParam | { type: string; [k: string]: unknown };

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'What you say to the user this turn (may be empty when you only call tools).' },
    tool_calls: {
      type: 'array',
      description: 'Tools to call now, in order (empty when you are done).',
      items: { type: 'object', properties: { name: { type: 'string' }, input: { type: 'object' } }, required: ['name', 'input'] },
    },
  },
  required: ['text', 'tool_calls'],
};

/** The system prompt Claude Code gets: the request's own, then the tools it may call. */
export function systemOf(request: Record<string, unknown>): string {
  const sys = request.system;
  const text = typeof sys === 'string' ? sys : Array.isArray(sys) ? sys.map((b: { text?: string }) => b.text ?? '').join('\n\n') : '';
  const tools = (Array.isArray(request.tools) ? request.tools : []) as { name?: string; description?: string; input_schema?: unknown; type?: string }[];
  const own = tools.filter((t) => t.name && t.input_schema);
  const parts = [text.trim()];
  if (own.length) {
    parts.push(
      '# Tools\n\nYou can call these tools. To call some, list them in "tool_calls" (name and input, the input matching its schema); their results come back in the next message. When you need nothing more, leave "tool_calls" empty.\n\n' +
        own.map((t) => `## ${t.name}\n${t.description ?? ''}\nInput schema: ${JSON.stringify(t.input_schema)}`).join('\n\n'),
    );
  } else {
    parts.push('Answer in "text"; leave "tool_calls" empty.');
  }
  return parts.filter(Boolean).join('\n\n');
}

/** The conversation as content blocks: who said what, tool calls and their results written out, pictures and PDFs kept. */
export function transcriptOf(request: Record<string, unknown>): Block[] {
  const out: Block[] = [];
  const say = (text: string) => {
    const last = out[out.length - 1] as { type: string; text?: string } | undefined;
    if (last && last.type === 'text') last.text += '\n' + text;
    else out.push({ type: 'text', text });
  };
  const messages = (Array.isArray(request.messages) ? request.messages : []) as { role: string; content: string | Block[] }[];
  say('The conversation so far (you are the assistant):');
  for (const m of messages) {
    say(`\n[${m.role}]`);
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    for (const b of blocks as { type: string; [k: string]: unknown }[]) {
      if (b.type === 'text') say(String(b.text ?? ''));
      else if (b.type === 'image' || b.type === 'document') out.push(b as Block);
      else if (b.type === 'tool_use') say(`(called the tool ${String(b.name)}, call ${String(b.id)}, with ${JSON.stringify(b.input)})`);
      else if (b.type === 'tool_result') {
        say(`(result of call ${String(b.tool_use_id)}${b.is_error ? ', an error' : ''}:)`);
        const c = b.content;
        if (typeof c === 'string') say(c);
        else if (Array.isArray(c)) {
          for (const x of c as { type: string; text?: string }[]) {
            if (x.type === 'text') say(x.text ?? '');
            else out.push(x as Block);
          }
        }
      }
      // thinking and other blocks stay out
    }
  }
  say('\nWrite the assistant\'s next turn.');
  return out;
}

/** What the CLI's error text means, for the person. */
export function cliFailure(text: string): Failure {
  if (/not logged in|log ?in|authenticat|\/login|oauth/i.test(text)) return { kind: 'key', message: 'Claude Code is not signed in. Open a terminal, run "claude", sign in with your Claude account, then try again.', retryable: true };
  if (/usage limit|rate limit|limit reached|too many/i.test(text)) return { kind: 'rate', message: 'Your Claude plan\'s usage limit is reached for now. Wait for it to reset, or switch to an API key in the settings.', retryable: true };
  if (/overloaded|529/i.test(text)) return { kind: 'overloaded', message: 'Claude is overloaded at the moment. Wait a little, then try again.', retryable: true };
  return { kind: 'unknown', message: `Claude Code reported a problem: ${text.slice(0, 400)}`, retryable: false };
}

export function createCliClient(opts: CliOptions = {}): ModelClient {
  return {
    async stream(call: ModelCall): Promise<Anthropic.Message> {
      const command = opts.command ?? findClaudeCli();
      if (!command) throw new CliError({ kind: 'key', message: 'Claude Code is not installed on this computer. Install it (claude.com/code), run "claude" once to sign in, then try again. Or use an API key instead.', retryable: false });
      const request = call.request as unknown as Record<string, unknown>;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilewright-claude-'));
      const sysFile = path.join(dir, 'system.txt');
      fs.writeFileSync(sysFile, systemOf(request), 'utf8');
      const args = [
        ...(opts.prefixArgs ?? []),
        '-p',
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
        '--verbose',
        '--tools', '',
        '--no-session-persistence',
        '--setting-sources', '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--system-prompt-file', sysFile,
        '--json-schema', JSON.stringify(ANSWER_SCHEMA),
      ];
      if (typeof request.model === 'string') args.push('--model', request.model);
      const effort = (request.output_config as { effort?: string } | undefined)?.effort;
      if (effort && /^(low|medium|high|xhigh|max)$/.test(effort)) args.push('--effort', effort);
      // the subscription answers, not a key that happens to be set
      const env = { ...process.env };
      delete env.ANTHROPIC_API_KEY;
      const child = spawn(command, args, { cwd: dir, env, shell: /\.cmd$/i.test(command), windowsHide: true });
      const input = JSON.stringify({ type: 'user', message: { role: 'user', content: transcriptOf(request) } }) + '\n';
      child.stdin.end(input);
      let out = '';
      let err = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
      const stop = () => child.kill();
      call.signal.addEventListener('abort', stop);
      const timer = setTimeout(stop, opts.timeoutMs ?? 600_000);
      const code: number | null = await new Promise((resolve) => {
        child.on('error', () => resolve(-1));
        child.on('close', (c) => resolve(c));
      });
      clearTimeout(timer);
      call.signal.removeEventListener('abort', stop);
      fs.rmSync(dir, { recursive: true, force: true });
      if (call.signal.aborted) throw Object.assign(new CliError({ kind: 'cancelled', message: 'Stopped.', retryable: false }), { name: 'AbortError' });
      const result = out
        .split('\n')
        .map((l) => {
          try {
            return JSON.parse(l) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((x): x is Record<string, unknown> => !!x && x.type === 'result')
        .pop();
      if (!result) throw new CliError(code === -1 ? { kind: 'network', message: `Could not start Claude Code (${command}).`, retryable: false } : cliFailure(err || out || `it stopped with code ${code}`));
      if (result.is_error) throw new CliError(cliFailure(String(result.result ?? result.subtype ?? err)));
      const answer = (result.structured_output ?? (() => {
        try {
          return JSON.parse(String(result.result));
        } catch {
          return { text: String(result.result ?? ''), tool_calls: [] };
        }
      })()) as { text?: string; tool_calls?: { name: string; input: unknown }[] };
      const content: Anthropic.ContentBlock[] = [];
      if (answer.text) {
        content.push({ type: 'text', text: answer.text, citations: null } as Anthropic.ContentBlock);
        call.onText(answer.text);
      }
      const known = new Set(((request.tools as { name?: string }[] | undefined) ?? []).map((t) => t.name));
      (answer.tool_calls ?? []).forEach((t, i) => {
        if (!known.has(t.name)) return;
        content.push({ type: 'tool_use', id: `toolu_cli_${Date.now().toString(36)}_${i}`, name: t.name, input: t.input ?? {} } as Anthropic.ContentBlock);
      });
      const u = (result.usage ?? {}) as Record<string, number>;
      return {
        id: `msg_cli_${String(result.session_id ?? Date.now())}`,
        type: 'message',
        role: 'assistant',
        model: String(request.model ?? ''),
        content,
        stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0, cache_read_input_tokens: u.cache_read_input_tokens ?? 0 },
      } as unknown as Anthropic.Message;
    },
  };
}
