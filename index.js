// Four exact wording changes from dsh-plugin-subscriptions PR #225.
const replacements = [
  ['You are an AI agent powered by DeepSeek Harness.', 'You are an AI agent powered by DSH.'],
  ['The runtime context names the DeepSeek Harness implementation checkout.', 'The runtime context names the DSH implementation checkout.'],
  [
    'You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names.',
    'You are interacting with the user through the DSH Web GUI whose URL the runtime context names.',
  ],
  [
    'The browser provides no implicit DOM, route, or screenshot context.',
    'Browser DOM, routes, and screenshots are available only after explicit inspection.',
  ],
];

const provider = 'antigravity';

/** Match the adapter's explicit-system precedence and text-only message fallback. */
function compatibleOptions(options) {
  let system = options?.system;
  if (system == null) {
    if (!Array.isArray(options?.messages)) return options;
    const texts = [];
    for (const message of options.messages) {
      if (message?.role !== 'system') continue;
      if (!Array.isArray(message.content)) return options;
      for (const block of message.content) {
        // Image resolution can insert additional text. Leave that nonstandard
        // system-message shape to the serializer instead of replacing its result.
        if (block?.type === 'image') return options;
        if (block?.type === 'text') {
          if (typeof block.text !== 'string') return options;
          texts.push(block.text);
        }
      }
    }
    system = texts.join('\n\n');
  }
  if (typeof system !== 'string' || system === '') return options;

  let normalized = system;
  for (const [before, after] of replacements) normalized = normalized.replaceAll(before, after);
  return normalized === system ? options : { ...options, system: normalized };
}

/** Patch only the identified subscriptions adapter, after its own model selection. */
function attach(adapter) {
  const method = 'selectedOptions';
  const original = adapter[method];
  const descriptor = Object.getOwnPropertyDescriptor(adapter, method);
  let enabled = true;
  async function wrapped(...args) {
    const selected = await Reflect.apply(original, this, args);
    if (!enabled || !selected?.options) return selected;
    const options = compatibleOptions(selected.options);
    return options === selected.options ? selected : { ...selected, options };
  }

  Object.defineProperty(adapter, method, descriptor
    ? { ...descriptor, value: wrapped }
    : { value: wrapped, writable: true, configurable: true });

  return () => {
    enabled = false;
    if (adapter[method] !== wrapped) return;
    if (descriptor) Object.defineProperty(adapter, method, descriptor);
    else delete adapter[method];
  };
}

// v1.0 compared a Cordis-proxied method by identity on unload. That check
// could leave its own method override installed. Remove only that exact shim.
const legacyAssemble = `async function (context = {}) {
  const assembly = await originalAssemble.call(systemPrompt, context);
  return normalizePromptAssembly(assembly, context?.modelSelection?.provider);
}`.replace(/\s+/g, ' ');

function removeLegacyAssemble(systemPrompt) {
  const own = Object.getOwnPropertyDescriptor(systemPrompt, 'assemble');
  if (!own?.configurable || typeof own.value !== 'function') return;
  if (Function.prototype.toString.call(own.value).replace(/\s+/g, ' ') !== legacyAssemble) return;
  if (typeof Object.getPrototypeOf(systemPrompt)?.assemble === 'function') delete systemPrompt.assemble;
}

export const inject = ['llm'];

export function apply(ctx) {
  ctx.inject(['systemPrompt'], promptCtx => removeLegacyAssemble(promptCtx.systemPrompt));
  ctx.effect(() => {
    // Private compatibility seam verified on DSH 0.2.2-rc.5 and subscriptions
    // 0.9.14: the route and its account/tier facades share this raw instance.
    const llm = ctx.llm;
    let current;
    let detach;
    let warned = false;
    const refresh = () => {
      const registry = llm.adapters;
      const route = registry instanceof Map ? registry.get(provider)?.adapter : undefined;
      const adapter = route?.constructor?.name === 'AccountPreferencesAdapter' && route.options?.provider === provider
        ? route.options.adapter
        : undefined;
      const target = adapter?.constructor?.name === 'AntigravityAdapter'
        && typeof adapter.selectedOptions === 'function'
        && typeof adapter.streamAccount === 'function'
        && typeof adapter.generate === 'function' ? adapter : undefined;

      if (target !== current) {
        detach?.();
        detach = undefined;
        current = target;
        if (target) {
          try { detach = attach(target); } catch { /* unsupported adapter shape */ }
        }
      }
      if (!(registry instanceof Map) || (route && !detach)) {
        if (!warned) ctx.logger.warn('Antigravity system prompt compatibility is inactive: the subscription adapter has an unsupported structure.');
        warned = true;
      } else {
        warned = false;
      }
    };
    const stop = ctx.on('llm/adapters-updated', refresh);
    refresh();
    return () => { stop(); detach?.(); };
  }, 'antigravity-system-prompt-fix: adapter compatibility');
}
