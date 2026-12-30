/**
 * The synthesis seam — how raw source material becomes a wiki page draft.
 *
 * Deliberately an interface with a deterministic, offline implementation as the
 * default. Two reasons:
 *
 *  1. Model providers change constantly and belong behind an interface, not in
 *     the core's dependency graph. A caller that wants LLM-backed synthesis
 *     supplies its own {@link WikiSynthesizer}; the wiki loop treats the result
 *     as untrusted content either way and writes it through the same
 *     versioned, provenance-linked path.
 *  2. The loop must be demonstrable without an API key. The extractive
 *     synthesizer creates a real page from the source, links references it can
 *     see, and never invents claims — which makes the default honest rather
 *     than a placeholder that returns errors.
 *
 * A synthesizer returns a DRAFT. It does not write to the database and it does
 * not bypass the page-version or provenance rules; the caller applies the draft
 * through @wikern/knowledge and records source_page provenance through
 * @wikern/ingestion.
 */

export interface SourceMaterial {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly contentType: string;
  readonly uri: string | null;
}

export interface ExistingPage {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  readonly versionId: string;
}

export interface ProposedLink {
  readonly toSlug: string;
  readonly relation: string;
}

export interface WikiPageDraft {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  readonly links: readonly ProposedLink[];
}

export interface SynthesisRequest {
  readonly source: SourceMaterial;
  /**
   * Present when the slug already resolves to a page. A synthesizer is expected
   * to produce an update that preserves what the page already says rather than
   * silently discarding earlier sources.
   */
  readonly existingPage: ExistingPage | null;
}

export interface WikiSynthesizer {
  readonly name: string;
  synthesize(request: SynthesisRequest): Promise<WikiPageDraft>;
}

export const MAX_SLUG_LENGTH = 80;
const MAX_LINKS = 50;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;

/** Turn a human title into a slug accepted by @wikern/knowledge. */
export function slugify(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug === '' ? 'untitled' : slug;
}

/**
 * Extract `[[slug]]` and `[[slug|label]]` references from markdown-like text.
 * Returns unique, normalized slugs in first-seen order. Self-links and slugs
 * that do not match the page slug shape are dropped.
 */
export function extractWikiLinks(content: string, selfSlug: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of content.matchAll(WIKI_LINK_RE)) {
    const raw = match[1];
    if (raw === undefined) continue;
    const candidate = slugify(raw);
    if (candidate === selfSlug || !SLUG_RE.test(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

function provenanceLine(source: SourceMaterial): string {
  const origin = source.uri === null ? '' : ` — ${source.uri}`;
  return `> Source: ${source.title}${origin} (source \`${source.id}\`)`;
}

/**
 * Deterministic, offline synthesis.
 *
 * New page: the source content becomes the page body with a provenance header.
 * Existing page: the source is appended as an update section instead of
 * replacing prior content, so the page accumulates its sources rather than
 * losing them. Identical content already present is a no-op (the page layer's
 * digest comparison then returns the existing version unchanged).
 */
export const extractiveSynthesizer: WikiSynthesizer = {
  name: 'extractive',
  synthesize(request: SynthesisRequest): Promise<WikiPageDraft> {
    const { source, existingPage } = request;
    const trimmedContent = source.content.trim();

    if (existingPage === null) {
      const slug = slugify(source.title);
      const body = `# ${source.title}\n\n${provenanceLine(source)}\n\n${trimmedContent}\n`;
      return Promise.resolve({
        slug,
        title: source.title,
        body,
        links: extractWikiLinks(trimmedContent, slug).map((toSlug) => ({
          toSlug,
          relation: 'related',
        })),
      });
    }

    const alreadyPresent = existingPage.body.includes(trimmedContent);
    const body = alreadyPresent
      ? existingPage.body
      : `${existingPage.body.trimEnd()}\n\n## Update: ${source.title}\n\n${provenanceLine(source)}\n\n${trimmedContent}\n`;

    return Promise.resolve({
      slug: existingPage.slug,
      title: existingPage.title,
      body,
      links: extractWikiLinks(trimmedContent, existingPage.slug).map((toSlug) => ({
        toSlug,
        relation: 'related',
      })),
    });
  },
};
