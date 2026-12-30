/**
 * @wikern/agent-platform — public interface.
 *
 * Sole writer (AD-9) of: AgentPolicy, ContextPolicy, PolicyVersion, Prompt.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Also owns the synthesis seam: the framework- and provider-independent
 * interface that turns raw source material into a wiki page draft. The default
 * implementation is deterministic and works offline; an LLM-backed synthesizer
 * implements the same interface and is supplied by the composition root.
 */
export {
  extractiveSynthesizer,
  slugify,
  extractWikiLinks,
  MAX_SLUG_LENGTH,
  type SourceMaterial,
  type ExistingPage,
  type ProposedLink,
  type WikiPageDraft,
  type SynthesisRequest,
  type WikiSynthesizer,
} from './internal/synthesis.ts';

export const MODULE_NAME = 'agent-platform' as const;
