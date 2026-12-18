import { escapeHtml } from './security.js';

export interface RenderUiOptions {
  readonly csrfToken: string;
  readonly bridgeUrl: string;
}

/**
 * Renders the self-contained, zero-CDN Control Center web application.
 *
 * Security invariants:
 * - Zero external scripts, stylesheets, or font URLs.
 * - CSRF token is held strictly in page memory (never written to localStorage/cookies).
 * - Untrusted message previews and chat display names are strictly escaped / rendered via textContent.
 * - Bridge session secrets (`obs_*`) never leave the server process.
 */
export function renderControlCenterHtml(options: RenderUiOptions): string {
  const safeCsrf = escapeHtml(options.csrfToken);
  const safeBridgeUrl = escapeHtml(options.bridgeUrl);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="wa-csrf-token" content="${safeCsrf}" />
  <title>WhatsApp Agents — Local Control Center</title>
  <style>
    :root {
      --bg: #0f172a;
      --surface: #1e293b;
      --surface-alt: #0b1220;
      --border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #22c55e;
      --accent-dark: #16a34a;
      --warn-bg: #451a03;
      --warn-border: #f59e0b;
      --warn-text: #fde68a;
      --danger-bg: #450a0a;
      --danger-border: #ef4444;
      --danger-text: #fecaca;
      --info-bg: #0c4a6e;
      --info-border: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 1rem 1.5rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    header h1 {
      margin: 0;
      font-size: 1.2rem;
      font-weight: 700;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      padding: 0.3rem 0.75rem;
      border-radius: 999px;
      font-size: 0.82rem;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface-alt);
    }
    .status-pill.ok { border-color: var(--accent); color: #86efac; }
    .status-pill.warn { border-color: var(--warn-border); color: var(--warn-text); }
    .layout {
      display: grid;
      grid-template-columns: 240px 1fr;
      min-height: calc(100vh - 68px);
    }
    @media (max-width: 820px) {
      .layout { grid-template-columns: 1fr; }
    }
    nav {
      background: var(--surface-alt);
      border-right: 1px solid var(--border);
      padding: 1rem 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    nav button {
      text-align: left;
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      border-radius: 0.5rem;
      padding: 0.6rem 0.85rem;
      font-size: 0.92rem;
      cursor: pointer;
    }
    nav button:hover { background: var(--surface); color: var(--text); }
    nav button.active {
      background: var(--surface);
      color: var(--text);
      border-color: var(--accent);
      font-weight: 600;
    }
    main {
      padding: 1.5rem;
      max-width: 980px;
      width: 100%;
    }
    .panel { display: none; }
    .panel.active { display: block; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 1.25rem;
      margin-bottom: 1.25rem;
    }
    .card h2, .card h3 { margin-top: 0; }
    .banner {
      border-radius: 0.65rem;
      padding: 0.9rem 1rem;
      margin-bottom: 1rem;
      border: 1px solid var(--warn-border);
      background: var(--warn-bg);
      color: var(--warn-text);
      font-size: 0.9rem;
    }
    .banner.danger {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .banner.info {
      border-color: var(--info-border);
      background: var(--info-bg);
      color: #e0f2fe;
    }
    label {
      display: block;
      font-size: 0.85rem;
      color: var(--muted);
      margin-bottom: 0.3rem;
      margin-top: 0.75rem;
    }
    input, select, textarea {
      width: 100%;
      padding: 0.55rem 0.75rem;
      border-radius: 0.45rem;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--text);
      font-size: 0.92rem;
    }
    .row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 0.85rem;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.4rem;
      padding: 0.55rem 1rem;
      border-radius: 0.45rem;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--text);
      font-weight: 600;
      cursor: pointer;
      margin-top: 0.85rem;
      margin-right: 0.5rem;
    }
    .btn.primary {
      background: var(--accent-dark);
      border-color: var(--accent);
      color: #ffffff;
    }
    .btn.danger {
      background: #991b1b;
      border-color: #ef4444;
      color: #ffffff;
    }
    pre {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      padding: 0.85rem;
      overflow-x: auto;
      font-size: 0.82rem;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .list-item {
      border: 1px solid var(--border);
      background: var(--surface-alt);
      border-radius: 0.55rem;
      padding: 0.85rem;
      margin-bottom: 0.75rem;
    }
    .badge {
      display: inline-block;
      font-size: 0.75rem;
      font-weight: 700;
      padding: 0.15rem 0.5rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      margin-right: 0.4rem;
    }
    .badge.bot { border-color: var(--accent); color: #86efac; }
    .badge.personal { border-color: var(--warn-border); color: var(--warn-text); }
    .badge.untrusted { border-color: var(--danger-border); color: var(--danger-text); }
    .qr-box {
      width: 260px;
      height: 260px;
      background: #ffffff;
      border-radius: 0.5rem;
      padding: 0.5rem;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.75rem;
    }
    .qr-box svg { width: 100%; height: 100%; }
    .muted { color: var(--muted); font-size: 0.86rem; }
    .checkbox-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 0.5rem;
      margin-top: 0.5rem;
    }
    .checkbox-item {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      padding: 0.45rem 0.65rem;
      border: 1px solid var(--border);
      border-radius: 0.45rem;
      background: var(--surface-alt);
      margin: 0;
      color: var(--text);
    }
    .checkbox-item input { width: auto; margin: 0; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>WhatsApp Agents — Local Control Center</h1>
      <div class="muted">Loopback-only BFF &middot; Bridge: ${safeBridgeUrl} &middot; Zero browser secret storage</div>
    </div>
    <div id="session-pill" class="status-pill warn">Not paired with Owner Bridge</div>
  </header>

  <div class="layout">
    <nav aria-label="Control Center Sections">
      <button type="button" class="active" data-tab="health">1. Health &amp; Pairing</button>
      <button type="button" data-tab="accounts">2. Accounts &amp; QR Link</button>
      <button type="button" data-tab="aliases">3. Chats &amp; Aliases</button>
      <button type="button" data-tab="group">4. 1-Click Savings Group</button>
      <button type="button" data-tab="mandates">5. Mandate Presets</button>
      <button type="button" data-tab="outbox">6. Pending Approvals</button>
      <button type="button" data-tab="overview">7. Agents Overview</button>
      <button type="button" data-tab="sync">8. AI Client &amp; Skills Sync</button>
    </nav>

    <main>
      <section id="tab-health" class="panel active">
        <div class="card">
          <h2>Desktop Security Tradeoffs &amp; Health</h2>
          <div id="tradeoffs-container"></div>
          <button type="button" class="btn" id="btn-refresh-health">Refresh Gateway Health</button>
          <pre id="health-output">Pair with the Owner HTTP Bridge to inspect gateway health.</pre>
        </div>

        <div class="card">
          <h3>Pair with Owner HTTP Bridge (In-Memory Session Only)</h3>
          <p class="muted">Paste the short-lived <code>obp_*</code> pairing secret printed by <code>wa-mcp-gateway</code>. The exchanged <code>obs_*</code> session secret stays strictly in server RAM and is never sent to this browser.</p>
          <label for="pairing-secret">Pairing Secret (<code>obp_*</code>)</label>
          <input id="pairing-secret" type="password" autocomplete="off" placeholder="obp_..." />
          <div>
            <button type="button" class="btn primary" id="btn-pair">Pair Bridge</button>
            <button type="button" class="btn" id="btn-rotate">Rotate Session</button>
            <button type="button" class="btn danger" id="btn-revoke">Revoke Session</button>
          </div>
          <pre id="pair-output"></pre>
        </div>

        <div class="card">
          <h3>Owner Plane Init &amp; Step-Up Enrollment</h3>
          <p class="muted">Step-up passphrases / TOTP codes are forwarded directly per request and never cached.</p>
          <label for="init-passphrase">Owner Step-Up Passphrase (for initial setup)</label>
          <input id="init-passphrase" type="password" autocomplete="off" />
          <button type="button" class="btn" id="btn-owner-init">Initialize Owner Plane</button>
          <pre id="init-output"></pre>
        </div>
      </section>

      <section id="tab-accounts" class="panel">
        <div class="card">
          <h2>Create Account (Bot vs Personal Role)</h2>
          <div class="banner info">
            <strong>Recommended:</strong> Use <code>bot</code> (dedicated secondary number) for notifications, digests, and control groups. Reserve <code>personal</code> strictly for bounded, temporary personal negotiations.
          </div>
          <div class="row">
            <div>
              <label for="account-label">Account Display Label</label>
              <input id="account-label" type="text" placeholder="e.g., Savings Bot" />
            </div>
            <div>
              <label for="account-role">Account Role</label>
              <select id="account-role">
                <option value="bot">Bot (Recommended for notifications &amp; groups)</option>
                <option value="personal">Personal (Bounded personal negotiation only)</option>
              </select>
            </div>
          </div>
          <button type="button" class="btn primary" id="btn-create-account">Create Account</button>
          <button type="button" class="btn" id="btn-refresh-accounts">Refresh Accounts</button>
          <div id="accounts-list" style="margin-top:1rem;"></div>
        </div>

        <div class="card">
          <h3>Live WhatsApp Linking (QR or Pairing Code)</h3>
          <p class="muted">QR codes stream live from the Owner HTTP Bridge and are never logged or saved to disk.</p>
          <div class="row">
            <div>
              <label for="link-account-id">Account ID</label>
              <input id="link-account-id" type="text" placeholder="acc_..." />
            </div>
            <div>
              <label for="link-phone">Optional E.164 Phone (for Pairing Code instead of QR)</label>
              <input id="link-phone" type="text" placeholder="Leave blank for live QR" />
            </div>
          </div>
          <button type="button" class="btn primary" id="btn-start-link">Start Live Linking</button>
          <div id="qr-container" class="qr-box" aria-live="polite"><span class="muted" style="color:#334155;">QR appears here</span></div>
          <pre id="link-status"></pre>
        </div>
      </section>

      <section id="tab-aliases" class="panel">
        <div class="card">
          <h2>Visual Alias Picker (Zero Raw JIDs)</h2>
          <p class="muted">Pick contacts and groups by their synced display names from <code>knownChats</code> without ever typing <code>@s.whatsapp.net</code> or <code>@lid</code> JIDs.</p>
          <div class="row">
            <div>
              <label for="chats-account-id">Account ID</label>
              <input id="chats-account-id" type="text" placeholder="acc_..." />
            </div>
            <div>
              <label for="alias-custom-name">Alias Name to Register</label>
              <input id="alias-custom-name" type="text" placeholder="e.g., provider_isp_support" />
            </div>
          </div>
          <button type="button" class="btn primary" id="btn-load-chats">Load Synced Chats</button>
          <button type="button" class="btn" id="btn-load-aliases">Load Registered Aliases</button>
          <div id="chats-list" style="margin-top:1rem;"></div>
          <h3>Registered Aliases</h3>
          <div id="aliases-list"></div>
        </div>
      </section>

      <section id="tab-group" class="panel">
        <div class="card">
          <h2>1-Click Dedicated Savings / Control Group</h2>
          <p class="muted">Creates a dedicated WhatsApp group on a <code>bot</code>-role account, registers its opaque alias, and optionally issues a scoped <code>proactive_send_only</code> token for local domain agents.</p>
          <div class="row">
            <div>
              <label for="group-account-id">Bot Account ID</label>
              <input id="group-account-id" type="text" placeholder="acc_bot_..." />
            </div>
            <div>
              <label for="group-subject">Group Name</label>
              <input id="group-subject" type="text" value="Billcutter Savings" />
            </div>
            <div>
              <label for="group-alias">Opaque Alias</label>
              <input id="group-alias" type="text" value="billcutter_group" />
            </div>
            <div>
              <label for="group-token-name">Agent Token Name (optional)</label>
              <input id="group-token-name" type="text" value="billcutter-proactive" />
            </div>
          </div>
          <label for="group-stepup">Step-Up Confirmation (TOTP / Passphrase — never cached)</label>
          <input id="group-stepup" type="password" autocomplete="off" />
          <button type="button" class="btn primary" id="btn-setup-group">Create Savings Group &amp; Issue Scoped Token</button>
          <pre id="group-output"></pre>
        </div>
      </section>

      <section id="tab-mandates" class="panel">
        <div class="card">
          <h2>Role-Aware Mandate Presets</h2>
          <div id="mandate-risk-banner" class="banner danger" style="display:none;"></div>
          <div class="row">
            <div>
              <label for="mandate-preset">Preset</label>
              <select id="mandate-preset">
                <option value="bot-control-group">Bot Control &amp; Savings Group</option>
                <option value="personal-negotiation">Personal Negotiation Mandate (Bounded)</option>
              </select>
            </div>
            <div>
              <label for="mandate-account-id">Account ID</label>
              <input id="mandate-account-id" type="text" placeholder="acc_..." />
            </div>
            <div>
              <label for="mandate-token-id">Agent Token ID(s)</label>
              <input id="mandate-token-id" type="text" placeholder="tok_... (comma-separated)" />
            </div>
            <div>
              <label for="mandate-alias-id">Target Alias ID</label>
              <input id="mandate-alias-id" type="text" placeholder="alias_..." />
            </div>
          </div>
          <div class="row">
            <div>
              <label for="mandate-ttl">TTL (minutes)</label>
              <input id="mandate-ttl" type="number" value="180" />
            </div>
            <div>
              <label for="mandate-budget">Message Budget</label>
              <input id="mandate-budget" type="number" value="25" />
            </div>
            <div>
              <label for="mandate-approval">Approval Mode</label>
              <select id="mandate-approval">
                <option value="required">required (Owner approves each send)</option>
                <option value="auto">auto (Bot digest / allowlist)</option>
              </select>
            </div>
          </div>
          <label for="mandate-stepup">Step-Up Confirmation (never cached)</label>
          <input id="mandate-stepup" type="password" autocomplete="off" />
          <button type="button" class="btn primary" id="btn-create-mandate">Create Mandate from Preset</button>
          <button type="button" class="btn" id="btn-refresh-mandates">Refresh Mandates</button>
          <pre id="mandate-output"></pre>
        </div>
      </section>

      <section id="tab-outbox" class="panel">
        <div class="card">
          <h2>Pending Approvals Inbox</h2>
          <p class="muted">Inspect untrusted outbound previews carefully before approving with step-up or rejecting (which refunds mandate budget).</p>
          <label for="outbox-stepup">Step-Up Confirmation for Approval (never cached)</label>
          <input id="outbox-stepup" type="password" autocomplete="off" placeholder="Enter step-up code right before clicking Approve" />
          <button type="button" class="btn" id="btn-refresh-outbox">Refresh Pending Queue</button>
          <div id="outbox-error" class="muted" role="alert"></div>
          <div id="outbox-list" style="margin-top:1rem;"></div>
        </div>
      </section>

      <section id="tab-overview" class="panel">
        <div class="card">
          <h2>Local Domain Agents Overview (Read-Only)</h2>
          <p class="muted">Queries configured loopback Domain MCP endpoints using read-only bearer tokens without requesting write or send scopes.</p>
          <button type="button" class="btn primary" id="btn-refresh-overview">Refresh Agents Overview</button>
          <div id="overview-list" style="margin-top:1rem;"></div>
        </div>
      </section>

      <section id="tab-sync" class="panel">
        <div class="card">
          <h2>1-Click AI Client &amp; Skills Sync (Invariant I7 Enforced)</h2>
          <p class="muted">Always preview the dry-run diff first. Applying writes atomically with timestamped backups and preserves unrelated MCP servers.</p>
          <label for="sync-profile">Split Profile (Invariant I7)</label>
          <select id="sync-profile">
            <option value="ops">ops (Domain MCPs only — safe default)</option>
            <option value="wa-reader">wa-reader (Gateway read-only)</option>
            <option value="negotiator">negotiator (Bounded mandate opt-in)</option>
            <option value="hermes">hermes (Scoped alias profile)</option>
          </select>
          <label>Target AI Clients</label>
          <div class="checkbox-grid" id="sync-clients">
            <label class="checkbox-item"><input type="checkbox" value="claude-desktop" checked /> Claude Desktop</label>
            <label class="checkbox-item"><input type="checkbox" value="opencode" checked /> OpenCode</label>
            <label class="checkbox-item"><input type="checkbox" value="claude-code" /> Claude Code</label>
            <label class="checkbox-item"><input type="checkbox" value="codex" /> Codex CLI</label>
            <label class="checkbox-item"><input type="checkbox" value="cursor" /> Cursor</label>
            <label class="checkbox-item"><input type="checkbox" value="gemini" /> Gemini CLI</label>
            <label class="checkbox-item"><input type="checkbox" value="hermes" /> Hermes</label>
          </div>
          <div>
            <button type="button" class="btn primary" id="btn-sync-preview">Preview Dry-Run Diff</button>
            <button type="button" class="btn danger" id="btn-sync-apply">Apply with Atomic Backup</button>
          </div>
          <pre id="sync-output"></pre>
        </div>
      </section>
    </main>
  </div>

  <script>
    (() => {
      const csrfMeta = document.querySelector('meta[name="wa-csrf-token"]');
      const csrfToken = csrfMeta ? csrfMeta.getAttribute('content') || '' : '';

      function el(id) { return document.getElementById(id); }

      async function api(method, url, body) {
        const headers = { 'accept': 'application/json' };
        if (method !== 'GET') {
          headers['x-csrf-token'] = csrfToken;
        }
        const init = { method, headers, credentials: 'same-origin' };
        if (body !== undefined) {
          headers['content-type'] = 'application/json';
          init.body = JSON.stringify(body);
        }
        const res = await fetch(url, init);
        const text = await res.text();
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
        return { ok: res.ok, status: res.status, data };
      }

      function setSessionStatus(paired, expiresAt) {
        const pill = el('session-pill');
        if (!pill) return;
        if (paired) {
          pill.className = 'status-pill ok';
          pill.textContent = expiresAt ? ('Paired until ' + expiresAt) : 'Paired (in-memory session)';
        } else {
          pill.className = 'status-pill warn';
          pill.textContent = 'Not paired with Owner Bridge';
        }
      }

      function renderTradeoffs(warnings) {
        const box = el('tradeoffs-container');
        if (!box) return;
        box.textContent = '';
        for (const w of (warnings || [])) {
          const div = document.createElement('div');
          div.className = 'banner';
          const strong = document.createElement('strong');
          strong.textContent = (w.title || w.code) + ' (' + w.code + '): ';
          div.appendChild(strong);
          const span = document.createElement('span');
          span.textContent = w.detail || '';
          div.appendChild(span);
          box.appendChild(div);
        }
      }

      function renderSafeSvg(container, svgMarkup) {
        container.textContent = '';
        try {
          const parser = new DOMParser();
          const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
          const svg = doc.documentElement;
          if (svg && svg.tagName.toLowerCase() === 'svg') {
            container.appendChild(document.importNode(svg, true));
          }
        } catch {
          container.textContent = 'Unable to render QR SVG';
        }
      }

      // Navigation tabs
      document.querySelectorAll('nav button[data-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-tab');
          document.querySelectorAll('nav button').forEach((b) => b.classList.remove('active'));
          document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
          btn.classList.add('active');
          const panel = el('tab-' + target);
          if (panel) panel.classList.add('active');
        });
      });

      // Health & Pairing
      async function refreshHealth() {
        const res = await api('GET', '/api/health');
        renderTradeoffs(res.data.desktopTradeoffs || []);
        setSessionStatus(Boolean(res.data.paired), res.data.expiresAt || null);
        el('health-output').textContent = JSON.stringify(res.data, null, 2);
      }

      el('btn-refresh-health').addEventListener('click', refreshHealth);

      el('btn-pair').addEventListener('click', async () => {
        const secretInput = el('pairing-secret');
        const res = await api('POST', '/api/bridge/pair', { pairingSecret: secretInput.value });
        secretInput.value = '';
        setSessionStatus(Boolean(res.data.paired), res.data.expiresAt || null);
        el('pair-output').textContent = JSON.stringify(res.data, null, 2);
        if (res.ok) await refreshHealth();
      });

      el('btn-rotate').addEventListener('click', async () => {
        const res = await api('POST', '/api/bridge/rotate', {});
        setSessionStatus(Boolean(res.data.paired), res.data.expiresAt || null);
        el('pair-output').textContent = JSON.stringify(res.data, null, 2);
      });

      el('btn-revoke').addEventListener('click', async () => {
        const res = await api('POST', '/api/bridge/revoke', {});
        setSessionStatus(false, null);
        el('pair-output').textContent = JSON.stringify(res.data, null, 2);
      });

      el('btn-owner-init').addEventListener('click', async () => {
        const passInput = el('init-passphrase');
        const res = await api('POST', '/api/owner/init', { passphrase: passInput.value });
        passInput.value = '';
        el('init-output').textContent = JSON.stringify(res.data, null, 2);
      });

      // Accounts & Live QR
      async function refreshAccounts() {
        const res = await api('GET', '/api/accounts');
        const container = el('accounts-list');
        container.textContent = '';
        const accounts = Array.isArray(res.data.accounts) ? res.data.accounts : (Array.isArray(res.data) ? res.data : []);
        if (accounts.length === 0) {
          container.textContent = JSON.stringify(res.data, null, 2);
          return;
        }
        for (const acc of accounts) {
          const item = document.createElement('div');
          item.className = 'list-item';
          const badge = document.createElement('span');
          badge.className = 'badge ' + (acc.role === 'personal' ? 'personal' : 'bot');
          badge.textContent = (acc.role || 'bot').toUpperCase();
          item.appendChild(badge);
          const title = document.createElement('strong');
          title.textContent = (acc.displayName || acc.label || acc.name || acc.id) + ' (' + acc.id + ')';
          item.appendChild(title);
          container.appendChild(item);
        }
      }

      el('btn-create-account').addEventListener('click', async () => {
        const displayName = el('account-label').value.trim();
        const payload = { role: el('account-role').value };
        if (displayName) {
          payload.displayName = displayName;
        }
        const res = await api('POST', '/api/accounts', payload);
        const createdId =
          (res.data && res.data.id) || (res.data && res.data.account && res.data.account.id);
        if (createdId) {
          el('link-account-id').value = createdId;
        }
        await refreshAccounts();
      });

      el('btn-refresh-accounts').addEventListener('click', refreshAccounts);

      el('btn-start-link').addEventListener('click', async () => {
        const accountId = el('link-account-id').value.trim();
        const phone = el('link-phone').value.trim();
        const statusEl = el('link-status');
        const qrBox = el('qr-container');
        statusEl.textContent = 'Connecting live stream...';
        const res = await fetch('/api/accounts/' + encodeURIComponent(accountId) + '/link', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': csrfToken,
          },
          body: JSON.stringify(phone ? { phoneNumber: phone } : {}),
        });
        if (!res.ok || !res.body) {
          statusEl.textContent = 'Link stream failed (HTTP ' + res.status + ')';
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const lines = buffer.split('\\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const evt = JSON.parse(line);
              if (evt.type === 'qr' && evt.qrSvg) {
                renderSafeSvg(qrBox, evt.qrSvg);
                statusEl.textContent = 'Live QR received — scan with WhatsApp Linked Devices.';
              } else if (evt.type === 'pairing_code' && evt.code) {
                statusEl.textContent = 'Pairing Code: ' + String(evt.code);
              } else {
                statusEl.textContent = 'Event: ' + String(evt.type || 'update');
              }
            } catch {
              statusEl.textContent = 'Stream chunk received';
            }
          }
        }
      });

      // Chats & Aliases
      el('btn-load-chats').addEventListener('click', async () => {
        const accountId = el('chats-account-id').value.trim();
        const res = await api('GET', '/api/accounts/' + encodeURIComponent(accountId) + '/chats');
        const box = el('chats-list');
        box.textContent = '';
        const chats = Array.isArray(res.data.chats) ? res.data.chats : [];
        for (const chat of chats) {
          const item = document.createElement('div');
          item.className = 'list-item';
          const title = document.createElement('strong');
          title.textContent = chat.displayName || chat.name || 'Unnamed Chat';
          item.appendChild(title);
          const meta = document.createElement('div');
          meta.className = 'muted';
          meta.textContent = chat.registeredAliasId
            ? ('Registered alias: ' + chat.registeredAliasId)
            : 'Not registered as alias yet';
          item.appendChild(meta);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn primary';
          btn.textContent = 'Register Alias';
          btn.addEventListener('click', async () => {
            const aliasName = el('alias-custom-name').value.trim() ||
              (chat.displayName || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '_');
            await api('POST', '/api/aliases', {
              accountId,
              alias: aliasName,
              chatId: chat.chatId || chat.jid,
              displayName: chat.displayName || chat.name,
            });
            el('btn-load-aliases').click();
          });
          item.appendChild(btn);
          box.appendChild(item);
        }
      });

      el('btn-load-aliases').addEventListener('click', async () => {
        const accountId = el('chats-account-id').value.trim();
        const q = accountId ? ('?accountId=' + encodeURIComponent(accountId)) : '';
        const res = await api('GET', '/api/aliases' + q);
        const box = el('aliases-list');
        box.textContent = '';
        const aliases = Array.isArray(res.data.aliases) ? res.data.aliases : [];
        for (const a of aliases) {
          const item = document.createElement('div');
          item.className = 'list-item';
          const title = document.createElement('strong');
          title.textContent = (a.alias || a.id) + ' — ' + (a.displayName || '');
          item.appendChild(title);
          box.appendChild(item);
        }
      });

      // 1-Click Savings Group
      el('btn-setup-group').addEventListener('click', async () => {
        const stepUpInput = el('group-stepup');
        const res = await api('POST', '/api/groups/setup', {
          accountId: el('group-account-id').value.trim(),
          subject: el('group-subject').value.trim(),
          alias: el('group-alias').value.trim(),
          tokenName: el('group-token-name').value.trim() || undefined,
          issueProactiveToken: true,
          stepUp: { code: stepUpInput.value },
        });
        stepUpInput.value = '';
        el('group-output').textContent = JSON.stringify(res.data, null, 2);
      });

      // Mandates & Presets
      let cachedPresets = [];
      async function loadPresets() {
        const res = await api('GET', '/api/mandates/presets');
        cachedPresets = Array.isArray(res.data.presets) ? res.data.presets : [];
        updatePresetUi();
      }
      function updatePresetUi() {
        const id = el('mandate-preset').value;
        const spec = cachedPresets.find((p) => p.id === id);
        const banner = el('mandate-risk-banner');
        if (!spec) return;
        el('mandate-ttl').value = String(spec.defaults.ttlMinutes);
        el('mandate-budget').value = String(spec.defaults.budgetTotal ?? spec.defaults.maxMessages);
        el('mandate-approval').value = spec.defaults.approvalMode;
        if (spec.riskNotice) {
          banner.style.display = 'block';
          banner.textContent = spec.riskNotice;
        } else {
          banner.style.display = 'none';
          banner.textContent = '';
        }
      }
      el('mandate-preset').addEventListener('change', updatePresetUi);

      el('btn-create-mandate').addEventListener('click', async () => {
        const stepUpInput = el('mandate-stepup');
        const tokenIds = el('mandate-token-id').value
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);
        const aliasIds = el('mandate-alias-id').value
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);
        const res = await api('POST', '/api/mandates', {
          preset: el('mandate-preset').value,
          accountId: el('mandate-account-id').value.trim(),
          tokenIds,
          aliasIds,
          ttlMinutes: Number(el('mandate-ttl').value),
          budgetTotal: Number(el('mandate-budget').value),
          approvalMode: el('mandate-approval').value,
          stepUp: { code: stepUpInput.value },
        });
        stepUpInput.value = '';
        el('mandate-output').textContent = JSON.stringify(res.data, null, 2);
      });

      el('btn-refresh-mandates').addEventListener('click', async () => {
        const accountId = el('mandate-account-id').value.trim();
        const q = accountId ? ('?accountId=' + encodeURIComponent(accountId)) : '';
        const res = await api('GET', '/api/mandates' + q);
        el('mandate-output').textContent = JSON.stringify(res.data, null, 2);
      });

      // Pending Approvals Inbox
      function showOutboxError(res) {
        el('outbox-error').textContent = res.ok ? '' : String(res.data.message || res.data.error || ('Request failed (HTTP ' + res.status + ')'));
      }

      async function outboxApi(method, path, body) {
        try {
          return await api(method, '/api/outbox/' + path, body);
        } catch {
          return { ok: false, status: 0, data: { message: 'No answer from the Control Center. An action in progress may still have gone through; refresh the queue to check.' } };
        }
      }

      async function refreshOutbox() {
        const res = await outboxApi('GET', 'pending');
        showOutboxError(res);
        const box = el('outbox-list');
        box.textContent = '';
        if (!res.ok) return;
        const items = Array.isArray(res.data.items) ? res.data.items : [];
        if (items.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'muted';
          empty.textContent = 'No pending outbound approvals.';
          box.appendChild(empty);
          return;
        }
        for (const msg of items) {
          const item = document.createElement('div');
          item.className = 'list-item';

          const badge = document.createElement('span');
          badge.className = 'badge untrusted';
          badge.textContent = 'UNTRUSTED PREVIEW';
          item.appendChild(badge);

          const heading = document.createElement('strong');
          heading.textContent = 'Target Alias: ' + String(msg.aliasId || 'unknown');
          item.appendChild(heading);

          const action = document.createElement('div');
          action.className = 'muted';
          action.textContent = 'Action: ' + String(msg.action || 'unknown');
          item.appendChild(action);

          const reason = document.createElement('div');
          reason.className = 'muted';
          reason.textContent = 'Reason: ' + String(msg.approvalReason || 'owner_approval_required');
          item.appendChild(reason);

          const preview = document.createElement('pre');
          preview.textContent = String(msg.text || '');
          item.appendChild(preview);

          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'btn primary';
          approveBtn.textContent = 'Approve (Step-Up)';
          approveBtn.addEventListener('click', async () => {
            approveBtn.disabled = true;
            rejectBtn.disabled = true;
            const stepUpInput = el('outbox-stepup');
            const code = stepUpInput.value;
            stepUpInput.value = '';
            const res = await outboxApi('POST', encodeURIComponent(msg.id) + '/approve', { stepUp: { code } });
            await refreshOutbox();
            if (!res.ok) showOutboxError(res);
            else if (res.data.item && res.data.item.status === 'cancelled') {
              el('outbox-error').textContent = 'The gateway cancelled this message instead of sending it' + (res.data.item.cancelReason ? ': ' + String(res.data.item.cancelReason) : '.');
            }
          });

          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'btn danger';
          rejectBtn.textContent = 'Reject & Refund Budget';
          rejectBtn.addEventListener('click', async () => {
            approveBtn.disabled = true;
            rejectBtn.disabled = true;
            const res = await outboxApi('POST', encodeURIComponent(msg.id) + '/reject', {});
            await refreshOutbox();
            if (!res.ok) showOutboxError(res);
          });

          item.appendChild(approveBtn);
          item.appendChild(rejectBtn);
          box.appendChild(item);
        }
      }
      el('btn-refresh-outbox').addEventListener('click', refreshOutbox);

      // Agents Overview
      el('btn-refresh-overview').addEventListener('click', async () => {
        const res = await api('GET', '/api/agents/overview');
        const box = el('overview-list');
        box.textContent = '';
        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(res.data, null, 2);
        box.appendChild(pre);
      });

      // AI Client & Skills Sync
      function selectedClients() {
        return Array.from(document.querySelectorAll('#sync-clients input[type="checkbox"]:checked'))
          .map((input) => input.value);
      }

      el('btn-sync-preview').addEventListener('click', async () => {
        const res = await api('POST', '/api/mcp-sync/preview', {
          profile: el('sync-profile').value,
          clients: selectedClients(),
        });
        el('sync-output').textContent = JSON.stringify(res.data, null, 2);
      });

      el('btn-sync-apply').addEventListener('click', async () => {
        const res = await api('POST', '/api/mcp-sync/apply', {
          profile: el('sync-profile').value,
          clients: selectedClients(),
        });
        el('sync-output').textContent = JSON.stringify(res.data, null, 2);
      });

      // Initial load
      refreshHealth();
      loadPresets();
    })();
  </script>
</body>
</html>`;
}
