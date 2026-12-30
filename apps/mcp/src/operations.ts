/**
 * SQL-backed implementation of the MCP tool operations.
 *
 * Every operation opens one tenant-scoped unit of work through withTenant, so
 * the MCP surface never touches a tenant GUC directly and never queries outside
 * a transaction. Data access still goes through the owning modules: this file
 * only orchestrates them and serialises dates for JSON transport.
 */

import type pg from 'pg';
import { withTenant } from '@wikern/shared';
import { listSources, sourcesForPage } from '@wikern/ingestion';
import {
  backlinks,
  listPages,
  outboundLinks,
  readPage,
  readVersion,
  type PageVersion,
} from '@wikern/knowledge';
import { readReceipt } from '@wikern/retrieval';
import {
  ingestWikiSource,
  queryWiki,
  saveDiscovery,
  updateWikiFromSource,
  type Citation,
} from '@wikern/wiki';
import type {
  IngestSourceArgs,
  LimitArgs,
  QueryWikiArgs,
  ReadPageArgs,
  ReadReceiptArgs,
  ReadVersionArgs,
  SaveDiscoveryArgs,
  UpdateWikiArgs,
  WikiOperations,
} from './tools.ts';

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function serializePage(page: PageVersion): Record<string, unknown> {
  return {
    pageId: page.pageId,
    slug: page.slug,
    versionId: page.versionId,
    versionNumber: page.versionNumber,
    title: page.title,
    body: page.body,
    contentDigest: page.contentDigest,
    parentVersionId: page.parentVersionId,
    authorType: page.authorType,
    authorId: page.authorId,
    createdAt: iso(page.createdAt),
  };
}

function serializeCitation(citation: Citation): Record<string, unknown> {
  return {
    index: citation.index,
    slug: citation.slug,
    title: citation.title,
    versionId: citation.versionId,
    versionNumber: citation.versionNumber,
    score: citation.score,
    snippet: citation.snippet,
    lexicalRank: citation.lexicalRank,
    semanticRank: citation.semanticRank,
    body: citation.body,
  };
}

export interface SqlOperationsOptions {
  readonly agentId?: string;
}

export function createSqlOperations(
  pool: pg.Pool,
  tenantId: string,
  options: SqlOperationsOptions = {},
): WikiOperations {
  const agent = options.agentId;

  return {
    async ingestSource(args: IngestSourceArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const result = await ingestWikiSource(uow, {
          title: args.title,
          content: args.content,
          ...(args.contentType !== undefined ? { contentType: args.contentType } : {}),
          ...(args.uri !== undefined ? { uri: args.uri } : {}),
          ...(agent !== undefined ? { agentId: agent } : {}),
        });
        return {
          created: result.created,
          source: {
            id: result.source.id,
            title: result.source.title,
            contentType: result.source.contentType,
            uri: result.source.uri,
            contentDigest: result.source.contentDigest,
            createdAt: iso(result.source.createdAt),
          },
        };
      });
    },

    async updateWiki(args: UpdateWikiArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const result = await updateWikiFromSource(uow, {
          sourceId: args.sourceId,
          ...(args.slug !== undefined ? { slug: args.slug } : {}),
          ...(agent !== undefined ? { agentId: agent } : {}),
        });
        return {
          source: {
            id: result.source.id,
            title: result.source.title,
            contentDigest: result.source.contentDigest,
          },
          page: serializePage(result.page),
          created: result.created,
          updated: result.updated,
          alreadyApplied: result.alreadyApplied,
          synthesizer: result.synthesizer,
          links: result.links,
          unresolvedLinks: result.unresolvedLinks,
        };
      });
    },

    async queryWiki(args: QueryWikiArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const result = await queryWiki(uow, {
          query: args.query,
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        return {
          query: result.query,
          mode: result.mode,
          degradedReason: result.degradedReason,
          receiptId: result.receiptId,
          citations: result.citations.map(serializeCitation),
        };
      });
    },

    async readPage(args: ReadPageArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const page = await readPage(uow, args.slug);
        const sources = await sourcesForPage(uow, args.slug);
        const links = await outboundLinks(uow, page.versionId);
        const incoming = await backlinks(uow, args.slug);
        return {
          ...serializePage(page),
          sources: sources.map((s) => ({
            id: s.id,
            title: s.title,
            contentType: s.contentType,
            uri: s.uri,
            contentDigest: s.contentDigest,
            createdAt: iso(s.createdAt),
          })),
          links: links.map((l) => ({
            toSlug: l.toSlug,
            relation: l.relation,
            createdAt: iso(l.createdAt),
          })),
          backlinks: incoming,
        };
      });
    },

    async readVersion(args: ReadVersionArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const version = await readVersion(uow, args.versionId);
        return serializePage(version);
      });
    },

    async saveDiscovery(args: SaveDiscoveryArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const result = await saveDiscovery(uow, {
          slug: args.slug,
          title: args.title,
          body: args.body,
          ...(args.expectedVersionId !== undefined ? { expectedVersionId: args.expectedVersionId } : {}),
          ...(agent !== undefined ? { agentId: agent } : {}),
        });
        return {
          page: serializePage(result.page),
          created: result.created,
          updated: result.updated,
        };
      });
    },

    async listPages(args: LimitArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const pages = await listPages(uow, args.limit ?? 50);
        return {
          pages: pages.map((p) => ({
            pageId: p.pageId,
            slug: p.slug,
            versionId: p.versionId,
            versionNumber: p.versionNumber,
            title: p.title,
            updatedAt: iso(p.updatedAt),
          })),
        };
      });
    },

    async listSources(args: LimitArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const sources = await listSources(uow, args.limit ?? 50);
        return {
          sources: sources.map((s) => ({
            id: s.id,
            title: s.title,
            contentType: s.contentType,
            uri: s.uri,
            contentDigest: s.contentDigest,
            createdAt: iso(s.createdAt),
          })),
        };
      });
    },

    async readReceipt(args: ReadReceiptArgs): Promise<unknown> {
      return withTenant(pool, tenantId, async (uow) => {
        const receipt = await readReceipt(uow, args.receiptId);
        return {
          id: receipt.id,
          query: receipt.query,
          mode: receipt.mode,
          degradedReason: receipt.degradedReason,
          createdAt: iso(receipt.createdAt),
          hits: receipt.hits,
        };
      });
    },
  };
}
