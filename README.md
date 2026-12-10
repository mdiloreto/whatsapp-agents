# whatsapp-agents

Reusable TypeScript SDK, cross-platform AI client MCP/Skills synchronizer, project scaffolding CLI, and local loopback **Control Center** for building fail-closed WhatsApp domain agents on top of [`wa-mcp-gateway`](https://github.com/whatsapp-agents/wa-mcp-gateway) V1.2.

---

## Ecosystem Architecture (Strictly Acyclic)

The open-source ecosystem is split into three independent MIT-licensed repositories with strict one-way dependencies:

```text
Layer 1: wa-mcp-gateway        (Domain-agnostic WhatsApp MCP infrastructure & Owner HTTP Bridge)
            ▲
            │ MCP V1.2 + Opt-In Owner HTTP Bridge (127.0.0.1:8790)
            │
Layer 2: whatsapp-agents       (This repo: SDK, mcp-sync, create-wa-agent, local Control Center)
            ▲
            │ @whatsapp-agents/sdk + @whatsapp-agents/mcp-sync
            │
Layer 3: billcutter            (Reference cost-saving & bill-negotiation agent + portable skills)
```

`wa-mcp-gateway` imports zero domain concepts from `whatsapp-agents` or `billcutter`.

---

## Workspaces

| Workspace | Package | Purpose |
| --- | --- | --- |
| [`packages/sdk`](packages/sdk) | `@whatsapp-agents/sdk` | Deterministic pull-only agent runtime, single-SQLite-transaction pull/outbox/IANA scheduler, `bot` vs `personal` account-role guardrails, Business Menu helpers, pluggable notification sinks (`whatsapp-group`, `whatsapp-dm`, `mcp-pull`, `ics-calendar`), and hardened loopback Domain MCP server scaffold. |
| [`packages/mcp-sync`](packages/mcp-sync) | `@whatsapp-agents/mcp-sync` | Cross-platform MCP config & portable `SKILL.md` synchronizer for Claude Desktop, Claude Code, OpenCode, Codex CLI, Cursor, Gemini CLI, and Hermes with Invariant I7 split-profile enforcement, `--dry-run`, `--check`, and atomic backups. |
| [`packages/create-wa-agent`](packages/create-wa-agent) | `create-wa-agent` | Scaffolding CLI generating a buildable, linted, tested domain agent workspace wired to `@whatsapp-agents/sdk`. |
| [`apps/control-center`](apps/control-center) | `@whatsapp-agents/control-center` | Strictly loopback-bound (`127.0.0.1:8795`) zero-CDN local Web UI for pairing with `wa-mcp-gateway`'s Owner HTTP Bridge, live QR linking, visual `knownChats` alias picking (zero raw JIDs), 1-click savings group creation, role-aware mandate presets, pending approvals inbox, read-only Domain MCP overview, and 1-click AI client sync. |

---

## Quickstart

- **Non-technical Desktop Users (macOS, Windows, Linux):** See [`docs/desktop-quickstart.md`](docs/desktop-quickstart.md).
- **Build & Start Control Center:**

```bash
npm ci --ignore-scripts
npm run build
npm run control-center:start
# Open http://127.0.0.1:8795
```

- **Scaffold a New Domain Agent:**

```bash
npx create-wa-agent my-agent
```

- **Sync MCP Configs & Skills to Desktop/CLI AI Clients:**

```bash
npx mcp-sync --profile ops --client claude-desktop,opencode --dry-run
```

---

## Core Security Invariants (I1–I9)

All workspaces preserve the ecosystem's fail-closed security invariants across Tier 1 (`Desktop / Easy`), Tier 2 (`Self-Hosted`), and Tier 3 (`Hardened Linux`):

- **I1 — Loopback & Transport Isolation:** Domain MCP servers and Control Center bind exclusively to loopback (`127.0.0.1`, `localhost`, `::1`), rejecting non-loopback `Host` and untrusted `Origin` headers with HTTP `403`.
- **I2 — No Autonomous Final Confirmation:** Domain MCP servers fail closed at startup if any tool name or scope contains `confirm` or `channel_handle_inbound`.
- **I3 — Content-Bound Approvals & Untrusted Framing:** Inbound WhatsApp messages and menu descriptors are wrapped in `{ untrusted: true, text }` envelopes; approvals bind deterministically to canonical RFC 8785 payloads.
- **I4 — Least-Privilege Capability & Alias Scoping:** Startup fails closed if required V1.2 `gatewayCapabilities` or authorized `readAliasIds` are missing; proactive group notifications use zero-read `proactive_send_only` tokens.
- **I5 — Single-Transaction Determinism & Outbox Idempotency:** Inbound deduplication, cursor advancement, domain state transitions, IANA schedule slots, and outbox enqueueing execute atomically inside one SQLite transaction.
- **I6 — Human-Device Origin Verification:** Confirmations and human commands verify `direction === 'inbound'`, `origin === 'device'`, allowlisted `participantAliasId`, and bounded timestamp freshness.
- **I7 — Split-Profile Client Separation:** `mcp-sync` separates `wa-reader`, `ops`, `negotiator`, and `hermes` profiles and aborts with `ERR_INVARIANT_I7` if unrestricted gateway `read` is mixed with domain `propose` or `notify` scopes.
- **I8 — Account Role Separation (`bot` vs `personal`):** Recurring notifications and control groups require a dedicated `bot` account by default; `personal` accounts enforce single-alias targeting, human pacing, bounded TTL/budgets, and explicit risk warnings.
- **I9 — Zero-PII & Ephemeral Secret Hygiene:** Bridge `obs_*` session secrets live strictly in server RAM; step-up codes and QR payloads are never cached or logged; CI enforces `npm run check:pii`.

See [`SECURITY.md`](SECURITY.md) for deployment tier tradeoffs, vulnerability reporting, and the Baileys / WhatsApp Terms of Service notice.

---

## Development & Verification

```bash
npm ci --ignore-scripts
npm run build
npm run typecheck
npm run lint
npm test
npm run check:pii
```

## License

MIT — see [`LICENSE`](LICENSE).
