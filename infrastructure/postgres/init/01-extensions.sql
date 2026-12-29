-- pgvector must exist before any migration that creates an embedding column.
CREATE EXTENSION IF NOT EXISTS vector;
