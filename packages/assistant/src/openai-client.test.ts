import { describe, expect, it } from 'vitest';
import { PROVIDERS, createOpenAiClient, localModels, toChat, toFunctions } from './openai-client';
import { friendlyError } from './sdk-client';

const request = {
  model: 'claude-opus-5-5',
  max_tokens: 500,
  system: 'You are the dungeon master.',
  tools: [{ name: 'roll', description: 'Roll dice', input_schema: { type: 'object', properties: { sides: { type: 'number' } }, required: ['sides'] } }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'I attack' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Roll it.' }, { type: 'tool_use', id: 't1', name: 'roll', input: { sides: 20 } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '17' }, { type: 'text', text: 'Did I hit?' }] },
  ],
};

/** A stand-in Chat Completions server: keeps what it was sent, answers as told. */
function server(answer: unknown, status = 200) {
  const seen: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') });
    return new Response(JSON.stringify(answer), { status });
  }) as unknown as typeof fetch;
  return { f, seen };
}

const call = (client: ReturnType<typeof createOpenAiClient>) => client.stream({ request: request as never, signal: new AbortController().signal, fallback: false, onText: () => undefined, onThinking: () => undefined });

describe('other providers: OpenAI, Gemini, a model on this computer', () => {
  it('turns the conversation into chat messages: system, pictures, tool calls and their results; thinking left out', () => {
    const chat = toChat(request, PROVIDERS.openai);
    expect(chat.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(JSON.stringify(chat[1])).toContain('data:image/png;base64,AAAA');
    expect(chat[2]).toMatchObject({ content: 'Roll it.', tool_calls: [{ id: 't1', function: { name: 'roll', arguments: '{"sides":20}' } }] });
    expect(chat[3]).toEqual({ role: 'tool', tool_call_id: 't1', content: '17' });
    expect(toFunctions(request)[0]).toMatchObject({ type: 'function', function: { name: 'roll' } });
    // a PDF goes as a file to OpenAI, as a note to a local model
    const pdf = { messages: [{ role: 'user', content: [{ type: 'document', title: 'Book', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } }] }] };
    expect(JSON.stringify(toChat(pdf, PROVIDERS.openai))).toContain('"file_data":"data:application/pdf;base64,JVBERi0="');
    expect(JSON.stringify(toChat(pdf, PROVIDERS.local))).toContain('cannot read PDFs');
  });

  it('asks with the key and the chosen model, and reads back text and tool calls', async () => {
    const s = server({ id: 'c1', choices: [{ message: { content: '<think>plan</think>You swing.', tool_calls: [{ id: 'k1', function: { name: 'roll', arguments: '{"sides":8}' } }, { id: 'k2', function: { name: 'nope', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 11, completion_tokens: 5 } });
    const m = await call(createOpenAiClient({ provider: 'gemini', apiKey: 'g-key', model: 'gemini-2.5-pro', fetch: s.f }));
    expect(s.seen[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(s.seen[0]!.auth).toBe('Bearer g-key');
    expect(s.seen[0]!.body).toMatchObject({ model: 'gemini-2.5-pro', max_tokens: 500 });
    expect(m.stop_reason).toBe('tool_use');
    expect(m.content.map((b) => b.type)).toEqual(['text', 'tool_use']);
    expect((m.content[0] as { text: string }).text).toBe('You swing.');
    expect(m.usage.input_tokens).toBe(11);
    // OpenAI's own limit is named differently
    const o = server({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    await call(createOpenAiClient({ provider: 'openai', apiKey: 'sk-x', model: 'gpt-5', fetch: o.f }));
    expect(o.seen[0]!.body).toMatchObject({ max_completion_tokens: 500 });
  });

  it('says plainly what went wrong', async () => {
    const bad = server({ error: { message: 'no' } }, 401);
    const e = await call(createOpenAiClient({ provider: 'openai', apiKey: 'sk-x', model: 'gpt-5', fetch: bad.f })).catch((x) => x);
    expect(friendlyError(e)).toMatchObject({ kind: 'key' });
    const noKey = await call(createOpenAiClient({ provider: 'openai', model: 'gpt-5' })).catch((x) => x);
    expect(friendlyError(noKey).message).toMatch(/no OpenAI API key/);
    const down = (async () => {
      throw new Error('refused');
    }) as unknown as typeof fetch;
    const off = await call(createOpenAiClient({ provider: 'local', model: 'qwen3', fetch: down })).catch((x) => x);
    expect(friendlyError(off).message).toMatch(/Start Ollama/);
  });

  it('asks Ollama on its own chat with a 32K context, and with fewer layers on the graphics card when loading runs out of memory', async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push({ url, ...body });
      const opts = body.options as { num_gpu?: number };
      if (opts.num_gpu === undefined) return new Response(JSON.stringify({ error: 'llama-server reported out-of-memory during startup: CUDA error' }), { status: 500 });
      return new Response(JSON.stringify({ message: { content: '', tool_calls: [{ function: { name: 'roll', arguments: { sides: 6 } } }] }, done_reason: 'stop', prompt_eval_count: 40, eval_count: 9 }));
    }) as unknown as typeof fetch;
    const m = await call(createOpenAiClient({ provider: 'local', model: 'moe-test:30b', fetch: f }));
    expect(bodies.map((b) => (b.options as { num_gpu?: number }).num_gpu)).toEqual([undefined, 24]);
    expect(bodies[0]).toMatchObject({ url: 'http://127.0.0.1:11434/api/chat', options: { num_ctx: 32768 } });
    expect(m.content[0]).toMatchObject({ type: 'tool_use', name: 'roll', input: { sides: 6 } });
    // what worked is kept for that model: straight to 24 layers next time
    await call(createOpenAiClient({ provider: 'local', model: 'moe-test:30b', fetch: f }));
    expect((bodies.at(-1)!.options as { num_gpu?: number }).num_gpu).toBe(24);
  });

  it.skipIf(!process.env.LOCAL_AI_LIVE)('really asks the model on this computer, and it calls the tool', async () => {
    const models = await localModels();
    expect(models.length).toBeGreaterThan(0);
    const m = await createOpenAiClient({ provider: 'local', model: models[0]!, timeoutMs: 300_000 }).stream({
      request: { model: 'x', max_tokens: 400, system: 'You run a tabletop game. Use the roll tool for any dice.', tools: request.tools, messages: [{ role: 'user', content: 'Roll a d20 for my attack.' }] } as never,
      signal: new AbortController().signal,
      fallback: false,
      onText: () => undefined,
      onThinking: () => undefined,
    });
    console.log('LIVE', models[0], JSON.stringify(m.content));
    expect(m.content.some((b) => b.type === 'tool_use' && (b as { name: string }).name === 'roll')).toBe(true);
  }, 300_000);
});
