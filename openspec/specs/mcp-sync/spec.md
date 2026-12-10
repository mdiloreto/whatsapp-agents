# MCP Sync

## Purpose

Defines `mcp-sync`, the cross-platform CLI and library that synchronizes MCP server registrations and portable Skill packs across desktop and terminal AI clients while preserving split-profile security separation (Invariant I7) and atomic configuration backups.

## Requirements

### Requirement: Cross-platform desktop and CLI AI client targets
`mcp-sync` MUST support generating, previewing (`--dry-run`), drift-checking (`--check`), and writing MCP configurations for **Claude Desktop** (macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`, Linux XDG path), **Claude Code**, **OpenCode** (Desktop/CLI `opencode.json`), **Codex CLI** (`~/.codex/config.toml`), **Cursor**, **Gemini CLI** (`~/.gemini/settings.json`), and **Hermes** (`~/.hermes/config.yaml`).

#### Scenario: Dry-run preview renders OS-appropriate Claude Desktop config without modifying files
- **WHEN** a user runs `mcp-sync --profile ops --client claude-desktop --dry-run` on macOS, Windows, or Linux
- **THEN** `mcp-sync` resolves the OS-specific `claude_desktop_config.json` path, outputs the exact merged JSON diff, and leaves existing disk files untouched

#### Scenario: Drift check detects manual config tampering
- **WHEN** an operator runs `mcp-sync --profile ops --client all --check` after an MCP URL or bearer token reference drifted
- **THEN** `mcp-sync` reports the drifted client targets and exits with a non-zero exit code

### Requirement: Invariant I7 split-profile enforcement
`mcp-sync` MUST enforce profile separation across `wa-reader` (gateway read-only), `ops` (domain MCPs only), `negotiator` (explicitly opt-in bounded mandate profile), and `hermes`, and MUST fail closed with `ERR_INVARIANT_I7` when an unmanaged profile mixes unrestricted gateway `read` with domain `propose` or `notify` scopes.

#### Scenario: Mixing gateway read with domain write scopes fails closed by default
- **WHEN** a caller invokes `mcp-sync` with a manifest that assigns both a `wa-mcp-gateway` `read` token and a domain `propose` or `notify` token to the same default profile
- **THEN** `mcp-sync` aborts with `ERR_INVARIANT_I7` without modifying any client config file

### Requirement: Atomic backup-before-write and unmanaged section preservation
Before modifying any existing AI client configuration file, `mcp-sync` MUST create a timestamped backup copy, merge only managed MCP server keys while preserving all unrelated user settings and third-party MCP servers, and write via atomic temp-file rename.

#### Scenario: Existing third-party MCP servers survive sync untouched
- **WHEN** a user already has unrelated MCP servers in `claude_desktop_config.json` or `opencode.json` and runs `mcp-sync apply`
- **THEN** a backup file is written first, all existing third-party MCP entries remain byte-for-byte intact, and only managed `wa-mcp-gateway` / domain agent entries are inserted or updated

### Requirement: Portable Skill Pack installation alongside MCP registration
`mcp-sync` SHALL support installing and updating versioned portable `SKILL.md` directories (such as `billcutter`'s discovery and negotiation skills) into the target client's standard skill locations (`~/.claude/skills/`, `~/.config/opencode/skills/`, `~/.codex/skills/`, `~/.agents/skills/`) with deterministic manifest tracking so non-technical users get both MCP tools and skills in one action.

#### Scenario: One-step client sync installs both MCP entries and skill pack
- **WHEN** the Control Center or CLI runs `mcp-sync apply --client claude-desktop,opencode --with-skills billcutter`
- **THEN** the target clients receive both the configured MCP server entries and the versioned `billcutter` `SKILL.md` pack, verifiable via `mcp-sync --check`
