# WhatsApp Agents SDK

## Purpose

Defines `@whatsapp-agents/sdk`, the public TypeScript framework for building deterministic, pull-only WhatsApp domain agents and loopback Domain MCP servers on top of `wa-mcp-gateway` V1.2 with formal `bot` vs `personal` account role helpers, Business Menu support, and pluggable notification sinks.

## Requirements

### Requirement: Fail-closed V1.2 gateway capability and scope gate at startup
`@whatsapp-agents/sdk` MUST query `wa_accounts_list` at runtime startup, verify required `gatewayCapabilities` flags (all eight V1.1 flags plus opt-in V1.2 flags such as `structured_menu_options` and `account_role_metadata` when required by the agent), verify explicit `readAliasIds` scoping, and abort startup fail-closed if any required capability or alias scope is missing.

#### Scenario: Agent requiring V1.2 menu support fails closed against an older gateway
- **WHEN** an agent starts with `requireCapabilities: ["structured_menu_options", "account_role_metadata"]` against a gateway advertising only V1.1 capabilities
- **THEN** startup aborts before starting the pull loop or Domain MCP server and reports the missing capability identifiers

#### Scenario: Agent with valid V1.2 capabilities and scoped readAliasIds starts cleanly
- **WHEN** `wa_accounts_list` returns all required V1.1/V1.2 capabilities and non-empty authorized `readAliasIds` matching the agent's configured aliases
- **THEN** the capability gate succeeds and starts the pull loop, outbox sender, scheduler, and optional Domain MCP server

### Requirement: Single-SQLite-transaction pull loop, outbox, and IANA calendar scheduler
The SDK MUST maintain one per-agent SQLite database (`WAL`, `synchronous=FULL`, `foreign_keys=ON`, exclusive single-instance process lock) unifying inbound message deduplication, cursor advancement, staleness TTL guards, domain state transitions, idempotent outbox enqueueing (using a separate zero-read `proactive_send_only` token when configured), IANA-timezone calendar-slot scheduling, and condition monitors.

#### Scenario: Crash after domain transition neither duplicates sends nor skips messages
- **WHEN** an agent processes an inbound message and enqueues a reply inside a single SQLite transaction and restarts before delivery completes
- **THEN** the cursor and outbox row are persisted atomically, and on restart the outbox sender dispatches the queued message using its deterministic `idempotencyKey` without re-running the inbound handler

#### Scenario: Calendar-slot scheduler fires once per local IANA slot across restarts
- **WHEN** an agent defines a weekly schedule in an IANA timezone such as `America/Argentina/Buenos_Aires` and restarts within the same scheduled window
- **THEN** the schedule slot executes at most once and persists its slot ledger entry atomically with any enqueued proactive notification

### Requirement: First-class bot vs personal account role guardrails in SDK
The SDK MUST expose formal `AccountRole` (`"bot" | "personal"`) configuration and runtime checks so agents declare the account role each channel expects, verify the bound account's reported `role` from `wa_accounts_list` (`account_role_metadata`), enforce conservative pacing defaults on `personal` accounts, and refuse to run proactive notification sinks on a `personal` account unless explicitly overridden.

#### Scenario: Proactive notification agent refuses to bind to a personal account by default
- **WHEN** an agent configures a proactive digest or control-group channel expecting `role: "bot"` and `wa_accounts_list` reports the target account has `role: "personal"`
- **THEN** startup fails closed with an account-role mismatch error explaining that automated notification channels MUST use a dedicated `bot` account

#### Scenario: Personal-role interactive helper enforces human-pacing and Business Menu helpers
- **WHEN** a workflow operates on a `personal` account and receives an inbound message carrying structured untrusted `menuOptions` (`buttons`, `list`, or `native_flow`)
- **THEN** the SDK exposes typed untrusted menu descriptors and a helper calling `wa_menu_reply` that surfaces explicit `ERR_UNSUPPORTED_OPERATION` / `wa_send_text` fallback metadata without silently downgrading scopes

### Requirement: Hardened loopback Domain MCP server scaffold preserving I1–I5
The SDK MUST provide a loopback-only (`127.0.0.1`) Streamable HTTP Domain MCP server rejecting non-loopback `Host` or any `Origin` with HTTP `403`, filtering tools by caller token scopes (`read`, `propose`, `notify` only), failing closed on forbidden tool names (`confirm`, `channel_handle_inbound`) or scopes at startup, and wrapping untrusted text in `{ untrusted: true, text }` envelopes.

#### Scenario: Forbidden confirmation tool registration fails closed at startup
- **WHEN** a domain agent attempts to register an MCP tool named `billcutter_confirm_cancel` or a token scope named `confirm`
- **THEN** the Domain MCP server refuses to start and throws `ERR_FORBIDDEN_TOOL_NAME` or `ERR_FORBIDDEN_SCOPE`

#### Scenario: Caller token sees and invokes only its granted scopes
- **WHEN** a client authenticates with a `read`-scoped bearer token
- **THEN** `tools/list` omits `propose` and `notify` tools and direct `tools/call` attempts on out-of-scope tools fail closed with authorization error

### Requirement: Pluggable Notification Sinks for agent updates
The SDK MUST define a pluggable `NotificationSink` interface supporting at least four built-in delivery targets—`whatsapp-group` (dedicated group on a `bot` account), `whatsapp-dm` (1:1 chat on a `bot` account), `mcp-pull` (persisted inbox readable via Domain MCP without pushing WhatsApp messages), and `ics-calendar` (deterministic `.ics` calendar feed/export for deadlines and renewal dates)—plus an optional local dashboard event feed.

#### Scenario: Agent delivers updates only to user-selected notification sinks
- **WHEN** a user configures an agent with `["mcp-pull", "ics-calendar"]` and disables WhatsApp push sinks
- **THEN** scheduled reminders persist into the local inbox and `.ics` export without calling `wa_send_text` on `wa-mcp-gateway`

#### Scenario: Agent configured for dedicated WhatsApp group posts via proactive zero-read token
- **WHEN** a user configures `whatsapp-group` pointing to an owner-created `bot` group alias
- **THEN** the sink dispatches bounded formatted summaries through the gateway's outbox using the agent's `proactive_send_only` token and deterministic idempotency key

### Requirement: Project scaffolding via create-wa-agent CLI
The `whatsapp-agents` repository MUST ship a `create-wa-agent` CLI template that generates a clean, buildable, linted, and tested domain agent workspace wired to `@whatsapp-agents/sdk`, V1.2 capability checks, and a sample Domain MCP tool.

#### Scenario: Generated starter agent compiles and passes unit tests out of the box
- **WHEN** a developer runs `create-wa-agent my-agent`
- **THEN** the generated directory contains a TypeScript project, SQLite store wiring, sample Domain MCP server, and passing Vitest tests with zero hardcoded personal identifiers
