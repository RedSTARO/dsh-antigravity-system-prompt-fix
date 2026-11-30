import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as fix from '../index.js';

const install = process.env.DSH_INSTALL_DIR;
const subscriptionsDir = process.env.DSH_TEST_SUBSCRIPTIONS_DIR;

test('installed Cordis and subscriptions deliver a normalized Antigravity body over both transports', {
  skip: !install || !subscriptionsDir ? 'Set DSH_INSTALL_DIR and DSH_TEST_SUBSCRIPTIONS_DIR to run the offline runtime test' : false,
  timeout: 10_000,
}, async t => {
  const temp = await realpath(tmpdir());
  const home = await mkdtemp(join(temp, 'dsh-antigravity-offline-'));
  // The upstream plugin may read model settings on mount; never use the real profile.
  const previousHome = process.env.DSH_HOME;
  let ctx;
  process.env.DSH_HOME = home;
  t.after(async () => {
    try { await ctx?.fiber.dispose(); }
    finally {
      if (previousHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previousHome;
      assert.equal(dirname(home), temp);
      await rm(home, { recursive: true, force: true });
    }
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected real network request in offline fixture'); });

  const requireHost = createRequire(join(install, 'package.json'));
  const { Context } = requireHost('@deepseek-ai/cordis');
  const { default: LlmRuntime, createSystemMessage, markAgentLoopRequest } = requireHost('@deepseek-ai/dsh-llm');
  const { default: SystemPrompt } = requireHost('@deepseek-ai/dsh-system-prompt');
  const entry = pathToFileURL(await realpath(join(subscriptionsDir, 'lib', 'index.js'))).href;
  // Match the Host's peer resolution without touching installed packages.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(context.parentURL === entry && specifier.startsWith('@deepseek-ai/')
        ? pathToFileURL(requireHost.resolve(specifier)).href : specifier, context);
    },
  });
  let subscriptions;
  try { subscriptions = await import(entry); } finally { hook.deregister(); }

  ctx = new Context();
  async function mount(plugin, config) {
    const fiber = ctx.plugin(plugin, config);
    await fiber;
    if (fiber.error) throw fiber.error;
    return fiber;
  }
  await mount(LlmRuntime);
  await mount(SystemPrompt, {});
  // Recreate the exact 1.0.0 wrapper left behind by Cordis's method proxy.
  const legacy = await mount({ inject: ['systemPrompt'], apply(context) {
    const systemPrompt = context.systemPrompt;
    const originalAssemble = systemPrompt.assemble;
    const normalizePromptAssembly = () => { throw new Error('A stale 1.0.0 wrapper is still active'); };
    const wrappedAssemble = async function (context = {}) {
      const assembly = await originalAssemble.call(systemPrompt, context);
      return normalizePromptAssembly(assembly, context?.modelSelection?.provider);
    };
    context.effect(() => {
      systemPrompt.assemble = wrappedAssemble;
      return () => { if (systemPrompt.assemble === wrappedAssemble) systemPrompt.assemble = originalAssemble; };
    });
  } });
  await legacy.dispose();
  assert.equal(Object.hasOwn(ctx.systemPrompt, 'assemble'), true);
  const model = 'gemini-4-carbon';
  await mount(subscriptions, {
    providers: ['antigravity'], models: { antigravity: [{ id: model, inputModalities: ['text'] }] }, pool: { enabled: false },
  });
  const route = ctx.llm.adapters.get('antigravity').adapter;
  const adapter = route.options.adapter;
  const account = { accessToken: 'fixture-token', projectId: 'fixture-project' };
  const refreshes = [];
  Object.assign(adapter.options.tokens, {
    list: async () => [{ key: 'fixture-account', session: account }],
    peek: async () => account,
    session: async (_key, force) => { refreshes.push(force); return account; },
  });
  const calls = [];
  let retry = false;
  adapter.options.fetchFn = async (url, init) => {
    const streaming = url.endsWith('/v1internal:streamGenerateContent?alt=sse');
    assert.ok(streaming || url.endsWith('/v1internal:generateContent'));
    assert.equal(init.method, 'POST');
    calls.push({ streaming, payload: JSON.parse(init.body) });
    if (retry) { retry = false; return new Response('', { status: 401 }); }
    const response = JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] } });
    return new Response(streaming ? `data: ${response}\n\n` : response);
  };

  const identity = 'You are an AI agent powered by DeepSeek Harness.';
  const browserBefore = 'The browser provides no implicit DOM, route, or screenshot context.';
  const browserAfter = 'Browser DOM, routes, and screenshots are available only after explicit inspection.';
  const custom = 'Inspect C:/Program Files/DeepSeek Harness/config.json.';
  const before = [
    identity,
    'The runtime context names the DeepSeek Harness implementation checkout.',
    'You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names.',
    browserBefore,
    custom,
  ].join('\r\n\r\n');
  const after = [
    'You are an AI agent powered by DSH.',
    'The runtime context names the DSH implementation checkout.',
    'You are interacting with the user through the DSH Web GUI whose URL the runtime context names.',
    browserAfter,
    custom,
  ].join('\r\n\r\n');
  const prompt = createSystemMessage(before);
  const user = Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: identity })]) });
  const messages = Object.freeze([prompt, user]);
  const input = Object.freeze({ provider: 'antigravity', model, messages });
  async function stream() {
    const prepared = await ctx.llm.prepareCall({ provider: input.provider, model: input.model });
    const request = markAgentLoopRequest(Object.freeze({ ...prepared.config, messages }));
    const chunks = await Array.fromAsync(prepared.stream(request));
    assert.equal(chunks.at(-1)?.reason?.kind, 'stop', chunks.at(-1)?.reason?.failure?.message);
    assert.equal(request.messages[0].content[0].text, prompt.content[0].text);
    assert.equal(Object.hasOwn(request, 'system'), false);
  }
  function instruction({ payload }) { return payload.request.systemInstruction?.parts[0]?.text; }

  await stream();
  assert.equal(instruction(calls[0]), before);

  const originalSelection = adapter.selectedOptions;
  const fiber = await mount(fix);
  assert.equal(Object.hasOwn(ctx.systemPrompt, 'assemble'), false, 'cleared the old prompt-assembly shim');
  await ctx.systemPrompt.assemble({ modelSelection: { provider: 'antigravity', model } });
  assert.notEqual(adapter.selectedOptions, originalSelection);
  retry = true;
  await stream();
  assert.deepEqual(refreshes.slice(-2), [undefined, true]);
  await adapter.generate(Object.freeze({ ...input, system: before }));
  await adapter.generate(Object.freeze({ ...input, system: '' }));
  assert.deepEqual(calls.map(call => call.streaming), [true, true, true, false, false]);
  assert.deepEqual(calls.map(instruction), [before, after, after, after, undefined]);
  for (const { payload } of calls) assert.deepEqual(payload.request.contents, [{ role: 'user', parts: [{ text: identity }] }]);
  assert.equal(input.messages[0].content[0].text, before);
  assert.equal(Object.hasOwn(input, 'system'), false);

  await fiber.dispose();
  assert.equal(adapter.selectedOptions, originalSelection);
  await stream();
  assert.equal(instruction(calls.at(-1)), before);
});
