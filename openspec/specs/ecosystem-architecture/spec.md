# Ecosystem Architecture

## Purpose

Defines the three-repository public open-source topology (`wa-mcp-gateway` -> `whatsapp-agents` -> `billcutter`), clean-history open-source hygiene, progressive deployment tiers, and strict separation between public reusable frameworks and private personal agent repositories.

## Requirements

### Requirement: Acyclic three-repository open-source dependency topology
The ecosystem SHALL be organized into three independent MIT-licensed public repositories with strictly acyclic dependencies: `wa-mcp-gateway` (Layer 1: domain-agnostic WhatsApp MCP infrastructure), `whatsapp-agents` (Layer 2: reusable agent SDK, multi-client MCP/Skills sync, and local Control Center), and `billcutter` (Layer 3: cost-saving and bill-negotiation reference agent, portable skills, and community playbooks).

#### Scenario: Dependency direction stays strictly acyclic across repositories
- **WHEN** `whatsapp-agents` and `billcutter` declare runtime and contract dependencies
- **THEN** `wa-mcp-gateway` imports zero packages or domain concepts from `whatsapp-agents` or `billcutter`
- **AND** `whatsapp-agents` integrates with `wa-mcp-gateway` strictly over its public V1.2 MCP and opt-in Owner HTTP Bridge contracts
- **AND** `billcutter` consumes `@whatsapp-agents/sdk` and targets `wa-mcp-gateway` V1.2 as a prerequisite without modifying gateway code

### Requirement: Clean-history public publishing and zero-PII CI gate
New public repositories (`whatsapp-agents` and `billcutter`) MUST be initialized with clean git history rather than exposing legacy private histories (`whatsapp-agent-gateway` or `personal-agents`), and every public repository MUST run an automated zero-PII and secret-hygiene CI gate on pull requests and pushes to `main`.

#### Scenario: Legacy private repositories remain private and decoupled
- **WHEN** `whatsapp-agents` and `billcutter` are published publicly under MIT license
- **THEN** `whatsapp-agent-gateway` and `personal-agents` remain private repositories
- **AND** zero household names, personal phone numbers, JIDs, account/ticket IDs, or private OneDrive/Moodle identifiers exist in public repository files or commit histories

#### Scenario: CI rejects accidental PII or credential leakage
- **WHEN** a commit in `whatsapp-agents` or `billcutter` introduces a real phone JID pattern, private token prefix, or personal fixture string matching the repository PII blocklist
- **THEN** the CI zero-PII check exits non-zero and blocks merging

### Requirement: Progressive deployment tiers preserving core fail-closed invariants
The ecosystem MUST support three deployment tiers—Tier 1 (`Desktop / Easy` via Docker Desktop and local Control Center), Tier 2 (`Self-Hosted` 24/7 Compose/systemd), and Tier 3 (`Hardened Linux` with dedicated OS UIDs and `sbx` microVM)—while preserving `read-only` defaults, mandates, `untrusted: true` framing, `ERR_SECRET_TRIPWIRE`, and the 12-tool Agent Plane across all tiers.

#### Scenario: Desktop tier surfaces security tradeoffs explicitly without weakening gateway defaults
- **WHEN** a non-technical user deploys Tier 1 (`Desktop / Easy`) on macOS or Windows
- **THEN** `wa-mcp-gateway` keeps `read-only` defaults, mandates, secret tripwire, and `egress-proxy` isolation intact
- **AND** `wa-owner doctor --profile desktop` surfaces explicit tradeoff warnings for shared desktop OS user and `ptrace_scope` instead of silently hiding them

### Requirement: Private personal-agents consumer migration path
The public `@whatsapp-agents/sdk` and `mcp-sync` packages MUST remain contract-compatible with the security invariants (I1–I9) required by private domain agents so `personal-agents` can consume them as external versioned dependencies without duplicating SDK code.

#### Scenario: Private domain agent consumes public SDK without losing security invariants
- **WHEN** a private agent from `personal-agents` imports `@whatsapp-agents/sdk`
- **THEN** startup capability gating, forbidden tool-name rejection (`confirm`, `channel_handle_inbound`), forbidden scope rejection, human-device origin verification, and single-SQLite-transaction pull/outbox/scheduler semantics continue to pass unchanged
