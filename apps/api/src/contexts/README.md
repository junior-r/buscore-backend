# Bounded contexts

Each context follows `domain/ → application/ (use cases + ports/) → infrastructure/ (adapters) →
presentation/`. `.dependency-cruiser.cjs` enforces the rules. Contexts are added when their phase
starts (see `../../../../docs/architecture/README.md`), never as empty folders.

| Context | Phase | Status |
|---|---|---|
| `ai-gateway` | 0 (policy), 3 (router + adapters) | Free-first policy in `domain/` |
| `identity` | 0 | Next |
| `catalog`, `lectures`, `ingestion`, `transcription` | 1 | — |
| `distribution` | 2 | — |
| `knowledge`, `search`, `qa` | 3 | — |
| `visual` | 4 | — |
| `voice` | 5 | — |
| `study` | 6 | — |
