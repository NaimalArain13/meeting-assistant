# Milestone 1 — Connecting Discord to OpenClaw

**Environment:** WSL2 (Ubuntu) on Windows 11 · OpenClaw 2026.7.1-2 · Node 24.18.0 (nvm)
**Outcome:** Discord channel `running, connected` as `@test_bot`; agent responds to DMs.

---

## 1. How the connection actually works

Worth understanding before reciting commands, because every error below makes sense once you know the architecture.

```
Discord servers
      │  outbound WebSocket (port 443)
      ▼
OpenClaw Gateway  ── systemd user service, port 18789
      ├── discord plugin      → owns the Discord connection
      ├── channels.discord    → token + routing config
      └── agent session       → generates the replies
```

Three things are worth calling out:

- **No inbound networking.** The Gateway dials *out* to Discord over a WebSocket. No public IP, no port forwarding, no ngrok tunnel. This is why Discord is the easiest channel to demo from a laptop.
- **The Gateway owns the connection, not the CLI.** Every `openclaw config set` writes to disk; nothing takes effect until `openclaw gateway restart`.
- **Discord arrives as a plugin.** The channel config and the plugin trust flag are two separate switches. Both must be on. This was the blocker in this setup (Error 1).

---

## 2. Procedure

### Step 1 — Create the Discord application

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**
2. **Bot** in the sidebar → set the username
3. Under **Privileged Gateway Intents**, enable:
   - **Message Content Intent** — without it the bot receives guild messages but cannot read their text
   - **Server Members Intent** — needed for role allowlists and name-to-ID matching
4. Copy the bot token (only shown once; regenerate if lost)

### Step 2 — Invite the bot

**OAuth2 → URL Generator** → scope `bot` → permissions: Send Messages, Read Message History, Embed Links.
Use a private server. Avoid the Administrator permission.

### Step 3 — Store the token as a secret

The token goes in `~/.openclaw/.env`, **not** in a shell `export` and **not** in the project directory:

```bash
cat > ~/.openclaw/.env <<'EOF'
DISCORD_BOT_TOKEN=your_token_here
EOF
chmod 600 ~/.openclaw/.env
```

Why this location: the Gateway runs as a systemd user service, which does not inherit the interactive shell's environment. A `export DISCORD_BOT_TOKEN=...` works for the current terminal and vanishes on restart. OpenClaw's env precedence is: process env → `./.env` → `~/.openclaw/.env` → the `env` block in `openclaw.json`.

### Step 4 — Point the config at the secret

```bash
set -a; source ~/.openclaw/.env; set +a

openclaw config set channels.discord.token \
  --ref-provider default --ref-source env --ref-id DISCORD_BOT_TOKEN

openclaw config set channels.discord.enabled true --strict-json
```

This writes a **SecretRef**, not the token itself:

```json
{
  "token": { "source": "env", "provider": "default", "id": "DISCORD_BOT_TOKEN" },
  "enabled": true,
  "groupPolicy": "allowlist"
}
```

Two benefits: `openclaw.json` is safe to commit to git, and the Gateway fails fast at startup if the reference cannot be resolved rather than dying later at runtime.

`--strict-json` matters — without it `true` is stored as the string `"true"` instead of a boolean.

### Step 5 — Trust the plugin

```bash
openclaw config set plugins.entries.discord.enabled true --strict-json
```

Configuring the channel is not sufficient. The `discord` plugin is external and needs explicit trust. See Error 1.

### Step 6 — Restart and verify

```bash
openclaw gateway restart
openclaw channels status --probe
```

Target output:

```
- Discord default: enabled, configured, running, connected,
  transport:just now, bot:@test_bot, token:config, intents:content=full, works
```

### Step 7 — Pair the DM

Discord bots do not appear in the friends list. Open the server's member list, right-click the bot (tagged **APP**), choose **Message**, and send anything.

DM access defaults to pairing mode, so the first message produces a pairing code rather than a reply:

```bash
openclaw pairing list discord
openclaw pairing approve discord <CODE>
```

Message again — the agent now responds. Milestone 1 complete.

---

## 3. Errors encountered

### Error 1 — Bot permanently offline (the real blocker)

**Symptom:** Gateway healthy (`running`, pid alive, connectivity probe ok), Discord config correct, but `openclaw channels status --probe` returned only `Gateway reachable` with no Discord line at all. Bot showed offline in Discord.

**Diagnosis path.** `openclaw config get channels.discord` confirmed the SecretRef and `enabled: true` were both set, ruling out configuration as the cause. The logs held the answer:

```
configured channel warning: channels.discord: channel is configured, but
external plugin "discord" is installed without explicit trust.
Add plugins.entries.discord.enabled=true
```

**Root cause.** Channel configuration and plugin trust are independent switches. The Gateway was auto-enabling the plugin per-runtime without persisting it (`auto-enabled plugins for this runtime without writing config`), which is not a reliable state.

**Fix:**
```bash
openclaw config set plugins.entries.discord.enabled true --strict-json
openclaw gateway restart
```

**Lesson.** `channels status` listing *no* channels is a different signal from a channel listed as errored. An absent channel means the plugin never loaded — check plugin trust before touching tokens.

---

### Error 2 — `intents:content=limited`

**Symptom:** Discord connected, DMs working, but status reported `intents:content=limited`.

**Root cause.** Message Content Intent was not enabled in the Developer Portal. DMs do not require it, so the problem is invisible until you try to read guild-channel messages — which then arrive with empty content.

**Fix.** Enable the intent in the portal, save, then `openclaw gateway restart`. Intents are negotiated at connection time, so a Gateway restart is mandatory after changing them on Discord's side.

---

### Error 3 — Gateway pinned to an nvm-managed Node

**Symptom:** three warnings from `openclaw gateway status`:

```
Gateway service PATH includes version managers; recommend a minimal PATH.
Gateway service uses Node from a version manager; it can break after upgrades.
System Node 22 LTS (22.22.3+) or Node 24.15+ not found.
```

**Root cause.** The systemd unit hardcodes an absolute path into `~/.nvm/versions/node/v24.18.0/bin/node`. If nvm removes or switches that version, the service silently fails to start.

**Fix (deferred, deliberately).** `openclaw doctor --repair` was *not* run immediately — the third warning states system Node must exist before migrating away from a version manager, so repairing first risks breaking the working service. Correct order:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
openclaw doctor --repair
```

---

### Error 4 — Gateway event loop degraded

**Symptom:**
```
Gateway event loop degraded: eventLoopDelayMaxMs=2309 eventLoopUtilization=0.155
```

**Root cause.** 2.3 s of event-loop delay indicates the WSL2 VM is resource-starved. Tolerable for a single channel; expected to cause timeouts and missed cron jobs once multiple MCP servers run concurrently.

**Fix.** Raise the WSL allocation in `C:\Users\<user>\.wslconfig`:

```ini
[wsl2]
memory=6GB
processors=4
```

Then `wsl --shutdown` from PowerShell.

---

### Error 5 — WSL environment hygiene

Two problems fixed pre-emptively during setup, both stemming from WSL's Windows interop:

- **Windows `npm` leaking onto the Linux `PATH`** caused module resolution conflicts. Fixed with `appendWindowsPath=false` in `/etc/wsl.conf`.
- **Project stored under `/mnt/d/`** — the Windows drive mount has slow I/O and unreliable file watching. Moved the workspace to the native Linux filesystem at `~/meeting-assistant`.

---

### Error 6 — Unreadable logs

OpenClaw writes structured JSON lines, which are unreadable in a terminal. Extract just the messages:

```bash
sudo apt install -y jq
grep -i discord /tmp/openclaw/openclaw-$(date +%F).log | tail -20 | jq -r '.message'
```

---

## 4. Directory layout

A recurring source of confusion — two directories with distinct roles:

| | `~/.openclaw/` | `~/meeting-assistant/` |
|---|---|---|
| Owner | OpenClaw (hardcoded path) | Developer |
| Contents | `openclaw.json`, `.env`, `cron/jobs.json`, `workspace/`, state DB, logs | Source code, skills, README, screenshots |
| Git | Never committed | Committed |

Custom skills must be discoverable at `~/.openclaw/workspace/skills/` while living in the repo. A symlink satisfies both:

```bash
ln -s ~/meeting-assistant/skills/meeting-assistant \
      ~/.openclaw/workspace/skills/meeting-assistant
```

---

## 5. Verification commands

```bash
openclaw doctor                        # config validation
openclaw gateway status                # service health, Node path, warnings
openclaw channels status --probe       # per-channel connection state
openclaw config get channels.discord   # confirm SecretRef, not plaintext
openclaw pairing list discord          # pending DM pairings
```

---

## 6. Note for Milestone 2

`groupPolicy: "allowlist"` is set, so the bot ignores guild-channel messages until those channels are allowlisted. DMs are unaffected. This needs addressing before posting meeting summaries into `#meeting-summaries`.
