import type Anthropic from '@anthropic-ai/sdk';
import type { ModelCall, ModelClient } from './agent';
import type { Failure } from './sdk-client';

/**
 * Other AI providers, for people who do not use Claude: OpenAI, Google's Gemini, and a model running on this computer
 * (Ollama, LM Studio, or anything else that speaks the same way). All of them take OpenAI's Chat Completions format, so
 * one translator serves the three: the engine's requests (the Messages API's shape: system, messages with text, pictures,
 * tool calls and results, tools) go out as chat messages and functions, and the answer comes back as a Messages API
 * message, so the rest of the engine cannot tell the difference. Only the main process uses this (keys stay there).
 */

export type ProviderId = 'openai' | 'gemini' | 'local';

export interface Provider {
  id: ProviderId;
  label: string;
  /** Where its Chat Completions live. */
  baseURL: string;
  needsKey: boolean;
  /** The model to use when none is chosen. */
  defaultModel: string;
  /** Whether it reads PDFs given as files. */
  pdfs: boolean;
}

export const PROVIDERS: Record<ProviderId, Provider> = {
  openai: { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', needsKey: true, defaultModel: 'gpt-5', pdfs: true },
  gemini: { id: 'gemini', label: 'Google Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, defaultModel: 'gemini-2.5-pro', pdfs: true },
  local: { id: 'local', label: 'A model on this computer', baseURL: 'http://127.0.0.1:11434/v1', needsKey: false, defaultModel: '', pdfs: false },
};

/** An error from another provider, already in plain English. */
export class ProviderError extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

type Block = { type: string; [k: string]: unknown };
type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } } | { type: 'file'; file: { filename: string; file_data: string } };
type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** The Messages API request as Chat Completions messages. Thinking is left out; a PDF goes as a file where the provider reads them. */
export function toChat(request: Record<string, unknown>, provider: Provider): ChatMessage[] {
  const out: ChatMessage[] = [];
  const sys = request.system;
  const sysText = typeof sys === 'string' ? sys : Array.isArray(sys) ? (sys as { text?: string }[]).map((b) => b.text ?? '').join('\n\n') : '';
  if (sysText.trim()) out.push({ role: 'system', content: sysText });
  const partOf = (b: Block): ChatPart | null => {
    if (b.type === 'text') return { type: 'text', text: String(b.text ?? '') };
    const src = b.source as { type?: string; media_type?: string; data?: string } | undefined;
    if (b.type === 'image' && src?.type === 'base64') return { type: 'image_url', image_url: { url: `data:${src.media_type};base64,${src.data}` } };
    if (b.type === 'document' && src?.type === 'base64') {
      if (!provider.pdfs) return { type: 'text', text: `(A PDF, "${String(b.title ?? 'document')}", was given here, but this model cannot read PDFs.)` };
      return { type: 'file', file: { filename: `${String(b.title ?? 'document').replace(/[^\w .-]/g, '_')}.pdf`, file_data: `data:application/pdf;base64,${src.data}` } };
    }
    return null;
  };
  for (const m of (request.messages ?? []) as { role: string; content: string | Block[] }[]) {
    const blocks: Block[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: String(b.id), type: 'function' as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // a user turn: tool results become tool messages (pictures in them follow as a user message), the rest one message
    const parts: ChatPart[] = [];
    const later: ChatPart[] = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const c = b.content;
        let text = '';
        if (typeof c === 'string') text = c;
        else if (Array.isArray(c)) {
          for (const x of c as Block[]) {
            if (x.type === 'text') text += (text ? '\n' : '') + String(x.text ?? '');
            else {
              const p = partOf(x);
              if (p) later.push(p);
            }
          }
        }
        out.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: (b.is_error ? 'Error: ' : '') + (text || '(done)') });
      } else {
        const p = partOf(b);
        if (p) parts.push(p);
      }
    }
    if (later.length) out.push({ role: 'user', content: [{ type: 'text', text: 'The pictures from the tool results above:' }, ...later] });
    if (parts.length) out.push({ role: 'user', content: parts.length === 1 && parts[0]!.type === 'text' ? (parts[0] as { text: string }).text : parts });
  }
  return out;
}

/** The request's tools as functions. */
export function toFunctions(request: Record<string, unknown>): { type: 'function'; function: { name: string; description: string; parameters: unknown } }[] {
  const tools = (request.tools ?? []) as { name?: string; description?: string; input_schema?: unknown }[];
  return tools.filter((t) => t.name && t.input_schema).map((t) => ({ type: 'function', function: { name: t.name!, description: t.description ?? '', parameters: t.input_schema } }));
}

/** What an HTTP failure means, for the person. */
export function providerFailure(provider: Provider, status: number, text: string): Failure {
  const who = provider.label;
  if (status === 401 || status === 403) return { kind: 'key', message: `${who} did not accept the API key. Check it in the settings.`, retryable: false };
  if (status === 404) return { kind: 'model', message: `${who} does not know that model. Pick another one in the settings.${provider.id === 'local' ? ' (For Ollama, the model must be pulled first: ollama pull <name>.)' : ''}`, retryable: false };
  if (status === 429) return { kind: 'rate', message: `${who} is receiving too many requests, or the account has no credit left. Wait a moment, then try again.`, retryable: true };
  if (status >= 500) {
    // a local server says why (a model too big for the graphics card, most often): pass that on
    let why: string;
    try {
      why = String((JSON.parse(text) as { error?: { message?: string } }).error?.message ?? '');
    } catch {
      why = text;
    }
    if (provider.id === 'local' && /memory/i.test(why)) return { kind: 'overloaded', message: `The model on this computer could not load: there is not enough memory for it (${why.split(/\r?\n/)[0]!.slice(0, 160)}). Close other programs that use the graphics card, or pick a smaller model.`, retryable: true };
    return { kind: 'overloaded', message: `${who} had a problem on its side${why ? `: ${why.split(/\r?\n/)[0]!.slice(0, 200)}` : ''}. Try again in a moment.`, retryable: true };
  }
  return { kind: 'request', message: `${who} could not use that request (${status}): ${text.slice(0, 300)}`, retryable: false };
}

export interface OpenAiOptions {
  provider: ProviderId;
  apiKey?: string;
  /** The model to ask (the request's own model is a Claude model, so it is not used). */
  model: string;
  /** Another address (a local server on another port, a test's stand-in). */
  baseURL?: string;
  /** For tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The context a local model is given (tokens): room for a dungeon master's long prompt and some conversation. */
export const LOCAL_CONTEXT = 32_768;
/** How many layers of a model went on the graphics card the last time it loaded (Ollama), by model. */
const gpuLayers = new Map<string, number | undefined>();

/**
 * Ask Ollama through its own chat, which takes options: a 32K context (its other door would ask for the model's whole
 * window, which does not fit most graphics cards), and, when loading runs out of graphics memory, fewer layers on the
 * card (the rest in the computer's memory: slower, but it runs; mixture-of-experts models run well this way). What worked
 * is kept for the model. Null when the server is not Ollama (then the standard door is used).
 */
async function ollamaChat(base: string, model: string, request: Record<string, unknown>, call: ModelCall, doFetch: typeof fetch, timeoutMs: number): Promise<Anthropic.Message | null> {
  const root = base.replace(/\/v1\/?$/, '');
  const chat = toChat(request, PROVIDERS.local);
  // Ollama's messages: text as text, pictures as base64 alongside, tool calls with their arguments as objects
  const messages = chat.map((m) => {
    if (m.role === 'assistant') return { role: 'assistant', content: m.content ?? '', ...(m.tool_calls ? { tool_calls: m.tool_calls.map((t) => ({ function: { name: t.function.name, arguments: JSON.parse(t.function.arguments || '{}') as unknown } })) } : {}) };
    if (m.role === 'user' && Array.isArray(m.content)) {
      const text = m.content.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n');
      const images = m.content.filter((p): p is { type: 'image_url'; image_url: { url: string } } => p.type === 'image_url').map((p) => p.image_url.url.replace(/^data:[^,]*,/, ''));
      return { role: 'user', content: text, ...(images.length ? { images } : {}) };
    }
    return m;
  });
  const tools = toFunctions(request);
  const ladder = gpuLayers.has(model) ? [gpuLayers.get(model)] : [undefined, 24, 12, 0];
  for (const layers of ladder) {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    call.signal.addEventListener('abort', stop);
    const timer = setTimeout(stop, timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${root}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: false, messages, ...(tools.length ? { tools } : {}), options: { num_ctx: LOCAL_CONTEXT, num_predict: Number(request.max_tokens ?? 4096), ...(layers !== undefined ? { num_gpu: layers } : {}) } }),
        signal: ctrl.signal,
      });
    } catch {
      if (call.signal.aborted) throw new ProviderError({ kind: 'cancelled', message: 'Stopped.', retryable: false });
      return null; // not reachable this way: the standard door will say why
    } finally {
      clearTimeout(timer);
      call.signal.removeEventListener('abort', stop);
    }
    if (res.status === 404 && !(await res.clone().text()).includes('model')) return null; // not Ollama
    const text = await res.text();
    let data: { message?: { content?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] }; done_reason?: string; prompt_eval_count?: number; eval_count?: number; error?: string };
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    if (data.error && /out of memory|memory/i.test(data.error)) continue; // fewer layers on the card, and again
    if (!res.ok || data.error) throw new ProviderError(providerFailure(PROVIDERS.local, res.ok ? 500 : res.status, text));
    gpuLayers.set(model, layers);
    const content: Anthropic.ContentBlock[] = [];
    const said = (data.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (said) {
      content.push({ type: 'text', text: said, citations: null } as Anthropic.ContentBlock);
      call.onText(said);
    }
    const known = new Set(tools.map((t) => t.function.name));
    (data.message?.tool_calls ?? []).forEach((t, i) => {
      const name = t.function?.name ?? '';
      if (!known.has(name)) return;
      const args = t.function?.arguments;
      let input: unknown;
      try {
        input = typeof args === 'string' ? JSON.parse(args) : (args ?? {});
      } catch {
        input = {};
      }
      content.push({ type: 'tool_use', id: `call_local_${Date.now().toString(36)}_${i}`, name, input } as Anthropic.ContentBlock);
    });
    return {
      id: `msg_local_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : data.done_reason === 'length' ? 'max_tokens' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: data.prompt_eval_count ?? 0, output_tokens: data.eval_count ?? 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  }
  throw new ProviderError({ kind: 'overloaded', message: 'The model on this computer could not load even with most of it in the computer\'s memory. Close other programs, or pick a smaller model.', retryable: true });
}

export function createOpenAiClient(opts: OpenAiOptions): ModelClient {
  const provider = PROVIDERS[opts.provider];
  const base = (opts.baseURL ?? provider.baseURL).replace(/\/$/, '');
  const doFetch = opts.fetch ?? fetch;
  return {
    async stream(call: ModelCall): Promise<Anthropic.Message> {
      if (provider.needsKey && !opts.apiKey) throw new ProviderError({ kind: 'key', message: `There is no ${provider.label} API key yet. Add one in the settings.`, retryable: false });
      if (!opts.model) throw new ProviderError({ kind: 'model', message: `Pick a model for ${provider.label} in the settings.`, retryable: false });
      const request = call.request as unknown as Record<string, unknown>;
      // Ollama: its own chat, where the context and the memory it takes can be set (its other door cannot)
      if (provider.id === 'local') {
        const native = await ollamaChat(base, opts.model, request, call, doFetch, opts.timeoutMs ?? 600_000);
        if (native) return native;
      }
      const tools = toFunctions(request);
      const max = Number(request.max_tokens ?? 4096);
      const tc = request.tool_choice as { type?: string; name?: string } | undefined;
      const body: Record<string, unknown> = {
        model: opts.model,
        messages: toChat(request, provider),
        ...(provider.id === 'openai' ? { max_completion_tokens: max } : { max_tokens: max }),
        ...(tools.length ? { tools } : {}),
        ...(tools.length && tc?.type === 'any' ? { tool_choice: 'required' } : {}),
        ...(tools.length && tc?.type === 'tool' && tc.name ? { tool_choice: { type: 'function', function: { name: tc.name } } } : {}),
        ...(tools.length && tc?.type === 'none' ? { tool_choice: 'none' } : {}),
      };
      const ctrl = new AbortController();
      const stop = () => ctrl.abort();
      call.signal.addEventListener('abort', stop);
      const timer = setTimeout(stop, opts.timeoutMs ?? 600_000);
      let res: Response;
      try {
        res = await doFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
      } catch (e) {
        if (call.signal.aborted) throw new ProviderError({ kind: 'cancelled', message: 'Stopped.', retryable: false });
        throw new ProviderError(
          provider.id === 'local'
            ? { kind: 'network', message: `Could not reach the model on this computer at ${base}. Start Ollama (or LM Studio's server), then try again.`, retryable: true }
            : { kind: 'network', message: `Could not reach ${provider.label}. Check your internet connection, then try again. (${e instanceof Error ? e.message : String(e)})`, retryable: true },
        );
      } finally {
        clearTimeout(timer);
        call.signal.removeEventListener('abort', stop);
      }
      const text = await res.text();
      if (!res.ok) throw new ProviderError(providerFailure(provider, res.status, text));
      let data: { choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; id?: string };
      try {
        data = JSON.parse(text);
      } catch {
        throw new ProviderError({ kind: 'unknown', message: `${provider.label} sent back something that is not an answer.`, retryable: true });
      }
      const choice = data.choices?.[0];
      const msg = choice?.message ?? {};
      const content: Anthropic.ContentBlock[] = [];
      const said = (msg.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (said) {
        content.push({ type: 'text', text: said, citations: null } as Anthropic.ContentBlock);
        call.onText(said);
      }
      const known = new Set(tools.map((t) => t.function.name));
      (msg.tool_calls ?? []).forEach((t, i) => {
        const name = t.function?.name ?? '';
        if (!known.has(name)) return;
        let input: unknown;
        try {
          input = JSON.parse(t.function?.arguments || '{}');
        } catch {
          input = {};
        }
        content.push({ type: 'tool_use', id: t.id || `call_${Date.now().toString(36)}_${i}`, name, input } as Anthropic.ContentBlock);
      });
      const finish = choice?.finish_reason;
      return {
        id: data.id ?? `msg_${provider.id}_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: opts.model,
        content,
        stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: data.usage?.prompt_tokens ?? 0, output_tokens: data.usage?.completion_tokens ?? 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as Anthropic.Message;
    },
  };
}

/** The models a local server has (Ollama, then any OpenAI-compatible server), or [] when none answers. */
export async function localModels(baseURL = PROVIDERS.local.baseURL, doFetch: typeof fetch = fetch): Promise<string[]> {
  const root = baseURL.replace(/\/v1\/?$/, '');
  const get = async (url: string) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    try {
      const r = await doFetch(url, { signal: ctrl.signal });
      return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };
  const ollama = await get(`${root}/api/tags`);
  if (ollama && Array.isArray(ollama.models)) return (ollama.models as { name: string }[]).map((m) => m.name);
  const openai = await get(`${baseURL.replace(/\/$/, '')}/models`);
  if (openai && Array.isArray(openai.data)) return (openai.data as { id: string }[]).map((m) => m.id);
  return [];
}
