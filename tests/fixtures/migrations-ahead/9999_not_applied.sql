-- fixture: a migration that exists on disk but was never applied.
-- Used to prove readiness fails while migrations are pending (FR-265).
SELECT 1;
