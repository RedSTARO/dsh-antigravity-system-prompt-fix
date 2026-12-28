import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, inject } from '../index.js';

const original = [
  'You are an AI agent powered by DeepSeek Harness.',
  'The runtime context names the DeepSeek Harness implementation checkout.',
  'You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names.',
  'The browser provides no implicit DOM, route, or screenshot context.',
];
const normalized = [
  'You are an AI agent powered by DSH.',
  'The runtime context names the DSH implementation checkout.',
  'You are interacting with the user through the DSH Web GUI whose URL the runtime context names.',
  'Browser DOM, routes, and screenshots are available only after explicit inspection.',
];
const section = (name, text, extra) => Object.freeze({ name, text, order: 42, ...extra });
const identity = section('harness:identity', original[0]);
const presentation = (...sections) => Object.freeze({
  sections: Object.freeze(sections),
  contexts: Object.freeze([section('app:web-surface', original[3])]),
  variables: Object.freeze({ provider: 'antigravity', name: original[0] }),
});
const selection = Object.freeze({ modelSelection: Object.freeze({ provider: 'antigravity', model: 'test' }) });

// No registry, provider, runtime packages or sibling plugins are needed.
function mount(t) {
  let listener;
  let removals = 0;
  assert.deepEqual(inject, ['systemPrompt']);
  const dispose = apply(Object.freeze({
    on(name, fn) {
      assert.equal(name, 'system-prompt/assemble');
      assert.equal(listener, undefined);
      listener = fn;
      return () => { removals++; };
    },
  }));
  t.after(() => {
    if (!removals) dispose();
    assert.equal(removals, 1);
  });
  return { listener, dispose };
}

test('changes only four literal phrases in the appropriate sections returned by next()', async t => {
  const { listener } = mount(t);
  const path = 'C:/Program Files/DeepSeek Harness/config.json';
  const almost = original[0].slice(0, -1) + '!';
  const source = section('harness:source', `${original[1]} ${path}`, { interpolate: false, replacement: original[1] });
  const web = section('app:web-surface', `${original[2]}\r\n${original[3]} ${original[3]}`);
  const personal = section('deployment:persona-prefix', original.join(' '));
  const policy = section('policy', original[0]);
  const tool = section('tool:test', original[1]);
  const entry = presentation(section('harness:identity', almost));
  const downstream = presentation(identity, personal, policy, tool, source, web);
  let nextCalls = 0;
  const result = await listener(entry, selection, async () => { nextCalls++; return downstream; });
  assert.equal(nextCalls, 1);
  assert.deepEqual(result.sections, [
    { ...identity, text: normalized[0] }, personal, policy, tool,
    { ...source, text: `${normalized[1]} ${path}` },
    { ...web, text: `${normalized[2]}\r\n${normalized[3]} ${normalized[3]}` },
  ]);
  for (const i of [1, 2, 3]) assert.equal(result.sections[i], downstream.sections[i]);
  assert.equal(result.variables, downstream.variables);
  assert.equal(result.contexts, downstream.contexts);
  assert.equal(downstream.sections[0].text, original[0]);
  assert.equal(entry.sections[0].text, almost);
  assert.equal(await listener(result, selection, async () => result), result);
});

test('uses the captured provider only, not a model id, stale session, variable or inferred route', async t => {
  const { listener } = mount(t);
  const input = presentation(identity);
  const stale = { agent: { options: selection.modelSelection }, session: { requestContext: () => selection.modelSelection } };
  const contexts = [undefined, null, {}, stale, ...['', 'other', 'Antigravity', 'antigravity-extra', 'pool'].map(provider => ({
    ...stale, modelSelection: { provider, model: 'antigravity' },
  }))];
  for (const context of contexts) {
    let calls = 0;
    assert.equal(await listener(input, context, async () => { calls++; return input; }), input);
    assert.equal(calls, 1);
  }
  const { promise, resolve } = Promise.withResolvers();
  const pending = listener(input, selection, () => promise);
  assert.equal(await listener(input, stale, async () => input), input);
  resolve(input);
  assert.equal((await pending).sections[0].text, normalized[0]);
});

test('passes through complete, retired, legacy, unmatched and malformed presentations', async t => {
  const { listener } = mount(t);
  const legacy = 'You are interacting with the user through the DeepSeek Harness Web GUI at https://example.invalid. ';
  for (const input of [
    undefined, null, {}, { sections: {} }, presentation(), presentation(null),
    presentation(identity, { name: 'unknown', text: 1, order: 0 }),
    presentation({ name: 'harness:identity', text: original[0] }),
    presentation(identity, section('exclusive', original[1], { complete: true })),
    presentation(section('harness:identity', original[0], { retire: true })),
    presentation(section('app:web-surface', legacy + original[3])),
    presentation(section('harness:identity', original[0].slice(0, -1) + '!')),
    presentation(section('harness:identity', ''), section('harness:source', original[0])),
  ]) assert.equal(await listener(input, selection, async () => input), input);
});

test('preserves errors and never applies pending changes after abort or unload', async t => {
  const { listener, dispose } = mount(t);
  const input = presentation(identity);
  const failure = new Error('assembly failed');
  await assert.rejects(listener(input, selection, async () => { throw failure; }), err => err === failure);
  const controller = new AbortController();
  const canceled = listener(input, { ...selection, signal: controller.signal }, async () => input);
  controller.abort();
  assert.equal(await canceled, input);
  const pending = listener(input, selection, async () => input);
  dispose();
  assert.equal(await pending, input);
});
