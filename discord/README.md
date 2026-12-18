# Open Grid Community Discord (`discord/`)

One-command **Server Provisioner** + **Open Grid Community Bot** for the official Open Grid Discord server ([discord.gg/RhKdTvAdf](https://discord.gg/RhKdTvAdf), Guild ID `1575169206687760457`).

Zero paywalled third-party bots required — uses **Discord's native AutoMod** + **our open-source bot** wired directly to the live Open Grid Cloud API (`https://opengrid.opengrid-racing.workers.dev`).

---

## What `npm run setup` Provisions Automatically (Idempotent)

Safe to re-run at any time — existing roles, channels (including `#general`), AutoMod rules, and pinned panels are synced in-place without duplicates.

### 1. Roles (18 roles)
- **Staff:** `Founder / Maintainer`, `Stewards & Mods`
- **Community & Recognition:** `Patreon Supporter` (unlocks `#supporter-lounge` & `#supporter-polls`), `Content Creator`, `Modder / Track Builder`, `Verified Driver`
- **License Ladder (`R → PRO`):** `PRO License`, `A License`, `B License`, `C License`, `D License`, `Rookie License`
- **Opt-In Ping Roles (clickable buttons in `#roles-and-links`):** `Race Splits Ping`, `Car Meets & Cruise`, `Hotlap Challenges`, `LFG / P2P Lobbies`, `Dev Updates`, `Modding & Liveries`

### 2. Server Layout (7 categories, 25 text + 5 voice channels)
- **`🏁 START HERE`** — `#welcome` (pinned Welcome + `✅ Verify Driver` button), `#rules` (pinned Racing & 0x Victim Shield rules), `#announcements`, `#dev-updates`, `#roles-and-links` (pinned interactive role-picker buttons)
- **`💬 COMMUNITY`** — `#general`, `#car-meets-and-garages`, `#livery-and-media`, `#radio-and-music`, `#off-topic`
- **`🏎️ RACING & ONLINE`** — `#lfg-and-lobbies`, `#sof-splits-schedule`, `#hotlap-leaderboards`, `#championships-and-teams`, `#steward-reports`
- **`⭐ SUPPORTERS`** *(Patreon Supporter + Staff)* — `#supporter-lounge`, `#supporter-polls`
- **`🛠️ DEVELOPMENT & SUPPORT`** — `#help-and-setup`, `#bug-reports`, `#feature-suggestions`, `#modding-and-tracks`, `#open-source-dev`
- **`🎙️ VOICE & PADDOCK`** — `Paddock Lounge`, `Split Lobby 1`, `Split Lobby 2`, `Street Cruise & Cop Chase`, `Garage Hangout`
- **`🛡️ STAFF`** *(Founder & Stewards only)* — `#staff-chat`, `#mod-logs`, `#server-alerts`

### 3. Native Discord AutoMod (Built-In, Free)
- **Anti-Spam Guard** (blocks spam floods & alerts `#server-alerts`)
- **Mention Spam Limit** (max 5 unique mentions + raid protection)
- **Scam & Unsolicited Invite Filter** (blocks nitro/crypto scams & outside invites while allowing `discord.gg/RhKdTvAdf`)

### 4. Open Grid Community Bot Slash Commands (12 commands)
| Command | Purpose |
|---|---|
| `/status` | Live health, latency, active season & OAuth status from `opengrid.opengrid-racing.workers.dev` |
| `/splits` | Live upcoming Official SOF Splits (`rookie_sprint`, `gt3_championship`, `hypercar_pro`, `endurance_special`) with countdowns |
| `/leaderboard [track] [weather] [car]` | Verified Global Hotlap Leaderboard times |
| `/championship [series]` | Current Season Championship standings |
| `/leagues` | Active Hosted Private Leagues directory |
| `/radio` | All 5 copyright-free Open Grid in-game radio stations & 15 tracks |
| `/lobby <mode> <code> [track] [notes]` | Posts a P2P Lobby / Car Meet / Cop Chase invite with a live **Join / Leave RSVP** button |
| `/report <driver> <incident> [replay]` | Files a formatted Steward Incident Report in `#steward-reports` + `#mod-logs` |
| `/poll <question> <options>` | Interactive live-tally button voting poll (great for `#supporter-polls`) |
| `/license <tier>` | Updates your Open Grid License Class role (`R`, `D`, `C`, `B`, `A`) |
| `/links` | Official Open Grid links card |
| `/mod timeout \| kick \| clear` | Steward moderation tools with automatic `#mod-logs` audit trail |

Plus automatic **Welcome Greetings**, **Join/Leave Mod Logging**, **Interactive Verify & Role Buttons**, and optional **10-minute Scheduled SOF Split Alerts** (`ANNOUNCE_SPLITS=1`).

---

## 3-Minute Setup Guide

### Step 1 — Create the Bot in Discord Developer Portal
1. Open [discord.com/developers/applications](https://discord.com/developers/applications) → **New Application** → name it **Open Grid**.
2. Go to **Bot** → click **Reset Token** and copy your `DISCORD_BOT_TOKEN` (keep it secret!).
3. Under **Privileged Gateway Intents**, turn ON **Server Members Intent**.
4. Go to **OAuth2 → URL Generator**:
   - **Scopes:** `bot`, `applications.commands`
   - **Bot Permissions:** `Administrator` (needed once for `npm run setup` to create roles, channels, AutoMod, and overwrites).
5. Open the generated URL and invite the bot to the **Open Grid** server (`1575169206687760457`).
6. In **Server Settings → Roles**, drag the `Open Grid` bot role near the top so it can manage driver/ping/license roles.

### Step 2 — Provision the Entire Server in One Command
```bash
cd discord
cp .env.example .env
# Edit .env and paste your DISCORD_BOT_TOKEN
npm run setup
```
*(Want to preview everything first without touching Discord? Run `npm run setup:dry`.)*

### Step 3 — 24/7 Serverless Mode ($0/mo on Existing Cloudflare Worker — Recommended)
All 12 slash commands and interactive buttons (`✅ Verify Driver`, role toggles, `/lobby` RSVP, native `/poll`) are built directly into `cloud/src/discord.ts` and served 24/7 from your existing Cloudflare Worker (`https://opengrid.opengrid-racing.workers.dev/v1/discord/interactions`) with **zero extra accounts and $0/month** — your laptop does **not** need to stay on!

```bash
cd ../cloud
npx wrangler secret put DISCORD_PUBLIC_KEY   # Application Public Key from Developer Portal
npx wrangler secret put DISCORD_BOT_TOKEN    # Bot Token
npm run deploy
```
Then set **Interactions Endpoint URL** in Discord Developer Portal → General Information to:
`https://opengrid.opengrid-racing.workers.dev/v1/discord/interactions`

*(Optional local Gateway mode: `npm install && npm start` in `discord/` if you ever want custom `guildMemberAdd` messages or 10-minute split polling.)*

---

## Optional 1-Click Integrations (No Extra Bots Needed)

1. **GitHub Commits & Releases → `#dev-updates`**
   - In `#dev-updates` → **Edit Channel → Integrations → Webhooks → New Webhook** → copy URL.
   - In your GitHub repo → **Settings → Webhooks → Add webhook** → paste `<webhook_url>/github`, Content type `application/json`, select **Pushes** & **Releases**.
2. **Patreon Supporter Role Sync → `Patreon Supporter`**
   - In your [Patreon Creator Dashboard](https://www.patreon.com/Open_Grid) → **Settings → Apps → Discord** → connect the **Open Grid** server and map your supporter tier to the `Patreon Supporter` role. Supporters will automatically unlock `#supporter-lounge` and `#supporter-polls`!
