# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report vulnerabilities privately via GitHub Security Advisories for this repository (`Security` -> `Report a vulnerability`). Include:

- Affected package or workspace (`@whatsapp-agents/sdk`, `@whatsapp-agents/mcp-sync`, `create-wa-agent`, or `@whatsapp-agents/control-center`)
- Clear reproduction steps or a minimal proof-of-concept
- Expected vs actual security invariant behavior

We aim to acknowledge reports within 72 hours and coordinate a fix and disclosure timeline with the reporter.

---

## Security Invariants (I1–I9)

`whatsapp-agents` is designed around fail-closed security invariants enforced in code and CI:

| ID | Invariant | Enforcement |
| --- | --- | --- |
| **I1** | **Loopback-only binding & anti-rebinding** | `@whatsapp-agents/sdk` Domain MCP servers and `@whatsapp-agents/control-center` refuse non-loopback bind addresses (`0.0.0.0`, `::`, LAN IPs) and reject non-loopback `Host` or untrusted `Origin` headers with HTTP `403`. Control Center enforces per-process CSRF tokens (`x-csrf-token`) on all mutations. |
| **I2** | **No autonomous confirmation tools/scopes** | Domain MCP startup fails closed (`ERR_FORBIDDEN_TOOL_NAME` / `ERR_FORBIDDEN_SCOPE`) if any tool or scope exposes `confirm` or `channel_handle_inbound`. |
| **I3** | **Untrusted content framing & RFC 8785 binding** | Inbound text and Business Menu options are wrapped as `{ untrusted: true, text }`; Control Center strictly HTML-escapes untrusted previews; canonical JSON (RFC 8785) binds approvals to exact content. |
| **I4** | **V1.2 capability gate & zero-read proactive tokens** | Agents abort startup fail-closed when required `gatewayCapabilities` or `readAliasIds` are absent. Proactive group notifications use zero-read `proactive_send_only` tokens. |
| **I5** | **Atomic SQLite determinism** | Pull cursors, deduplication, domain state transitions, IANA schedule slots, and idempotent outbox rows commit in a single SQLite transaction (`WAL`, `synchronous=FULL`, `foreign_keys=ON`). |
| **I6** | **Human-device origin verification** | Device-origin confirmation helpers require `direction === 'inbound'`, `origin === 'device'`, allowlisted `participantAliasId`, and bounded timestamp skew/staleness. |
| **I7** | **Split-profile client isolation** | `mcp-sync` separates `wa-reader`, `ops`, `negotiator`, and `hermes` profiles and aborts with `ERR_INVARIANT_I7` if unrestricted gateway `read` is combined with domain `propose`/`notify` scopes. |
| **I8** | **Formal `bot` vs `personal` account separation** | Recurring notifications and control groups require a `bot` account by default. `personal` accounts require single-alias targeting, bounded TTL/budgets, human pacing, and owner approval. |
| **I9** | **Ephemeral secret & zero-PII hygiene** | Control Center holds `obs_*` bridge session secrets strictly in server memory (never sent to the browser, `localStorage`, cookies, or logs). Step-up codes and QR payloads are never cached or written to disk. CI enforces `npm run check:pii`, `--ignore-scripts`, and single-version `zod`. |

---

## Progressive Deployment Tiers & Tradeoffs

Core gateway invariants (`read-only` defaults, mandates, `untrusted: true` framing, `ERR_SECRET_TRIPWIRE`, 12-tool Agent Plane, loopback binding) remain enforced across all tiers:

| Tier | Deployment Model | Isolation Profile & Explicit Tradeoffs |
| --- | --- | --- |
| **Tier 1: Desktop / Easy** | Local Node.js or Docker Desktop + Control Center (`127.0.0.1:8795`) | Fastest onboarding on macOS, Windows, and Linux. Explicitly surfaces `shared_desktop_os_user` and `ptrace_scope_unverified_on_desktop` warnings because desktop hosts share a single interactive OS user and do not enforce Linux Yama `ptrace_scope=2`. Revoke Control Center bridge sessions when idle. |
| **Tier 2: Self-Hosted 24/7** | Dedicated Linux VM/server with Compose or `deploy/systemd/wa-control-center.service` | Dedicated non-root service account, systemd filesystem/capability sandboxing, strict `UMask=0077`, and loopback-only services. |
| **Tier 3: Hardened Linux** | Separate `wa-owner` / `wa-agent` OS UIDs + `kernel.yama.ptrace_scope=2` + `sbx` microVM | Strongest OS-level plane isolation between Owner Plane, Gateway Plane, Agent Plane, and AI client processes. |

---

## WhatsApp Terms of Service & Baileys Notice

`wa-mcp-gateway` connects to WhatsApp Web using Baileys (an unofficial protocol client). Automated messaging may violate WhatsApp's Terms of Service and can result in temporary rate-limiting or permanent account suspension.

- **Always prefer a dedicated `bot` account** (separate secondary phone number) for recurring notifications, digests, and control groups.
- **Treat `personal` accounts as high-risk:** use them only with bounded temporary mandates (single target alias, 2–4 hour TTL, 20–30 message budget, human-pacing rolling limits, and `approvalMode: "required"`), and stop automated replies immediately whenever a human advisor joins or asks for binding confirmation.
- **Never commit real phone numbers, JIDs, tokens, or personal chat exports.** All tests and fixtures in this repository must use synthetic data only (`1555...@s.whatsapp.net`).
