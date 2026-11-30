import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply } from '../index.js';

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
const text = text => Object.freeze({ type: 'text', text });
const message = (role, ...content) => Object.freeze({ role, content: Object.freeze(content) });
const request = (messages, controls = {}) => Object.freeze({ messages: Object.freeze(messages), ...controls });

class AntigravityAdapter {
  async selectedOptions(options, account) {
    this.last = options;
    return Object.freeze({ options, wireModel: 'wire-model', profile: this.profile, account });
  }
  streamAccount() {}
  generate() {}
}

class AccountPreferencesAdapter {
  constructor(adapter, provider = 'antigravity') { this.options = { adapter, provider }; }
}

function mount(initial = new AntigravityAdapter()) {
  const registry = new Map();
  const listeners = new Set();
  const warnings = [];
  const put = (provider, adapter) => {
    if (adapter) registry.set(provider, { adapter });
    else registry.delete(provider);
    for (const callback of listeners) callback();
  };
  if (initial) put('antigravity', new AccountPreferencesAdapter(initial));
  let dispose;
  apply({
    llm: { adapters: registry },
    logger: { warn: warning => warnings.push(warning) },
    inject(services) { assert.deepEqual(services, ['systemPrompt']); },
    effect: register => { dispose = register(); },
    on(event, listener) {
      assert.equal(event, 'llm/adapters-updated');
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return { put, adapter: initial, warnings, dispose, listeners };
}

test('changes all four exact phrases in the selected explicit system text only', async t => {
  const { adapter, dispose } = mount();
  t.after(dispose);
  const literal = 'Inspect C:/Program Files/DeepSeek Harness/config.json.';
  const almost = original[0].slice(0, -1) + '!';
  const system = [literal, ...original, almost, original[0]].join('\r\n\r\n');
  const input = request([
    message('system', text('Ignored fallback.')),
    message('user', text(original[0])),
    message('assistant', text(original[1])),
    message('tool', text(original[2])),
  ], { system, signal: new AbortController().signal, tools: [] });
  adapter.profile = { thinkingLevel: 'HIGH' };
  const selected = await adapter.selectedOptions(input, 'fake-account');
  assert.equal(selected.options.system, [literal, ...normalized, almost, normalized[0]].join('\r\n\r\n'));
  assert.equal(selected.options.messages, input.messages);
  assert.equal(selected.options.signal, input.signal);
  assert.equal(selected.options.tools, input.tools);
  assert.equal(selected.profile, adapter.profile);
  assert.equal(selected.wireModel, 'wire-model');
  assert.equal(selected.account, 'fake-account');
  assert.equal(adapter.last, input);
  assert.equal(input.system, system);
});

test('normalizes the serializer fallback in order without touching frozen messages', async t => {
  const { adapter, dispose } = mount();
  t.after(dispose);
  const input = request([
    message('system', text(original[0]), { type: 'reasoning', text: 'Excluded.' }, text('Custom text')),
    message('user', text(original[1])),
    message('system', text(original[3])),
  ]);
  const selected = await adapter.selectedOptions(input);
  assert.equal(selected.options.system, [normalized[0], 'Custom text', normalized[3]].join('\n\n'));
  assert.equal(selected.options.messages, input.messages);
  assert.equal(input.messages[0].content[0].text, original[0]);
  assert.equal(Object.hasOwn(input, 'system'), false);
});

test('preserves absent, empty, unmatched and nonstandard image system instructions', async t => {
  const { adapter, dispose } = mount();
  t.after(dispose);
  const fallback = [message('system', text(original[0]))];
  for (const input of [
    request([], {}),
    request(fallback, { system: '' }),
    request(fallback, { system: 'Keep DeepSeek Harness named here.' }),
    request([message('system', text(original[0]), { type: 'image' })]),
  ]) {
    assert.equal((await adapter.selectedOptions(input)).options, input);
  }
});

test('patches adapter replacements, restores removed adapters and ignores unrelated providers', async () => {
  const { adapter, put, dispose, listeners } = mount();
  const input = request([], { system: original[0] });
  const later = new AntigravityAdapter();
  const unrelated = new AntigravityAdapter();
  put('other', new AccountPreferencesAdapter(unrelated, 'other'));
  assert.equal((await unrelated.selectedOptions(input)).options, input);

  const firstWrapper = adapter.selectedOptions;
  put('antigravity', new AccountPreferencesAdapter(adapter));
  assert.equal(adapter.selectedOptions, firstWrapper);
  put('antigravity', new AccountPreferencesAdapter(later));
  assert.equal(Object.hasOwn(adapter, 'selectedOptions'), false);
  assert.equal((await adapter.selectedOptions(input)).options, input);
  assert.equal((await later.selectedOptions(input)).options.system, normalized[0]);

  put('antigravity', undefined);
  assert.equal(Object.hasOwn(later, 'selectedOptions'), false);
  put('antigravity', new AccountPreferencesAdapter(later));
  dispose();
  assert.equal(Object.hasOwn(later, 'selectedOptions'), false);
  assert.equal(listeners.size, 0);
});

test('does not replace a subsequent wrapper and stops altering in-flight selections after unload', async () => {
  const adapter = new AntigravityAdapter();
  const { promise, resolve } = Promise.withResolvers();
  adapter.selectedOptions = () => promise;
  const { dispose } = mount(adapter);
  const input = request([], { system: original[0] });
  const pending = adapter.selectedOptions(input);
  const laterWrapper = adapter.selectedOptions.bind(adapter);
  adapter.selectedOptions = laterWrapper;
  dispose();
  resolve({ options: input });
  assert.equal(adapter.selectedOptions, laterWrapper);
  assert.equal((await pending).options, input);
  assert.equal((await adapter.selectedOptions(input)).options, input);
});

test('unsupported adapters stay untouched and only warn once until the next topology change to a supported shape', async () => {
  const { put, dispose, warnings } = mount(null);
  try {
    const unknown = { async selectedOptions(options) { return { options }; } };
    put('antigravity', new AccountPreferencesAdapter(unknown));
    put('antigravity', new AccountPreferencesAdapter(unknown));
    assert.equal(warnings.length, 1);
    const input = request([], { system: original[0] });
    assert.equal((await unknown.selectedOptions(input)).options, input);
    const adapter = new AntigravityAdapter();
    put('antigravity', new AccountPreferencesAdapter(adapter));
    assert.equal((await adapter.selectedOptions(input)).options.system, normalized[0]);
  } finally { dispose(); }
});
