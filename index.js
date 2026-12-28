// Match the DSH section as well as the sentence. A quotation in a persona,
// tool description or policy is not a prompt compatibility instruction.
const replacements = new Map([
  ['harness:identity', [
    ['You are an AI agent powered by DeepSeek Harness.', 'You are an AI agent powered by DSH.'],
  ]],
  ['harness:source', [
    [
      'The runtime context names the DeepSeek Harness implementation checkout.',
      'The runtime context names the DSH implementation checkout.',
    ],
  ]],
  ['app:web-surface', [
    [
      'You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names.',
      'You are interacting with the user through the DSH Web GUI whose URL the runtime context names.',
    ],
    [
      'The browser provides no implicit DOM, route, or screenshot context.',
      'Browser DOM, routes, and screenshots are available only after explicit inspection.',
    ],
  ]],
]);

// DSH recognizes URL-bearing paragraphs from older sessions by their entire
// wording, including the DOM line. Leave those legacy paragraphs intact.
const legacyWebPrefix = 'You are interacting with the user through the DeepSeek Harness Web GUI at ';

function normalizeSection(section) {
  const rules = replacements.get(section.name);
  if (!rules || section.retire) return section;
  let text = section.text;
  if (section.name === 'app:web-surface' && text.startsWith(legacyWebPrefix)) return section;
  for (const [before, after] of rules) text = text.replaceAll(before, after);
  return text === section.text ? section : { ...section, text };
}

export const inject = ['systemPrompt'];

export function apply(ctx) {
  let active = true;
  const stop = ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    // The loop captures this selection for the whole step, including retries.
    const provider = context?.modelSelection?.provider;
    const presentation = await next();
    if (!active || provider !== 'antigravity' || context?.signal?.aborted) return presentation;

    const sections = presentation?.sections;
    if (!Array.isArray(sections) || sections.some(section => section?.complete
      || typeof section?.name !== 'string' || !Number.isFinite(section.order)
      || typeof section.text !== 'string')) return presentation;

    const normalized = sections.map(normalizeSection);
    return normalized.some((section, index) => section !== sections[index])
      ? { ...presentation, sections: normalized }
      : presentation;
  });
  return () => {
    active = false; // Also leave an in-flight next() untouched after unload.
    stop();
  };
}
