import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import * as fix from '../index.js';

const install = process.env.DSH_INSTALL_DIR;

test('offline DSH: ordinary section admission, switching, complete override and independent lifetimes', {
  skip: !install && 'Set DSH_INSTALL_DIR to the DSH CLI package for the offline integration test',
  timeout: 10_000,
}, async t => {
  const host = createRequire(join(install, 'package.json'));
  const { Context } = host('@deepseek-ai/cordis');
  const { Session } = host('@deepseek-ai/dsh-session-store');
  const { createUserMessage } = host('@deepseek-ai/dsh-llm');
  const { default: SystemPrompt, renderPrompt } = host('@deepseek-ai/dsh-system-prompt');
  const ctx = new Context();
  async function mount(plugin) {
    const fiber = ctx.plugin(plugin, {});
    await fiber;
    if (fiber.error) throw fiber.error;
    return fiber;
  }
  let data;
  t.after(async () => {
    try { await data?.close(); } finally { await ctx.fiber.dispose(); }
  });

  // With no persistence service the official data service is in-memory only.
  // No app, profile, model service, transport or account is loaded.
  await mount(host('@deepseek-ai/dsh-session-data-persisted').default);
  await mount(host('@deepseek-ai/dsh-session-projection').default);
  await mount(SystemPrompt);
  ctx.provide('webApp', { getAdvertisedUrl: () => 'https://example.invalid/' });
  await mount(host('@deepseek-ai/dsh-harness-dev-context'));
  ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'test', description: 'test', parameters: {} }] }));
  assert.equal(ctx.get('sessionPersistence'), undefined);
  data = await ctx.sessionData.create('assembly-test');
  const session = Session.fromData(data, { mode: 'create' });
  const scope = {};
  const assemble = provider => ctx.systemPrompt.assemble({
    session, scope, modelSelection: Object.freeze({ provider, model: 'test' }),
  });
  const before = await assemble('antigravity');
  const original = renderPrompt(before);
  assert.match(original, /^You are an AI agent powered by DeepSeek Harness\./);
  const first = await mount(fix);
  const after = await assemble('antigravity');
  const normalized = renderPrompt(after);
  assert.match(normalized, /^You are an AI agent powered by DSH\./);
  assert.ok(normalized.includes('The runtime context names the DSH implementation checkout.'));
  assert.ok(normalized.includes('You are interacting with the user through the DSH Web GUI whose URL the runtime context names.'));
  assert.ok(normalized.includes('Browser DOM, routes, and screenshots are available only after explicit inspection.'));
  assert.deepEqual(after.contexts, before.contexts);
  assert.deepEqual(after.tools, before.tools);
  assert.deepEqual(after.variables, before.variables);
  assert.equal(session.seq, 0);

  // Simulate the loop's first commit, not an operation performed by the plugin.
  const position = { turn: 1, step: 1 };
  session.append('turn/start', { turn: 1 });
  session.append('step/start', position);
  const updates = after.systemUpdates(false);
  assert.equal(updates.length, 1);
  const [{ message, intent }] = updates;
  assert.equal(message.content.map(block => block.text).join('\n\n'), normalized);
  session.append('system/message', { ...position, message }, intent);
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: original }] });
  session.append('user/message', user, { surfaceOp: 'append' });
  const history = await session.readEvents();

  const second = await mount(fix);
  const repeated = await assemble('antigravity');
  assert.equal(renderPrompt(repeated), normalized);
  assert.deepEqual(repeated.systemUpdates(false), []);
  assert.deepEqual(repeated.systemUpdates(true), []);
  const switched = await assemble('another');
  assert.equal(renderPrompt(switched), original);
  const restoration = switched.systemUpdates(false);
  assert.equal(restoration.length, 1);
  assert.equal(restoration[0].intent.surfaceOp, 'append');
  assert.ok(restoration[0].message.content.some(block => block.text === before.sections[0].text));

  const remove = ctx.systemPrompt.section({ name: 'exclusive', order: 0, complete: true, text: original });
  assert.equal(renderPrompt(await assemble('antigravity')), original);
  remove();
  await first.dispose();
  assert.equal(renderPrompt(await assemble('antigravity')), normalized);
  await second.dispose();
  assert.equal(renderPrompt(await assemble('antigravity')), original);
  assert.deepEqual(await session.readEvents(), history);
  assert.deepEqual(session.deriveMessages(), [message, user]);
});
