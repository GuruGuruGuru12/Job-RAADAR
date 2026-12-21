//! Clientes de proveedores de IA (con `fetch` falso), parsers y herramientas de búsqueda.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AnthropicClient,
  GeminiClient,
  HttpError,
  OpenAiCompatibleClient,
  OpenRouterClient,
  PerplexityClient,
  PROVIDER_KINDS,
  PROVIDER_PRESETS,
  ResponsesClient,
  createClient,
  createSearchTool,
  defaultProviderConfig,
  extractApiError,
  httpJson,
  isProviderId,
  isSearchToolId,
  joinUrl,
  maskApiKey,
  parseChatCompletion,
  parseResponsesOutput,
  searchToolProblem,
} from '../src/core/providers/index.ts';
import { anthropicText } from '../src/core/providers/anthropic.ts';
import { geminiText } from '../src/core/providers/gemini.ts';
import type { ProviderConfig } from '../src/core/types.ts';
import { fakeFetch, jsonResponse, textResponse } from './helpers.ts';

function cfg(over: Partial<ProviderConfig> & Pick<ProviderConfig, 'id' | 'kind'>): ProviderConfig {
  return { baseUrl: '', model: '', apiKey: '', ...over };
}

const headersOf = (init: RequestInit | undefined) => (init?.headers ?? {}) as Record<string, string>;

describe('httpJson y utilidades HTTP', () => {
  it('joinUrl une base y ruta sin duplicar barras', () => {
    assert.equal(joinUrl('https://api.example.com/v1/', '/models'), 'https://api.example.com/v1/models');
    assert.equal(joinUrl('https://api.example.com', 'models'), 'https://api.example.com/models');
  });

  it('extractApiError entiende los formatos habituales de error', () => {
    assert.equal(extractApiError({ error: { message: 'Clave inválida' } }, ''), 'Clave inválida');
    assert.equal(extractApiError({ error: 'fallo directo' }, ''), 'fallo directo');
    assert.equal(extractApiError({ error: { message: [{ msg: 'uno' }, { msg: 'dos' }] } }, ''), 'uno; dos');
    assert.equal(extractApiError({ detail: 'detalle' }, ''), 'detalle');
    assert.equal(extractApiError({}, '  texto plano  '), 'texto plano');
    assert.equal(extractApiError({}, ''), 'sin detalle');
  });

  it('hace GET y devuelve el JSON parseado', async () => {
    const ff = fakeFetch(() => jsonResponse({ data: [{ id: 'm1' }] }));
    const res = await httpJson('https://api.example.com/v1/models', { fetchImpl: ff.fetchImpl, headers: { 'x-test': '1' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { data: [{ id: 'm1' }] });
    assert.equal(ff.calls.length, 1);
    assert.equal(ff.calls[0].init?.method, 'GET');
    assert.equal(headersOf(ff.calls[0].init).Accept, 'application/json');
    assert.equal(headersOf(ff.calls[0].init)['x-test'], '1');
  });

  it('envía POST con cuerpo JSON y cabeceras Content-Type', async () => {
    const ff = fakeFetch(() => jsonResponse({ ok: true }));
    await httpJson('https://api.example.com/v1/chat', { body: { a: 1 }, fetchImpl: ff.fetchImpl });
    assert.equal(ff.calls[0].init?.method, 'POST');
    assert.equal(headersOf(ff.calls[0].init)['Content-Type'], 'application/json');
    assert.deepEqual(ff.calls[0].body, { a: 1 });
  });

  it('convierte respuestas no 2xx en HttpError con pista según el estado', async () => {
    const f401 = fakeFetch(() => jsonResponse({ error: { message: 'Invalid API key' } }, 401));
    await assert.rejects(
      () => httpJson('https://api.example.com/v1/models', { fetchImpl: f401.fetchImpl }),
      (e: unknown) => {
        assert.ok(e instanceof HttpError);
        assert.equal(e.status, 401);
        assert.match(e.message, /HTTP 401/);
        assert.match(e.message, /revisa la API key/);
        assert.match(e.message, /Invalid API key/);
        return true;
      },
    );

    const f429 = fakeFetch(() => jsonResponse({ error: 'rate limit' }, 429));
    await assert.rejects(() => httpJson('https://api.example.com/v1/models', { fetchImpl: f429.fetchImpl }), /límite de uso/);

    const f404 = fakeFetch(() => jsonResponse({}, 404));
    await assert.rejects(() => httpJson('https://api.example.com/v1/models', { fetchImpl: f404.fetchImpl }), /revisa la URL base/);
  });

  it('informa errores de red y respuestas que no son JSON', async () => {
    const down = fakeFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    await assert.rejects(() => httpJson('http://localhost:3001/v1/models', { fetchImpl: down.fetchImpl }), /No se pudo conectar con localhost:3001: ECONNREFUSED/);
    // Así falla el fetch real de Node: mensaje genérico y el código en `cause`.
    const nodeDown = fakeFetch(() => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED ::1:3001'), { code: 'ECONNREFUSED' }) });
    });
    await assert.rejects(
      () => httpJson('http://localhost:3001/v1/models', { fetchImpl: nodeDown.fetchImpl }),
      /fetch failed \(ECONNREFUSED\) — no hay ningún servidor escuchando.*31415/,
    );
    const dns = fakeFetch(() => {
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    });
    await assert.rejects(() => httpJson('https://api.example.com/v1/models', { fetchImpl: dns.fetchImpl }), (e: Error) => /\(ENOTFOUND\)$/.test(e.message));

    const html = fakeFetch(() => textResponse('<html>hola</html>', 200));
    await assert.rejects(() => httpJson('https://api.example.com/x', { fetchImpl: html.fetchImpl }), /Respuesta no JSON/);
  });
});

describe('catálogo de proveedores', () => {
  it('incluye FreeLLMAPI local por defecto y todos los tipos tienen cliente', () => {
    const ids = PROVIDER_PRESETS.map((p) => p.id);
    for (const id of ['freellmapi', 'openai', 'openrouter', 'anthropic', 'gemini', 'xai', 'perplexity', 'ollama', 'compatible']) {
      assert.ok(ids.includes(id as (typeof ids)[number]), `falta el proveedor ${id}`);
    }
    for (const preset of PROVIDER_PRESETS) {
      assert.ok(PROVIDER_KINDS.includes(preset.kind));
    }
    const free = PROVIDER_PRESETS.find((p) => p.id === 'freellmapi');
    assert.equal(free?.defaultBaseUrl, 'http://localhost:3001/v1');
    assert.match(free?.hint ?? '', /localhost:31415\/v1/);
    assert.equal(free?.defaultModel, 'auto');
    assert.equal(free?.needsKey, false);
    assert.equal(isProviderId('freellmapi'), true);
    assert.equal(isProviderId('inventado'), false);
    assert.equal(isSearchToolId('tavily'), true);
    assert.equal(isSearchToolId('google'), false);
  });

  it('createClient elige la clase según el tipo de proveedor', () => {
    assert.ok(createClient(defaultProviderConfig('freellmapi')) instanceof OpenAiCompatibleClient);
    assert.ok(createClient(defaultProviderConfig('ollama')) instanceof OpenAiCompatibleClient);
    assert.ok(createClient(defaultProviderConfig('compatible')) instanceof OpenAiCompatibleClient);
    assert.ok(createClient(defaultProviderConfig('openai')) instanceof ResponsesClient);
    assert.ok(createClient(defaultProviderConfig('xai')) instanceof ResponsesClient);
    assert.ok(createClient(defaultProviderConfig('openrouter')) instanceof OpenRouterClient);
    assert.ok(createClient(defaultProviderConfig('anthropic')) instanceof AnthropicClient);
    assert.ok(createClient(defaultProviderConfig('gemini')) instanceof GeminiClient);
    assert.ok(createClient(defaultProviderConfig('perplexity')) instanceof PerplexityClient);
  });

  it('maskApiKey nunca revela más de 4 caracteres finales', () => {
    assert.equal(maskApiKey(''), '');
    assert.equal(maskApiKey('12345678'), '••••');
    assert.equal(maskApiKey('sk-1234567890abcdef'), '••••cdef');
  });
});

describe('parsers de respuestas', () => {
  it('parseChatCompletion lee texto, modelo y uso', () => {
    const res = parseChatCompletion(
      { model: 'gpt-x', choices: [{ message: { content: 'hola' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
      'fallback',
    );
    assert.equal(res.text, 'hola');
    assert.equal(res.model, 'gpt-x');
    assert.deepEqual(res.usage, { input: 5, output: 2 });

    const parts = parseChatCompletion({ choices: [{ message: { content: [{ type: 'text', text: 'a' }, { text: 'b' }, 'c'] } }] }, 'fb');
    assert.equal(parts.text, 'abc');
    assert.equal(parts.model, 'fb');
  });

  it('parseChatCompletion lanza error si no hay texto', () => {
    assert.throws(() => parseChatCompletion({ choices: [] }, 'm'), /sin texto/);
    assert.throws(() => parseChatCompletion({ error: { message: 'modelo saturado' } }, 'm'), /sin texto: modelo saturado/);
  });

  it('parseResponsesOutput lee content/output_text y el atajo output_text', () => {
    const a = parseResponsesOutput({
      output: [
        { type: 'reasoning' },
        { type: 'message', content: [{ type: 'output_text', text: 'Hola ' }, { type: 'output_text', text: 'mundo' }] },
        { type: 'output_text', text: 'directo' },
      ],
    });
    assert.equal(a, 'Hola \nmundo\ndirecto');
    assert.equal(parseResponsesOutput({ output_text: 'atajo' }), 'atajo');
    assert.equal(parseResponsesOutput({}), '');
  });

  it('anthropicText junta los bloques de texto y expone stop_reason', () => {
    const r = anthropicText({ content: [{ type: 'thinking' }, { type: 'text', text: 'uno' }, { type: 'text', text: 'dos' }], stop_reason: 'pause_turn' });
    assert.equal(r.text, 'uno\ndos');
    assert.equal(r.stopReason, 'pause_turn');
    assert.equal(anthropicText(null).text, '');
  });

  it('geminiText lee candidates[0].content.parts', () => {
    assert.equal(geminiText({ candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] } }] }), 'ab');
    assert.equal(geminiText({}), '');
  });
});

describe('OpenAiCompatibleClient (FreeLLMAPI / Ollama / compatible)', () => {
  it('llama a /chat/completions con Bearer, modelo «auto» y opciones JSON', async () => {
    const ff = fakeFetch(() => jsonResponse({ model: 'auto', choices: [{ message: { content: '{"ok":true}' } }] }));
    const client = new OpenAiCompatibleClient(cfg({ id: 'freellmapi', kind: 'openai-compatible', apiKey: 'k-123' }), { fetchImpl: ff.fetchImpl });
    assert.equal(client.model, 'auto');

    const res = await client.chat([{ role: 'system', content: 's' }, { role: 'user', content: 'hola' }], { json: true, temperature: 0, maxTokens: 50 });
    assert.equal(res.text, '{"ok":true}');
    assert.equal(res.model, 'auto');

    const call = ff.calls[0];
    assert.equal(call.url, 'http://localhost:3001/v1/chat/completions');
    assert.equal(headersOf(call.init).Authorization, 'Bearer k-123');
    assert.deepEqual(call.body, {
      model: 'auto',
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'hola' },
      ],
      stream: false,
      temperature: 0,
      max_tokens: 50,
      response_format: { type: 'json_object' },
    });
  });

  it('omite Authorization si no hay clave y usa la URL base configurada', async () => {
    const ff = fakeFetch(() => jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    const client = new OpenAiCompatibleClient(cfg({ id: 'compatible', kind: 'openai-compatible', baseUrl: 'http://localhost:8000/v1/', model: 'mi-modelo' }), {
      fetchImpl: ff.fetchImpl,
    });
    await client.chat([{ role: 'user', content: 'hola' }]);
    assert.equal(ff.calls[0].url, 'http://localhost:8000/v1/chat/completions');
    assert.equal(headersOf(ff.calls[0].init).Authorization, undefined);
    assert.equal((ff.calls[0].body as { model: string }).model, 'mi-modelo');
  });

  it('verify lista /models y avisa si el modelo pedido no está', async () => {
    const ff = fakeFetch(() => jsonResponse({ data: [{ id: 'auto' }, { id: 'gpt-x' }] }));
    const ok = await new OpenAiCompatibleClient(cfg({ id: 'freellmapi', kind: 'openai-compatible' }), { fetchImpl: ff.fetchImpl }).verify();
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.models, ['auto', 'gpt-x']);
    assert.match(ok.detail, /Conexión correcta · 2 modelos disponibles/);

    const missing = await new OpenAiCompatibleClient(cfg({ id: 'freellmapi', kind: 'openai-compatible', model: 'no-existe' }), {
      fetchImpl: ff.fetchImpl,
    }).verify();
    assert.equal(missing.ok, true);
    assert.match(missing.detail, /no aparece entre los 2 modelos/);
  });

  it('verify devuelve ok:false con el detalle si la conexión falla', async () => {
    const down = fakeFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    const res = await new OpenAiCompatibleClient(cfg({ id: 'freellmapi', kind: 'openai-compatible' }), { fetchImpl: down.fetchImpl }).verify();
    assert.equal(res.ok, false);
    assert.match(res.detail, /No se pudo conectar con localhost:3001/);
  });
});

describe('OpenRouterClient', () => {
  it('webSearch usa el modelo :online, el plugin web y las cabeceras de atribución', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              content: 'lista',
              annotations: [
                { url_citation: { url: 'https://jobs.example/1', title: 'Dev Rust', content: 'remoto Chile' } },
                { otro: true },
              ],
            },
          },
        ],
      }),
    );
    const client = new OpenRouterClient(cfg({ id: 'openrouter', kind: 'openrouter', model: 'openai/gpt-4o-mini', apiKey: 'or-key' }), {
      fetchImpl: ff.fetchImpl,
    });
    const res = await client.webSearch({ query: 'programador rust remoto', maxResults: 4 });
    assert.deepEqual(res, [{ title: 'Dev Rust', url: 'https://jobs.example/1', snippet: 'remoto Chile', source: 'openrouter' }]);

    const call = ff.calls[0];
    assert.equal(call.url, 'https://openrouter.ai/api/v1/chat/completions');
    const body = call.body as { model: string; plugins: { id: string }[] };
    assert.equal(body.model, 'openai/gpt-4o-mini:online');
    assert.deepEqual(body.plugins, [{ id: 'web' }]);
    const h = headersOf(call.init);
    assert.equal(h.Authorization, 'Bearer or-key');
    assert.equal(h['X-Title'], 'cl-job-radar');
    assert.ok(h['HTTP-Referer']);
  });

  it('searchLeads exige modelo y no duplica el sufijo :online', async () => {
    const sinModelo = new OpenRouterClient(cfg({ id: 'openrouter', kind: 'openrouter', apiKey: 'k' }));
    await assert.rejects(() => sinModelo.searchLeads({ keywords: ['rust'], include_terms: [], exclude_terms: [], location: null, modality: 'all', maxLeads: 3 }), /necesita un modelo/);

    const ff = fakeFetch(() =>
      jsonResponse({
        choices: [{ message: { content: '```json\n{"leads":[{"title":"Dev Rust","company":"ACME","url":"https://jobs.example/9"}]}\n```' } }],
      }),
    );
    const client = new OpenRouterClient(cfg({ id: 'openrouter', kind: 'openrouter', model: 'anthropic/claude-x:online', apiKey: 'k' }), {
      fetchImpl: ff.fetchImpl,
    });
    const leads = await client.searchLeads({ keywords: ['rust'], include_terms: [], exclude_terms: [], location: null, modality: 'all', maxLeads: 3 });
    assert.equal(leads.length, 1);
    assert.equal(leads[0].url, 'https://jobs.example/9');
    assert.equal((ff.calls[0].body as { model: string }).model, 'anthropic/claude-x:online');
  });
});

describe('ResponsesClient (OpenAI y xAI)', () => {
  const openai = cfg({ id: 'openai', kind: 'openai', model: 'gpt-5', apiKey: 'sk-test' });

  it('exige modelo', async () => {
    const client = new ResponsesClient(cfg({ id: 'openai', kind: 'openai', apiKey: 'sk-test' }));
    await assert.rejects(() => client.chat([{ role: 'user', content: 'hola' }]), /Configura un modelo/);
  });

  it('chat usa /responses con instructions e input', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        model: 'gpt-5',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'respuesta' }] }],
        usage: { input_tokens: 3, output_tokens: 4 },
      }),
    );
    const client = new ResponsesClient(openai, { fetchImpl: ff.fetchImpl });
    const res = await client.chat(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hola' },
        { role: 'assistant', content: 'previo' },
        { role: 'user', content: 'sigue' },
      ],
      { maxTokens: 20 },
    );
    assert.equal(res.text, 'respuesta');
    assert.deepEqual(res.usage, { input: 3, output: 4 });
    const call = ff.calls[0];
    assert.equal(call.url, 'https://api.openai.com/v1/responses');
    assert.equal(headersOf(call.init).Authorization, 'Bearer sk-test');
    assert.deepEqual(call.body, {
      model: 'gpt-5',
      input: 'Usuario: hola\n\nAsistente: previo\n\nUsuario: sigue',
      instructions: 'sys',
      max_output_tokens: 20,
    });
  });

  it('searchLeads envía la herramienta web_search y parsea los leads', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: '{"leads":[{"title":"Backend Rust","company":"ACME","url":"https://jobs.example/rust"}]}' }],
          },
        ],
      }),
    );
    const client = new ResponsesClient({ ...openai, id: 'xai', kind: 'xai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4' }, { fetchImpl: ff.fetchImpl });
    const leads = await client.searchLeads({ keywords: ['rust'], include_terms: [], exclude_terms: [], location: null, modality: 'all', maxLeads: 5 });
    assert.equal(leads.length, 1);
    assert.equal(leads[0].title, 'Backend Rust');
    const body = ff.calls[0].body as { model: string; tools: { type: string }[]; tool_choice: string };
    assert.equal(ff.calls[0].url, 'https://api.x.ai/v1/responses');
    assert.equal(body.model, 'grok-4');
    assert.deepEqual(body.tools, [{ type: 'web_search' }]);
    assert.equal(body.tool_choice, 'auto');
  });
});

describe('AnthropicClient', () => {
  const base = cfg({ id: 'anthropic', kind: 'anthropic', model: 'claude-x', apiKey: 'ak' });

  it('chat usa /v1/messages con x-api-key, versión y system aparte', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({ model: 'claude-x', content: [{ type: 'text', text: 'hola' }], usage: { input_tokens: 7, output_tokens: 1 } }),
    );
    const client = new AnthropicClient(base, { fetchImpl: ff.fetchImpl });
    const res = await client.chat([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hola' },
    ]);
    assert.equal(res.text, 'hola');
    assert.deepEqual(res.usage, { input: 7, output: 1 });
    const call = ff.calls[0];
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
    const h = headersOf(call.init);
    assert.equal(h['x-api-key'], 'ak');
    assert.equal(h['anthropic-version'], '2023-06-01');
    assert.deepEqual(call.body, { model: 'claude-x', max_tokens: 4096, messages: [{ role: 'user', content: 'hola' }], system: 'sys' });
  });

  it('searchLeads usa web_search y reintenta con la versión nueva si el proveedor la rechaza', async () => {
    const toolsSeen: string[] = [];
    const ff = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { tools: { type: string }[] };
      toolsSeen.push(body.tools[0].type);
      if (body.tools[0].type === 'web_search_20250305') {
        return jsonResponse({ error: { message: 'tool type web_search_20250305 no válido' } }, 400);
      }
      return jsonResponse({ content: [{ type: 'text', text: '{"leads":[{"title":"Dev","url":"https://jobs.example/a"}]}' }] });
    });
    const client = new AnthropicClient(base, { fetchImpl: ff.fetchImpl });
    const leads = await client.searchLeads({ keywords: ['dev'], include_terms: [], exclude_terms: [], location: null, modality: 'all', maxLeads: 3 });
    assert.deepEqual(toolsSeen, ['web_search_20250305', 'web_search_20260209']);
    assert.equal(leads.length, 1);
  });

  it('listModels lee /v1/models', async () => {
    const ff = fakeFetch(() => jsonResponse({ data: [{ id: 'claude-x' }, { id: 'claude-y' }] }));
    const models = await new AnthropicClient(base, { fetchImpl: ff.fetchImpl }).listModels();
    assert.deepEqual(models, ['claude-x', 'claude-y']);
    assert.equal(ff.calls[0].url, 'https://api.anthropic.com/v1/models?limit=200');
  });
});

describe('GeminiClient', () => {
  const base = cfg({ id: 'gemini', kind: 'gemini', model: 'models/gemini-2.5-flash', apiKey: 'gk' });

  it('chat llama a generateContent con x-goog-api-key y mapea roles', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        modelVersion: 'gemini-2.5-flash',
        candidates: [{ content: { parts: [{ text: 'hola' }] } }],
        usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
      }),
    );
    const client = new GeminiClient(base, { fetchImpl: ff.fetchImpl });
    assert.equal(client.model, 'gemini-2.5-flash');
    const res = await client.chat(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hola' },
        { role: 'assistant', content: 'previo' },
      ],
      { json: true, maxTokens: 100, temperature: 0.5 },
    );
    assert.equal(res.text, 'hola');
    assert.deepEqual(res.usage, { input: 4, output: 2 });
    const call = ff.calls[0];
    assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    assert.equal(headersOf(call.init)['x-goog-api-key'], 'gk');
    assert.deepEqual(call.body, {
      contents: [
        { role: 'user', parts: [{ text: 'hola' }] },
        { role: 'model', parts: [{ text: 'previo' }] },
      ],
      systemInstruction: { parts: [{ text: 'sys' }] },
      generationConfig: { temperature: 0.5, maxOutputTokens: 100, responseMimeType: 'application/json' },
    });
  });

  it('searchLeads usa google_search y cae a google_search_retrieval si es rechazado', async () => {
    const toolsSeen: string[] = [];
    const ff = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { tools: Record<string, unknown>[] };
      const key = Object.keys(body.tools[0])[0];
      toolsSeen.push(key);
      if (key === 'google_search') return jsonResponse({ error: { message: 'Unknown name "google_search" (tool)' } }, 400);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"leads":[{"title":"Dev","url":"https://jobs.example/g"}]}' }] } }] });
    });
    const client = new GeminiClient(base, { fetchImpl: ff.fetchImpl });
    const leads = await client.searchLeads({ keywords: ['dev'], include_terms: [], exclude_terms: [], location: null, modality: 'all', maxLeads: 3 });
    assert.deepEqual(toolsSeen, ['google_search', 'google_search_retrieval']);
    assert.equal(leads.length, 1);
  });

  it('listModels descarta modelos sin generateContent y quita el prefijo models/', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        models: [
          { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-1', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/gemini-2.5-pro' },
        ],
      }),
    );
    const models = await new GeminiClient(base, { fetchImpl: ff.fetchImpl }).listModels();
    assert.deepEqual(models, ['gemini-2.5-flash', 'gemini-2.5-pro']);
  });
});

describe('PerplexityClient', () => {
  const base = cfg({ id: 'perplexity', kind: 'perplexity', apiKey: 'pk' });

  it('webSearch consulta /search y normaliza resultados', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        results: [
          { title: '<b>Dev Rust</b>', url: 'https://jobs.example/p1', snippet: 'Remoto Chile', date: '2026-01-10' },
          { title: 'sin url' },
        ],
      }),
    );
    const client = new PerplexityClient(base, { fetchImpl: ff.fetchImpl });
    const res = await client.webSearch({ query: 'dev rust chile', maxResults: 50 });
    assert.equal(res.length, 1);
    assert.equal(res[0].title, 'Dev Rust');
    assert.equal(res[0].snippet, 'Remoto Chile');
    assert.equal(res[0].source, 'perplexity');
    assert.equal(res[0].published_at, '2026-01-10T00:00:00.000Z');
    const call = ff.calls[0];
    assert.equal(call.url, 'https://api.perplexity.ai/search');
    assert.deepEqual(call.body, { query: 'dev rust chile', max_results: 20 });
    assert.equal(headersOf(call.init).Authorization, 'Bearer pk');
  });

  it('verify cae a una petición mínima de chat si /models no existe', async () => {
    const ff = fakeFetch((url) => {
      if (url.endsWith('/models')) return jsonResponse({ error: 'not found' }, 404);
      return jsonResponse({ model: 'sonar', choices: [{ message: { content: 'ok' } }] });
    });
    const client = new PerplexityClient({ ...base, model: 'sonar' }, { fetchImpl: ff.fetchImpl });
    const res = await client.verify();
    assert.equal(res.ok, true);
    assert.match(res.detail, /Conexión correcta \(chat con sonar\)/);
    assert.equal(ff.calls.length, 2);
    assert.equal(ff.calls[1].url, 'https://api.perplexity.ai/chat/completions');
  });

  it('verify devuelve ok:false si la clave es rechazada', async () => {
    const ff = fakeFetch(() => jsonResponse({ error: { message: 'Unauthorized' } }, 401));
    const res = await new PerplexityClient({ ...base, model: 'sonar' }, { fetchImpl: ff.fetchImpl }).verify();
    assert.equal(res.ok, false);
    assert.match(res.detail, /HTTP 401/);
  });
});

describe('herramientas de búsqueda web (Tavily, Exa, Brave)', () => {
  it('tavily llama a /search con Bearer y dominios incluidos', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        results: [
          { title: 'Aviso 1', url: 'https://jobs.example/t1', content: 'Cuerpo <b>uno</b>', published_date: '2026-02-01' },
          { title: '', url: 'https://jobs.example/t2' },
        ],
      }),
    );
    const tool = createSearchTool({ id: 'tavily', baseUrl: '', apiKey: 'tv-key' }, ff.fetchImpl);
    assert.ok(tool);
    const res = await tool.search({ query: 'dev rust', maxResults: 3, allowedDomains: ['getonbrd.com'] });
    assert.deepEqual(res, [{ title: 'Aviso 1', url: 'https://jobs.example/t1', snippet: 'Cuerpo uno', published_at: '2026-02-01T00:00:00.000Z', source: 'tavily' }]);
    const call = ff.calls[0];
    assert.equal(call.url, 'https://api.tavily.com/search');
    assert.equal(headersOf(call.init).Authorization, 'Bearer tv-key');
    assert.deepEqual(call.body, {
      query: 'dev rust',
      max_results: 3,
      search_depth: 'basic',
      include_answer: false,
      include_raw_content: false,
      include_domains: ['getonbrd.com'],
    });
  });

  it('tavily acepta la URL del endpoint completo', async () => {
    const ff = fakeFetch(() => jsonResponse({ results: [] }));
    const tool = createSearchTool({ id: 'tavily', baseUrl: 'https://proxy.example/tavily/search', apiKey: 'k' }, ff.fetchImpl);
    assert.ok(tool);
    await tool.search({ query: 'x' });
    assert.equal(ff.calls[0].url, 'https://proxy.example/tavily/search');
  });

  it('exa llama a /search con x-api-key, includeDomains y texto', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        results: [
          { title: 'Exa 1', url: 'https://jobs.example/e1', text: 'Texto largo', highlights: ['hl'], publishedDate: '2026-03-01' },
          { title: 'Exa 2', url: 'https://jobs.example/e2', highlights: ['solo highlight'] },
        ],
      }),
    );
    const tool = createSearchTool({ id: 'exa', baseUrl: '', apiKey: 'exa-key' }, ff.fetchImpl);
    assert.ok(tool);
    const res = await tool.search({ query: 'dev', allowedDomains: ['remoteok.com'] });
    assert.equal(res.length, 2);
    assert.equal(res[0].snippet, 'Texto largo');
    assert.equal(res[1].snippet, 'solo highlight');
    assert.equal(res[0].source, 'exa');
    const call = ff.calls[0];
    assert.equal(call.url, 'https://api.exa.ai/search');
    assert.equal(headersOf(call.init)['x-api-key'], 'exa-key');
    const body = call.body as Record<string, unknown>;
    assert.equal(body.numResults, 8);
    assert.deepEqual(body.includeDomains, ['remoteok.com']);
    assert.deepEqual(body.contents, { text: { maxCharacters: 700 } });
  });

  it('brave usa /res/v1/web/search con X-Subscription-Token y parámetros q/count', async () => {
    const ff = fakeFetch(() =>
      jsonResponse({
        web: {
          results: [
            { title: 'Brave 1', url: 'https://jobs.example/b1', description: 'Desc', extra_snippets: ['Extra'], page_age: '2026-01-05T00:00:00Z' },
            { title: 'Brave 2', url: 'https://jobs.example/b2' },
          ],
        },
      }),
    );
    const tool = createSearchTool({ id: 'brave', baseUrl: '', apiKey: 'br-key' }, ff.fetchImpl);
    assert.ok(tool);
    const res = await tool.search({ query: 'dev rust', maxResults: 5 });
    assert.equal(res.length, 2);
    assert.equal(res[0].snippet, 'Desc Extra');
    assert.equal(res[0].published_at, '2026-01-05T00:00:00.000Z');
    assert.equal(res[1].snippet, '');
    const url = new URL(ff.calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://api.search.brave.com/res/v1/web/search');
    assert.equal(url.searchParams.get('q'), 'dev rust');
    assert.equal(url.searchParams.get('count'), '5');
    assert.equal(headersOf(ff.calls[0].init)['X-Subscription-Token'], 'br-key');
  });

  it('sin herramienta devuelve null, y searchToolProblem valida la clave', () => {
    assert.equal(createSearchTool({ id: 'none', baseUrl: '', apiKey: '' }), null);
    assert.equal(searchToolProblem({ id: 'none', baseUrl: '', apiKey: '' }), null);
    assert.match(searchToolProblem({ id: 'tavily', baseUrl: '', apiKey: '' }) ?? '', /necesita una API key/);
    assert.equal(searchToolProblem({ id: 'tavily', baseUrl: '', apiKey: 'k' }), null);
  });
});
