# Control Center

## Purpose

Defines `control-center`, a loopback-only local Web UI shipped in `whatsapp-agents` that talks to `wa-mcp-gateway`'s opt-in Owner HTTP Bridge (`127.0.0.1:8790`) so non-technical macOS, Windows, and Linux desktop users can link WhatsApp, configure aliases and mandates, create a dedicated savings group, approve pending sends, and connect their AI app in a few clicks without touching raw JIDs or terminal commands.

## Requirements

### Requirement: Strictly loopback-bound Web UI with isolated bridge pairing
`control-center` MUST bind exclusively to `127.0.0.1:<port>` (never `0.0.0.0`), MUST pair with `wa-mcp-gateway`'s opt-in Owner HTTP Bridge (`127.0.0.1:8790`) using the bridge's short-lived pairing/session secret (`POST /owner-bridge/pair`), MUST reject requests with non-loopback `Host` or cross-site `Origin` headers with HTTP `403`, and MUST never persist QR payloads, bridge secrets, or capability tokens into browser `localStorage` or logs.

#### Scenario: Non-loopback bind or untrusted browser Origin is rejected
- **WHEN** `control-center` is started with a non-loopback bind address or receives a mutation request from a foreign `Origin`
- **THEN** startup refuses non-loopback binding and cross-origin HTTP requests fail closed with HTTP `403`

#### Scenario: Pairing session stays scoped to server memory and enforces step-up
- **WHEN** the user completes the local pairing step in `control-center` and triggers a sensitive Owner mutation (such as `group create` or `outbox approve`)
- **THEN** `control-center` forwards the user's step-up confirmation to the Owner HTTP Bridge without caching raw TOTP/passphrase values on disk or exposing secrets to Agent Plane endpoints

### Requirement: Guided desktop onboarding wizard (Zero raw JIDs)
`control-center` MUST provide a visual onboarding wizard covering desktop health/tradeoff checks (`wa-owner doctor --profile desktop`), step-up enrollment, live browser QR/pairing-code linking with `bot` vs `personal` role selection, visual alias picking via `knownChats` (zero raw JIDs), and 1-click AI client sync via `mcp-sync`.

#### Scenario: Non-technical user links a bot account and picks an existing chat without typing JIDs
- **WHEN** a user opens `http://127.0.0.1:8795`, selects `Role: Bot (Recommended for notifications & groups)`, scans the live QR rendered in the browser, and opens the alias picker
- **THEN** `control-center` lists synced chat/group display names from the Owner HTTP Bridge and registers the chosen alias without ever requiring the user to inspect or paste `@s.whatsapp.net` or `@lid` JIDs

### Requirement: 1-click dedicated WhatsApp group creation for agent notifications
`control-center` MUST provide a 1-click action to create a dedicated WhatsApp control/notification group (for example, `"Billcutter Savings"`) on a `bot`-role account via the Owner HTTP Bridge's step-up-gated `group create` endpoint, atomically registering its alias and issuing the scoped `proactive_send_only` token for the chosen domain agent.

#### Scenario: User creates a dedicated savings group from the UI
- **WHEN** a user clicks "Create Savings Group", enters the group name, selects themselves as participant, and confirms step-up
- **THEN** `control-center` creates the group through the Owner HTTP Bridge, displays the registered opaque alias (e.g. `alias_billcutter_group`), and wires it into the local agent configuration

### Requirement: Role-aware mandate presets and 1-click outbox approval inbox
`control-center` MUST offer role-aware mandate presets—including a single-target Personal Negotiation Mandate with bounded TTL, message budget, human pacing, and risk notice—and MUST render a live Pending Approvals Inbox where the owner previews untrusted outbound text and approves (with step-up) or rejects `pending_approval` items in one click.

#### Scenario: Owner approves or rejects a pending WhatsApp message from the inbox
- **WHEN** an agent queues an outbound message that lands in `pending_approval`
- **THEN** `control-center` displays the target alias name, message text, approval reason, and remaining mandate budget, and lets the owner click Approve (with step-up) or Reject (`owner_rejected`, refunding budget) without running CLI commands

### Requirement: Local savings and agent observability overview
`control-center` SHALL display a read-only local overview panel querying installed Domain MCP servers (such as `billcutter-agent`) using a `read`-only token to show active agents, scheduled job next-run times, open negotiations/claims, upcoming bill verifications, and estimated accumulated monthly savings.

#### Scenario: Dashboard renders live read-only status from billcutter-agent
- **WHEN** `billcutter-agent` is running on loopback and `control-center` loads the Overview tab
- **THEN** `control-center` shows active schedules, open cases, upcoming discount expirations, and total tracked savings using `read`-only MCP calls without requesting write or send scopes
