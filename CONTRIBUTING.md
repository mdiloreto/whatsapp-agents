# Contributing to whatsapp-agents

Thank you for contributing! `whatsapp-agents` is an MIT-licensed open-source framework built with strict security invariants, OpenSpec-driven design, and zero-PII hygiene.

---

## Development Setup

Requirements:
- Node.js 24+ (CI runs Node.js 26)
- npm with lifecycle scripts disabled (`npm ci --ignore-scripts`)

```bash
git clone https://github.com/whatsapp-agents/whatsapp-agents.git
cd whatsapp-agents
npm ci --ignore-scripts
npm run build
npm test
```

---

## Mandatory Quality & Security Gates

Every pull request must pass all of the following checks before merge:

```bash
npm ci --ignore-scripts
npm run check:pii
npm run build
npm run typecheck
npm run lint
npm test
npx --yes @fission-ai/openspec@1.14.3 validate --all --strict
```

### Key Rules for Contributors

1. **Zero PII & Synthetic Fixtures Only:**
   - Never include personal phone numbers, real `@s.whatsapp.net` / `@lid` JIDs, personal home directory paths, personal email addresses, or private tokens anywhere in code, tests, docs, or commit messages.
   - Use synthetic fixtures such as `15550001111@s.whatsapp.net` and `/home/wa-agent/...` or `/home/user/...`.
   - Verify with `npm run check:pii` (must report `0 findings`).
2. **Preserve Security Invariants (I1–I9):**
   - Do not weaken loopback bind checks, Host/Origin validation, CSRF checks, Invariant I7 split-profile separation, `bot` vs `personal` account-role guardrails, or forbidden confirmation tool checks.
   - Keep `apps/control-center` completely free of external CDN scripts/stylesheets and browser secret storage (`localStorage`/`sessionStorage`/cookies).
3. **Dependency Hygiene:**
   - Maintain a single pinned `zod` version across all workspaces (checked in CI).
   - Avoid adding native image/binary dependencies (`sharp`, `jimp`, etc.) or unnecessary third-party runtime packages.
4. **OpenSpec Alignment:**
   - Authoritative specifications live in `openspec/specs/`. Update specs alongside behavior changes and run `openspec validate --all --strict`.
5. **Conventional Commits:**
   - Use Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`) for commit messages and PR titles.

---

## Pull Request Checklist

- [ ] Changes stay scoped to the relevant workspace(s) and keep `wa-mcp-gateway` acyclic
- [ ] Unit and integration tests cover both happy paths and fail-closed security paths
- [ ] `npm run check:pii` passes with 0 findings
- [ ] `npm run build`, `npm run typecheck`, `npm run lint`, and `npm test` all pass
- [ ] OpenSpec validation (`openspec validate --all --strict`) passes
- [ ] Community standards in [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) are respected
