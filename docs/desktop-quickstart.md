# Desktop Quickstart Guide (macOS, Windows & Linux)

This guide walks you through connecting **`wa-mcp-gateway` V1.2**, the local **WhatsApp Agents Control Center**, and your desktop AI client (**Claude Desktop**, **OpenCode**, **Cursor**, **Claude Code**, **Codex CLI**, or **Gemini CLI**) without typing raw WhatsApp JIDs (`@s.whatsapp.net` / `@lid`) or memorizing CLI flags.

---

## Before You Start

1. **Node.js 24+** installed locally (`node --version`).
2. **`wa-mcp-gateway` V1.2** running locally with its opt-in loopback **Owner HTTP Bridge** enabled on `http://127.0.0.1:8790` (disabled by default; enable only during setup or approvals).
3. **Choose your WhatsApp account roles deliberately:**
   - **`bot` (Recommended):** Use a dedicated secondary number for automated notifications, savings digests, and control groups.
   - **`personal` (Opt-in & bounded only):** Reserve your primary WhatsApp number strictly for temporary, single-target, human-paced negotiations with owner approval required.

> **Desktop vs Hardened Linux Security Tradeoffs**
>
> Tier 1 (`Desktop / Easy`) preserves all core `wa-mcp-gateway` invariants (`read-only` defaults, mandates, `untrusted: true` framing, `ERR_SECRET_TRIPWIRE`, egress isolation, and loopback-only binding). However, desktop operating systems run under a shared interactive user (`shared_desktop_os_user`) and cannot enforce Linux Yama `ptrace_scope=2` (`ptrace_scope_unverified_on_desktop`). Control Center displays these tradeoff notices explicitly on the Health tab. For 24/7 production isolation, deploy Tier 2 (Self-Hosted systemd) or Tier 3 (Hardened Linux with dedicated OS UIDs and `sbx` microVM).

---

## Step 1: Start the Local Control Center

```bash
git clone https://github.com/whatsapp-agents/whatsapp-agents.git
cd whatsapp-agents
npm ci --ignore-scripts
npm run build

CONTROL_CENTER_HOST=127.0.0.1 \
CONTROL_CENTER_PORT=8795 \
OWNER_BRIDGE_URL=http://127.0.0.1:8790 \
npm run control-center:start
```

Open **`http://127.0.0.1:8795`** in your browser.

> Control Center **refuses to start** on any non-loopback address (such as `0.0.0.0`), rejects foreign browser `Origin` or non-loopback `Host` headers with HTTP `403`, and enforces a per-process CSRF token on every mutation.

---

## Step 2: Pair with the Owner HTTP Bridge

1. Start `wa-mcp-gateway`'s Owner HTTP Bridge locally and copy the short-lived **`obp_...`** pairing secret printed in your terminal.
2. In Control Center, go to **1. Health & Pairing**, paste the `obp_...` secret, and click **Pair Bridge**.
   - Control Center exchanges `obp_...` for an `obs_...` session secret held **strictly in server process RAM** — it is never sent to your browser, never saved in `localStorage` or cookies, and never written to disk logs.
3. Click **Refresh Gateway Health** to review your gateway status and Desktop security tradeoff warnings.
4. If this is a fresh gateway installation, initialize the Owner Plane and enroll Step-Up confirmation (TOTP or passphrase).

---

## Step 3: Create an Account & Link WhatsApp via Live QR

1. Open **2. Accounts & QR Link**.
2. Choose **`Bot (Recommended for notifications & groups)`** (or `Personal` only if you specifically plan bounded personal negotiation), enter a display label, and click **Create Account**.
3. Enter the new Account ID under **Live WhatsApp Linking** and click **Start Live Linking**.
4. Scan the live QR code rendered directly in your browser using WhatsApp **Linked Devices** (or enter your E.164 phone number to use a pairing code instead).
   - QR codes are rendered offline with zero external CDNs and are never logged or written to disk.

---

## Step 4: Pick Chats by Display Name (Zero Raw JIDs)

1. Open **3. Chats & Aliases**.
2. Enter your Account ID and click **Load Synced Chats**.
3. Pick any synced contact or group by its human-readable display name, choose a friendly opaque alias (for example `isp_support`), and click **Register Alias**. You never need to inspect or copy `@s.whatsapp.net` or `@lid` JIDs.

---

## Step 5: Create a Dedicated Savings / Control Group (1-Click)

1. Open **4. 1-Click Savings Group**.
2. Select a **`bot`-role account** (Control Center rejects `personal`-role accounts for automated notification groups).
3. Enter a group name (for example `Billcutter Savings`) and opaque alias (`billcutter_group`), confirm Step-Up, and click **Create Savings Group & Issue Scoped Token**.
4. Copy the one-time **`proactive_send_only`** capability token (zero-read!) into your local domain agent's secret file (`chmod 600`).

---

## Step 6: Configure Role-Aware Mandate Presets & Approve Pending Sends

- **5. Mandate Presets:**
  - **`bot-control-group`**: Configures a group allowlist / digest mandate on a `bot` account.
  - **`personal-negotiation`**: Enforces a single target provider alias, bounded TTL (2–4 hours, default 3h), message budget (20–30 messages, default 25), human-pacing rolling rate limit (5 messages / 10 minutes), `approvalMode: "required"`, and displays the explicit Personal Account Risk Notice.
- **6. Pending Approvals:**
  - Whenever an agent drafts an outbound message requiring approval, review the strictly escaped **Untrusted Preview**, target alias, and approval reason, then click **Approve (Step-Up)** or **Reject & Refund Budget**.
  - Step-up codes are forwarded directly per request and **never cached**.

---

## Step 7: Connect Claude Desktop, OpenCode, or Other AI Clients (1-Click Sync)

1. Open **8. AI Client & Skills Sync**.
2. Choose a split profile adhering to **Invariant I7**:
   - **`ops`** (safe default: local Domain MCP servers only — no unrestricted gateway read)
   - **`wa-reader`** (gateway `read`-only profile)
   - **`negotiator`** / **`hermes`** (explicitly opt-in alias-scoped profiles)
3. Check **Claude Desktop**, **OpenCode**, or any other installed clients.
4. Click **Preview Dry-Run Diff** first to inspect the exact OS-specific paths and JSON/TOML/YAML changes without touching disk:
   - **macOS Claude Desktop:** `~/Library/Application Support/Claude/claude_desktop_config.json`
   - **Windows Claude Desktop:** `%APPDATA%\Claude\claude_desktop_config.json`
   - **Linux Claude Desktop / OpenCode:** `~/.config/Claude/claude_desktop_config.json`, `~/.config/opencode/opencode.json`
5. Click **Apply with Atomic Backup**. Existing third-party MCP servers are preserved byte-for-byte and a timestamped `.bak-*` backup is written automatically before atomic rename.
6. Restart Claude Desktop or OpenCode to load the synced MCP servers.

---

## Optional: Local Agents Overview (Read-Only)

To display read-only schedules, open cases, and savings summaries from local Domain MCP servers (such as `billcutter-agent`) on the **7. Agents Overview** tab, start Control Center with `CONTROL_CENTER_DOMAIN_MCPS`:

```bash
export CONTROL_CENTER_DOMAIN_MCPS='[
  {
    "id": "billcutter-agent",
    "name": "Billcutter Agent",
    "url": "http://127.0.0.1:8791/mcp",
    "readTokenFile": "/home/user/.config/billcutter/read-token"
  }
]'
npm run control-center:start
```

Control Center queries configured loopback Domain MCP servers strictly with your read-only bearer token (`tools/list`, `schedule_status`, and read-only summary tools only) and never requests write or send scopes.
