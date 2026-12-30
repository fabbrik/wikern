-- 0010 — pages, versions, links: the product's core.
--
-- Everything before this migration is plumbing (tenancy, audit, outbox, retention).
-- This is the first migration that stores knowledge, and it establishes the one
-- invariant the whole product rests on: **a page version, once written, never
-- changes**. Search indexes, embeddings and context packages are derived from a
-- version and are meaningless if the version underneath them can be edited.
--
-- Follows the AD-5 convention established in 0002: tenant_id on every table,
-- ENABLE + FORCE row level security, one tenant_id policy. No page-level
-- permission predicate belongs here.
--
-- Forward-only (NFR-35). Never edit this file once it has shipped.

-- ---------------------------------------------------------------------------
-- page — the stable identity of a document.
--
-- Deliberately thin. A page holds no content: it is a name that survives every
-- edit, so links and citations can point at "the deployment runbook" rather than
-- at one revision of it. Content lives in page_version, always.
-- ---------------------------------------------------------------------------
CREATE TABLE page (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  -- Human- and agent-addressable name. An agent asking for context by slug is the
  -- common path, so this is the natural key and carries the uniqueness constraint.
  slug       text        NOT NULL,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Slugs are unique per tenant, not globally: two organizations both having a
  -- page called `onboarding` is normal, and a global constraint would leak the
  -- existence of another tenant's page through a uniqueness violation.
  CONSTRAINT page_slug_unique_per_tenant UNIQUE (tenant_id, slug),

  -- Rejects '', '  ', and any slug with whitespace or a path separator. A slug is
  -- an addressable name that will appear in URLs and MCP tool arguments; allowing
  -- spaces or slashes turns every downstream consumer into a parser.
  CONSTRAINT page_slug_shape CHECK (slug ~ '^[a-z0-9][a-z0-9_-]*$')
);

CREATE INDEX page_tenant_id_idx ON page (tenant_id, updated_at DESC);

ALTER TABLE page ENABLE ROW LEVEL SECURITY;
ALTER TABLE page FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON page
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- page_version — immutable content. The heart of the system.
-- ---------------------------------------------------------------------------
CREATE TABLE page_version (
  id            uuid        PRIMARY KEY,
  tenant_id     uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  page_id       uuid        NOT NULL REFERENCES page (id) ON DELETE CASCADE,

  -- Monotonic per page, starting at 1. A human-meaningful "version 4" is what
  -- appears in citations and audit questions; the uuid is for machines.
  version_number integer    NOT NULL,

  title         text        NOT NULL,
  body          text        NOT NULL,

  -- SHA-256 of the canonical content. Two purposes: cheap change detection on
  -- edit (skip writing a version identical to its parent), and a stable content
  -- identifier that survives being copied out of this database — which is what
  -- makes a retrieval receipt verifiable rather than merely recorded.
  content_digest text       NOT NULL,

  -- The version this one was derived from. NULL for the first version of a page.
  -- Kept as an explicit edge rather than inferred from version_number - 1 so that
  -- the lineage stays intact if versions are ever created concurrently.
  parent_version_id uuid    REFERENCES page_version (id) ON DELETE RESTRICT,

  -- Who wrote it. Agents write here too, which is the point: the maintenance model
  -- assumes an agent proposes and a human approves, so authorship must distinguish
  -- them. Matches the actor convention in packages/shared/src/audit-entry.ts.
  author_type   text        NOT NULL,
  author_id     uuid        NOT NULL,

  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT page_version_number_unique UNIQUE (tenant_id, page_id, version_number),
  CONSTRAINT page_version_number_positive CHECK (version_number >= 1),
  CONSTRAINT page_version_digest_shape CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT page_version_author_type CHECK (author_type IN ('human', 'agent', 'system')),

  -- Version 1 has no parent; every later version must have one. Without this a
  -- history can silently fork into two roots and "what did this page say before?"
  -- stops having a single answer.
  CONSTRAINT page_version_root_has_no_parent CHECK (
    (version_number = 1 AND parent_version_id IS NULL) OR
    (version_number > 1 AND parent_version_id IS NOT NULL)
  )
);

-- Reading a page means "give me the newest version", and reading its history means
-- "give me all versions newest-first". One index serves both.
CREATE INDEX page_version_page_idx ON page_version (tenant_id, page_id, version_number DESC);

-- Content-addressed lookup: "has this exact content been stored before?"
CREATE INDEX page_version_digest_idx ON page_version (tenant_id, content_digest);

ALTER TABLE page_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_version FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON page_version
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Immutability, enforced by the database rather than by convention.
--
-- This is the single most important line in the schema. The product's claim is
-- that you can prove what context an agent consumed; that claim is worth nothing
-- if a version can be edited after the fact. Application-level discipline is not
-- sufficient — a migration, a psql session, or one careless UPDATE in a future
-- story would break it silently and nothing would notice.
--
-- Correcting a version is done the way the domain intends: write a new version.
-- Removing content entirely is a deletion of the whole page (ON DELETE CASCADE
-- above), which is a visible, deliberate act rather than a quiet rewrite.
CREATE FUNCTION page_version_is_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'page_version is append-only: % on version % rejected. Write a new version instead.',
    TG_OP, OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;

-- UPDATE and DELETE only. INSERT is how versions are created, and DELETE of the
-- parent page still cascades, because dropping a page is intentional whereas
-- editing one version in place is always a mistake.
CREATE TRIGGER page_version_no_update
  BEFORE UPDATE ON page_version
  FOR EACH ROW EXECUTE FUNCTION page_version_is_immutable();

CREATE TRIGGER page_version_no_delete
  BEFORE DELETE ON page_version
  FOR EACH ROW
  -- Lets `DELETE FROM page` cascade through, while still rejecting a direct
  -- DELETE against page_version. pg_trigger_depth() is 0 for a statement issued
  -- by a client and > 0 when the delete arrives via the foreign key's own
  -- internal action.
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION page_version_is_immutable();

-- ---------------------------------------------------------------------------
-- page_current — which version is live right now.
--
-- Split out from `page` rather than held as a nullable current_version_id column,
-- for two reasons. It removes the circular foreign key between page and
-- page_version that would force one of them to be nullable and both of them to be
-- written in a specific order. And it makes "this page has content" a row that
-- exists rather than a column that is not null, which is the shape the queries
-- actually want.
-- ---------------------------------------------------------------------------
CREATE TABLE page_current (
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  page_id    uuid        PRIMARY KEY REFERENCES page (id) ON DELETE CASCADE,
  version_id uuid        NOT NULL REFERENCES page_version (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX page_current_tenant_idx ON page_current (tenant_id, updated_at DESC);

ALTER TABLE page_current ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_current FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON page_current
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- page_link — typed relationships between pages.
--
-- Links hang off a VERSION, not off a page. A link is part of the content that
-- was written, so "what did this page point at in version 3?" has an answer.
-- Hanging links off the page instead would make the graph mutable and retroactive,
-- and the traversal an agent performed last week would be unreproducible.
-- ---------------------------------------------------------------------------
CREATE TABLE page_link (
  id              uuid        PRIMARY KEY,
  tenant_id       uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  from_version_id uuid        NOT NULL REFERENCES page_version (id) ON DELETE CASCADE,

  -- Points at the page, not a version: a link means "see the deployment runbook",
  -- which should resolve to whatever the runbook says now. The version-pinned
  -- record of what it said at retrieval time is a receipt's job (migration 0012),
  -- not a link's.
  to_page_id      uuid        NOT NULL REFERENCES page (id) ON DELETE CASCADE,

  -- Free-text relationship label ('depends-on', 'supersedes', 'see-also').
  -- Deliberately not an enum: link vocabulary is domain-specific and every
  -- enumeration of it would be wrong for the next domain. A CHECK on shape, not
  -- on membership.
  relation        text        NOT NULL,

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT page_link_unique UNIQUE (from_version_id, to_page_id, relation),
  CONSTRAINT page_link_relation_shape CHECK (relation ~ '^[a-z0-9][a-z0-9_-]*$')

  -- No self-reference constraint here, deliberately. "A page must not link to
  -- itself" compares from_version_id's OWNING PAGE against to_page_id, and a CHECK
  -- constraint cannot read another table. Enforced in @wikern/knowledge instead,
  -- where the owning page is already in hand. Noted rather than silently omitted,
  -- because the obvious CHECK (from_version_id <> to_page_id) compares a version
  -- id to a page id — it would never fire and would read as protection.
);

-- Outbound traversal: "what does this version point at?"
CREATE INDEX page_link_from_idx ON page_link (tenant_id, from_version_id);

-- Inbound traversal: "what points at this page?" — the backlinks query, and the
-- one that makes a wiki a graph rather than a pile of documents.
CREATE INDEX page_link_to_idx ON page_link (tenant_id, to_page_id);

ALTER TABLE page_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_link FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON page_link
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
