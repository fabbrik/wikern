-- 0014 — credential permission scopes (ADR 0002 Stage 2).
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- Each agent credential carries the explicit action scopes it may exercise on
-- protected endpoints. Actions mirror the `authorization.action` declarations
-- on endpoint contracts (for example `wiki.page.read`); `*` grants all actions
-- and `prefix.*` grants a namespace.
--
-- Existing credentials default to an empty array: authorization fails CLOSED
-- (they retain authentication but are denied protected actions) until reissued
-- with explicit scopes.

ALTER TABLE agent_credential
  ADD COLUMN scopes text[] NOT NULL DEFAULT '{}';
