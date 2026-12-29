/**
 * The synthesis seam: deterministic, offline drafts plus link extraction.
 * These tests pin the properties the wiki loop relies on — stable slugs,
 * provenance-bearing bodies, append-not-overwrite updates, and no self-links.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractiveSynthesizer,
  extractWikiLinks,
  slugify,
  type SourceMaterial,
} from '../../packages/agent-platform/src/index.ts';

const source: SourceMaterial = {
  id: '11111111-1111-7111-8111-111111111111',
  title: 'Deployment Runbook',
  content: 'Deploy with `pnpm dev`. See [[rollback-guide]] and [[rollback-guide|Rollback]].',
  contentType: 'text/markdown',
  uri: 'https://example.test/deploy',
};

test('slugify normalises titles into valid page slugs', () => {
  assert.equal(slugify('Deployment Runbook!'), 'deployment-runbook');
  assert.equal(slugify('Café / résumé notes'), 'cafe-resume-notes');
  assert.equal(slugify('   '), 'untitled');
  assert.equal(slugify('---'), 'untitled');
  const long = slugify('a'.repeat(200));
  assert.ok(long.length <= 80);
  assert.match(long, /^[a-z0-9][a-z0-9_-]*$/);
});

test('extractWikiLinks deduplicates, normalises and drops self-links', () => {
  const links = extractWikiLinks(
    '[[rollback-guide]] [[rollback-guide|Again]] [[Café Notes]] [[deployment-runbook]] [[rollback-guide]]',
    'deployment-runbook',
  );
  assert.deepEqual(links, ['rollback-guide', 'cafe-notes']);
});

test('extractive synthesis creates a page that carries provenance and links', async () => {
  const draft = await extractiveSynthesizer.synthesize({ source, existingPage: null });

  assert.equal(extractiveSynthesizer.name, 'extractive');
  assert.equal(draft.slug, 'deployment-runbook');
  assert.equal(draft.title, 'Deployment Runbook');
  assert.match(draft.body, /^# Deployment Runbook/);
  assert.match(draft.body, /Source: Deployment Runbook/);
  assert.match(draft.body, /https:\/\/example\.test\/deploy/);
  assert.match(draft.body, new RegExp(source.id));
  assert.match(draft.body, /pnpm dev/);
  assert.deepEqual(draft.links, [{ toSlug: 'rollback-guide', relation: 'related' }]);
});

test('extractive synthesis appends an update instead of overwriting an existing page', async () => {
  const existingBody = '# Deployment Runbook\n\nOriginal guidance.\n';
  const draft = await extractiveSynthesizer.synthesize({
    source,
    existingPage: {
      slug: 'deployment-runbook',
      title: 'Deployment Runbook',
      body: existingBody,
      versionId: '22222222-2222-7222-8222-222222222222',
    },
  });

  assert.equal(draft.slug, 'deployment-runbook');
  assert.equal(draft.title, 'Deployment Runbook');
  assert.match(draft.body, /Original guidance\./);
  assert.match(draft.body, /## Update: Deployment Runbook/);
  assert.match(draft.body, /pnpm dev/);
});

test('re-applying identical content is a no-op draft', async () => {
  const existingBody = `# Deployment Runbook\n\n${source.content.trim()}\n`;
  const draft = await extractiveSynthesizer.synthesize({
    source,
    existingPage: {
      slug: 'deployment-runbook',
      title: 'Deployment Runbook',
      body: existingBody,
      versionId: '22222222-2222-7222-8222-222222222222',
    },
  });

  assert.equal(draft.body, existingBody);
});
