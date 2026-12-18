// Serverless 24/7 Discord HTTP Interactions handler for Open Grid (/v1/discord/interactions)
// Zero external dependencies — uses Cloudflare Workers native WebCrypto Ed25519 verification
// and direct D1 queries so all slash commands and buttons work 24/7 at $0/month.

import { enabledOAuthProviders } from './oauth';
import { OFFICIAL_SERIES, currentSeasonId, nextEventForSeries } from './ratings';
import { type Env, json } from './util';

const DISCORD_API = 'https://discord.com/api/v10';

const LINKS = {
  invite: 'https://discord.gg/RhKdTvAdf',
  cloudApi: 'https://opengrid.opengrid-racing.workers.dev',
  patreon: 'https://www.patreon.com/Open_Grid',
  github: 'https://github.com/Konstantinos-Chatzistavrou/Open-Grid',
};

const ROLE_NAME_BY_KEY: Record<string, string> = {
  stewards: 'Stewards & Mods',
  verified: 'Verified Driver',
  lic_pro: 'PRO License',
  lic_a: 'A License',
  lic_b: 'B License',
  lic_c: 'C License',
  lic_d: 'D License',
  lic_r: 'Rookie License',
  ping_splits: 'Race Splits Ping',
  ping_meets: 'Car Meets & Cruise',
  ping_hotlaps: 'Hotlap Challenges',
  ping_lfg: 'LFG / P2P Lobbies',
  ping_dev: 'Dev Updates',
  ping_modding: 'Modding & Liveries',
};

const LICENSE_ROLE_KEY: Record<string, string> = {
  R: 'lic_r',
  D: 'lic_d',
  C: 'lic_c',
  B: 'lic_b',
  A: 'lic_a',
  PRO: 'lic_pro',
};

const RADIO_STATIONS = [
  { freq: '98.4 FM', name: 'PHONK FM', genre: 'Drift Phonk · 808', tracks: ['Midnight Cowbell', 'Touge Ghost', 'Asphalt Drift'] },
  { freq: '104.7 FM', name: 'OUTRUN SYNTH', genre: 'Tokyo Night Synthwave', tracks: ['Neon Expressway', 'Wangan Horizon', 'Rain on Shinjuku'] },
  { freq: '101.9 FM', name: 'PURSUIT DNB', genre: 'High-Speed Drum & Bass', tracks: ['Redline Interceptor', 'Code Three', 'No Roadblock Holds'] },
  { freq: '94.2 FM', name: 'EURO TECHNO', genre: 'Autobahn Warehouse Techno', tracks: ['Autobahn Pulse', 'Black Tarmac', 'Apex Velocity'] },
  { freq: '88.9 FM', name: 'GARAGE LO-FI', genre: '3AM Wrenching & Cruise', tracks: ['3AM Turntable', 'Rainy Pit Lane', 'After Hours Build'] },
];

// Per-isolate short cache for guild role/channel ID lookups (60 s)
interface GuildCacheEntry {
  at: number;
  roles: Array<{ id: string; name: string }>;
  channels: Array<{ id: string; name: string; type: number }>;
}
const guildCache = new Map<string, GuildCacheEntry>();

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function verifyDiscordSignature(
  rawBody: string,
  signatureHex: string,
  timestamp: string,
  publicKeyHex: string,
): Promise<boolean> {
  const sig = hexToBytes(signatureHex);
  const pub = hexToBytes(publicKeyHex);
  if (!sig || !pub || sig.length !== 64 || pub.length !== 32 || !timestamp) return false;
  try {
    const key = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    const msg = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify('Ed25519', key, sig, msg);
  } catch {
    return false;
  }
}

async function discordRest<T = unknown>(env: Env, method: string, route: string, body?: unknown): Promise<T | null> {
  if (!env.DISCORD_BOT_TOKEN) throw new Error('DISCORD_BOT_TOKEN secret not configured');
  const res = await fetch(`${DISCORD_API}${route}`, {
    method,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'OpenGridCloudWorker (https://github.com/Konstantinos-Chatzistavrou/Open-Grid, 1.0)',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`Discord ${method} ${route} (${res.status}): ${text.slice(0, 180)}`);
  return text ? (JSON.parse(text) as T) : null;
}

async function getGuildMeta(env: Env, guildId: string): Promise<GuildCacheEntry> {
  const cached = guildCache.get(guildId);
  if (cached && Date.now() - cached.at < 60_000) return cached;
  const [roles, channels] = await Promise.all([
    discordRest<Array<{ id: string; name: string }>>(env, 'GET', `/guilds/${guildId}/roles`),
    discordRest<Array<{ id: string; name: string; type: number }>>(env, 'GET', `/guilds/${guildId}/channels`),
  ]);
  const entry: GuildCacheEntry = { at: Date.now(), roles: roles ?? [], channels: channels ?? [] };
  guildCache.set(guildId, entry);
  return entry;
}

function findRoleId(meta: GuildCacheEntry, key: string): string | null {
  const name = ROLE_NAME_BY_KEY[key];
  if (!name) return null;
  return meta.roles.find((r) => r.name.toLowerCase() === name.toLowerCase())?.id ?? null;
}

function findTextChannelId(meta: GuildCacheEntry, name: string): string | null {
  return meta.channels.find((c) => (c.type === 0 || c.type === 5) && c.name.toLowerCase() === name.toLowerCase())?.id ?? null;
}

function formatLapMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--.---';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(3).padStart(6, '0');
  return `${mins}:${secs}`;
}

function replyMsg(data: Record<string, unknown>, ephemeral = false): Response {
  const payload = ephemeral ? { ...data, flags: 64 } : data;
  return json({ type: 4, data: payload });
}

interface DiscordOption {
  name: string;
  type: number;
  value?: string | number;
  options?: DiscordOption[];
}

interface DiscordInteraction {
  type: number;
  guild_id?: string;
  channel_id?: string;
  member?: {
    user?: { id: string; username: string; global_name?: string };
    roles?: string[];
    permissions?: string;
  };
  user?: { id: string; username: string; global_name?: string };
  data?: {
    name?: string;
    custom_id?: string;
    options?: DiscordOption[];
  };
  message?: {
    embeds?: Array<{
      title?: string;
      color?: number;
      fields?: Array<{ name: string; value: string; inline?: boolean }>;
      timestamp?: string;
    }>;
  };
}

function optStr(options: DiscordOption[] | undefined, name: string): string | undefined {
  const found = options?.find((o) => o.name === name);
  return typeof found?.value === 'string' ? found.value : undefined;
}

function optInt(options: DiscordOption[] | undefined, name: string): number | undefined {
  const found = options?.find((o) => o.name === name);
  return typeof found?.value === 'number' ? found.value : undefined;
}

async function handleButton(ix: DiscordInteraction, env: Env): Promise<Response> {
  const customId = ix.data?.custom_id ?? '';
  const guildId = ix.guild_id;
  const userId = ix.member?.user?.id ?? ix.user?.id;
  const memberRoles = new Set(ix.member?.roles ?? []);
  if (!guildId || !userId) return replyMsg({ content: 'This button only works inside the Open Grid server.' }, true);

  if (customId === 'og_verify') {
    const meta = await getGuildMeta(env, guildId);
    const verifiedId = findRoleId(meta, 'verified');
    const rookieId = findRoleId(meta, 'lic_r');
    if (verifiedId && !memberRoles.has(verifiedId)) {
      await discordRest(env, 'PUT', `/guilds/${guildId}/members/${userId}/roles/${verifiedId}`);
    }
    const hasLicense = Object.values(LICENSE_ROLE_KEY).some((k) => {
      const rid = findRoleId(meta, k);
      return rid ? memberRoles.has(rid) : false;
    });
    if (rookieId && !hasLicense) {
      await discordRest(env, 'PUT', `/guilds/${guildId}/members/${userId}/roles/${rookieId}`);
    }
    return replyMsg({
      content: '✅ You are now a **Verified Driver**! Head to **#roles-and-links** to pick ping roles or run `/splits` to check the next race.',
    }, true);
  }

  if (customId.startsWith('og_role:')) {
    const key = customId.slice('og_role:'.length);
    const roleName = ROLE_NAME_BY_KEY[key];
    const meta = await getGuildMeta(env, guildId);
    const roleId = findRoleId(meta, key);
    if (!roleId || !roleName) return replyMsg({ content: 'That role is not configured on this server.' }, true);

    if (memberRoles.has(roleId)) {
      await discordRest(env, 'DELETE', `/guilds/${guildId}/members/${userId}/roles/${roleId}`);
      return replyMsg({ content: `🔕 Removed **${roleName}**.` }, true);
    }
    await discordRest(env, 'PUT', `/guilds/${guildId}/members/${userId}/roles/${roleId}`);
    return replyMsg({ content: `🔔 Added **${roleName}**!` }, true);
  }

  if (customId.startsWith('og_rsvp')) {
    const embed = ix.message?.embeds?.[0];
    if (!embed || !Array.isArray(embed.fields)) {
      return replyMsg({ content: 'Could not read lobby card state.' }, true);
    }
    const rsvpIdx = embed.fields.findIndex((f) => f.name.startsWith('Grid RSVP'));
    if (rsvpIdx === -1) return replyMsg({ content: 'Lobby RSVP field not found.' }, true);

    const existingMentions = embed.fields[rsvpIdx].value.match(/<@(\d+)>/g) ?? [];
    const rsvps = new Set(existingMentions.map((m) => m.slice(2, -1)));
    if (rsvps.has(userId)) rsvps.delete(userId);
    else rsvps.add(userId);

    const updatedFields = embed.fields.map((f, idx) =>
      idx === rsvpIdx
        ? {
            name: `Grid RSVP (${rsvps.size})`,
            value: rsvps.size > 0 ? [...rsvps].map((id) => `<@${id}>`).join(', ') : '*No drivers joined yet — click below to RSVP!*',
            inline: false,
          }
        : f,
    );

    return json({
      type: 7, // UPDATE_MESSAGE
      data: {
        embeds: [{ ...embed, fields: updatedFields }],
        components: [
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 1,
                label: `Join / Leave Grid (${rsvps.size})`,
                emoji: { name: '🏎️' },
                custom_id: 'og_rsvp',
              },
            ],
          },
        ],
      },
    });
  }

  return replyMsg({ content: 'Unknown button action.' }, true);
}

async function handleSlashCommand(ix: DiscordInteraction, env: Env): Promise<Response> {
  const cmd = ix.data?.name ?? '';
  const options = ix.data?.options ?? [];
  const guildId = ix.guild_id;
  const user = ix.member?.user ?? ix.user;
  const userId = user?.id ?? '0';
  const username = user?.global_name || user?.username || 'Driver';

  if (cmd === 'status') {
    const providers = enabledOAuthProviders(env);
    const oauthList = (['google', 'github', 'discord'] as const)
      .filter((k) => providers[k])
      .map((k) => k[0].toUpperCase() + k.slice(1));
    return replyMsg({
      embeds: [
        {
          title: '🟢 Open Grid Online Network Status',
          color: 0x22c55e,
          fields: [
            { name: 'Cloud API', value: 'Online (Cloudflare Workers 24/7)', inline: true },
            { name: 'Active Season', value: currentSeasonId(), inline: true },
            { name: 'Cost / Ads', value: '100% Free & Ad-Free', inline: true },
            { name: 'OAuth Login', value: oauthList.length ? oauthList.join(', ') : 'Email + Guest', inline: true },
            { name: 'Endpoint', value: LINKS.cloudApi, inline: false },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    });
  }

  if (cmd === 'splits') {
    const now = Date.now();
    const fields = [];
    for (const s of OFFICIAL_SERIES) {
      const ev = nextEventForSeries(s, now);
      const cnt = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM series_entries WHERE event_key = ? AND status IN ('registered','seeded')",
      ).bind(ev.eventKey).first<{ n: number }>();
      const startUnix = Math.floor(ev.startsAt / 1000);
      fields.push({
        name: `${s.title} (Class ${s.minLicense}+)`,
        value: [
          `*${s.subtitle}*`,
          `Starts: <t:${startUnix}:R> (<t:${startUnix}:t>) · Route: \`${s.route}\` · ${s.laps} laps`,
          `Registered: **${cnt?.n ?? 0}** · Min Grid: ${s.minGrid} · Max/Split: ${s.maxPerSplit}`,
        ].join('\n'),
      });
    }
    return replyMsg({
      embeds: [
        {
          title: `🏎️ Open Grid Official SOF Splits — Season ${currentSeasonId(now)}`,
          color: 0x3b82f6,
          description: 'All official splits are 100% free for every account. Register in-game under **Online → Scheduled Splits**.',
          fields,
        },
      ],
    });
  }

  if (cmd === 'leaderboard') {
    const track = (optStr(options, 'track') || 'nyc').trim().toLowerCase().slice(0, 40);
    const weather = (optStr(options, 'weather') || 'dry').trim().toLowerCase().slice(0, 20);
    const car = (optStr(options, 'car') || '').trim().slice(0, 40);
    const q = car
      ? env.DB.prepare('SELECT username, car, lap_ms FROM hotlaps WHERE track = ? AND car = ? AND weather = ? AND verified = 1 ORDER BY lap_ms ASC LIMIT 15').bind(track, car, weather)
      : env.DB.prepare('SELECT username, car, lap_ms FROM hotlaps WHERE track = ? AND weather = ? AND verified = 1 ORDER BY lap_ms ASC LIMIT 15').bind(track, weather);
    const rows = (await q.all<{ username: string; car: string; lap_ms: number }>()).results;
    const desc = rows.length === 0
      ? 'No verified hotlaps recorded yet for this filter — jump in-game and claim **P1**!'
      : rows.map((r, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `\`#${String(i + 1).padStart(2, ' ')}\``;
          return `${medal} **${r.username || 'Driver'}** — \`${formatLapMs(r.lap_ms)}\` (${r.car})`;
        }).join('\n');
    return replyMsg({
      embeds: [
        {
          title: `⏱️ Verified Hotlaps — ${track.toUpperCase()} (${weather}${car ? ` · ${car}` : ''})`,
          color: 0x14b8a6,
          description: desc,
        },
      ],
    });
  }

  if (cmd === 'championship') {
    const season = currentSeasonId();
    const seriesId = optStr(options, 'series') || 'gt3_championship';
    const rows = (await env.DB.prepare(
      `SELECT COALESCE(a.username, a.name) AS name, a.license, a.dr, c.points, c.starts, c.wins, c.podiums
       FROM championship_standings c JOIN accounts a ON a.id = c.account
       WHERE c.season_id = ? AND c.series_id = ? ORDER BY c.points DESC, c.wins DESC LIMIT 15`,
    ).bind(season, seriesId).all<{
      name: string; license: string; dr: number; points: number; starts: number; wins: number; podiums: number;
    }>()).results;
    const desc = rows.length === 0
      ? 'No championship points scored in this series yet this season.'
      : rows.map((r, i) => {
          const pos = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `\`#${String(i + 1).padStart(2, ' ')}\``;
          return `${pos} **${r.name}** [${r.license ?? 'R'} · DR ${Math.round(r.dr ?? 1500)}] — **${r.points} pts** (${r.wins}W / ${r.podiums}P / ${r.starts} starts)`;
        }).join('\n');
    return replyMsg({
      embeds: [
        {
          title: `🏆 Championship Standings — ${seriesId} (${season})`,
          color: 0xfacc15,
          description: desc,
        },
      ],
    });
  }

  if (cmd === 'leagues') {
    const rows = (await env.DB.prepare(
      `SELECT l.name, l.join_code AS code, l.config_json, l.max_drivers,
              CASE WHEN l.password_hash IS NOT NULL THEN 1 ELSE 0 END AS is_private,
              (SELECT COUNT(*) FROM league_members x WHERE x.league_id = l.id) AS member_count
       FROM leagues l ORDER BY l.created DESC LIMIT 10`,
    ).all<{
      name: string; code: string; config_json: string; max_drivers: number; is_private: number; member_count: number;
    }>()).results;

    if (rows.length === 0) {
      return replyMsg({
        embeds: [
          {
            title: '🏁 Open Grid Hosted Private Leagues',
            color: 0x8b5cf6,
            description: 'No community leagues listed yet. Create one free inside Open Grid → **Online → Leagues**!',
          },
        ],
      });
    }

    const fields = rows.map((r) => {
      let cfg: Record<string, unknown> = {};
      try { cfg = JSON.parse(String(r.config_json ?? '{}')); } catch { /* default */ }
      const rules = `${cfg.laps ?? 5}L · ${cfg.bop !== false ? 'BoP' : 'Open'} · ${cfg.realism !== false ? 'Realism' : 'Respawns'}`;
      return {
        name: `${r.is_private ? '🔒' : '🌐'} ${r.name} (${r.member_count}/${r.max_drivers} drivers)`,
        value: `${String(cfg.description ?? 'Custom OpenGrid League')}\nRules: \`${rules}\` · Join Code: \`${r.code}\``,
      };
    });
    return replyMsg({
      embeds: [{ title: '🏁 Open Grid Hosted Private Leagues', color: 0x8b5cf6, fields }],
    });
  }

  if (cmd === 'radio') {
    return replyMsg({
      embeds: [
        {
          title: '📻 Open Grid In-Game Radio — 100% Original & Copyright-Free',
          color: 0xec4899,
          description: 'Stream-safe CC0 Web Audio synthesizer built right into Open Grid (toggle with the radio HUD or hotkeys).',
          fields: RADIO_STATIONS.map((st) => ({
            name: `${st.freq} — ${st.name} (${st.genre})`,
            value: st.tracks.map((t) => `• ${t}`).join('\n'),
            inline: true,
          })),
        },
      ],
    });
  }

  if (cmd === 'lobby') {
    const mode = optStr(options, 'mode') || 'P2P Race Lobby';
    const code = optStr(options, 'code') || 'TBD';
    const track = optStr(options, 'track') || 'Open';
    const notes = optStr(options, 'notes') || '';
    let content: string | undefined;
    if (guildId) {
      const meta = await getGuildMeta(env, guildId).catch(() => null);
      const lfgRoleId = meta ? findRoleId(meta, 'ping_lfg') : null;
      if (lfgRoleId) content = `<@&${lfgRoleId}> New session open!`;
    }
    const fields = [
      { name: 'Host', value: `<@${userId}>`, inline: true },
      { name: 'Party Code / Link', value: `\`${code}\``, inline: true },
      { name: 'Track / Location', value: track, inline: true },
      ...(notes ? [{ name: 'Notes', value: notes, inline: false }] : []),
      { name: 'Grid RSVP (1)', value: `<@${userId}>`, inline: false },
    ];
    return replyMsg({
      content,
      embeds: [
        {
          title: `🏁 ${mode}`,
          color: 0x07ffcd,
          fields,
          timestamp: new Date().toISOString(),
        },
      ],
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 1,
              label: 'Join / Leave Grid (1)',
              emoji: { name: '🏎️' },
              custom_id: 'og_rsvp',
            },
          ],
        },
      ],
    });
  }

  if (cmd === 'report') {
    if (!guildId) return replyMsg({ content: 'Run `/report` inside the Open Grid server.' }, true);
    const driver = optStr(options, 'driver') || 'Unknown';
    const incident = optStr(options, 'incident') || 'No details';
    const replay = optStr(options, 'replay') || 'Not provided';
    const embed = {
      title: '⚖️ Steward Incident Report',
      color: 0xef4444,
      fields: [
        { name: 'Reporter', value: `<@${userId}> (${username})`, inline: true },
        { name: 'Reported Driver', value: `\`${driver}\``, inline: true },
        { name: 'Incident Summary', value: incident, inline: false },
        { name: 'Replay / Clip', value: replay, inline: false },
      ],
      footer: { text: 'Reminder: Also submit in-game Restorative Protests for automatic DR/SR refunds.' },
      timestamp: new Date().toISOString(),
    };
    const meta = await getGuildMeta(env, guildId);
    const stewardChId = findTextChannelId(meta, 'steward-reports');
    const modLogsId = findTextChannelId(meta, 'mod-logs');
    const stewardsRoleId = findRoleId(meta, 'stewards');
    if (stewardChId) {
      await discordRest(env, 'POST', `/channels/${stewardChId}/messages`, {
        content: stewardsRoleId ? `<@&${stewardsRoleId}> New incident report filed:` : undefined,
        embeds: [embed],
      });
    }
    if (modLogsId) {
      await discordRest(env, 'POST', `/channels/${modLogsId}/messages`, { embeds: [embed] }).catch(() => {});
    }
    return replyMsg({
      content: stewardChId
        ? `✅ Your steward report against **${driver}** has been filed in <#${stewardChId}>.`
        : `✅ Your steward report against **${driver}** has been logged for staff review.`,
    }, true);
  }

  if (cmd === 'poll') {
    const question = (optStr(options, 'question') || '').trim().slice(0, 300);
    const rawOptions = optStr(options, 'options') || '';
    const choices = rawOptions.split('|').map((s) => s.trim()).filter(Boolean).slice(0, 5);
    if (!question || choices.length < 2) {
      return replyMsg({ content: 'Provide a question and 2–5 choices separated by `|` (e.g. `Tokyo | Monza | Spa`).' }, true);
    }
    // Native Discord Poll — built-in 1-vote-per-user, live progress bars, voter list, 48h duration!
    return replyMsg({
      poll: {
        question: { text: question },
        answers: choices.map((text) => ({ poll_media: { text: text.slice(0, 55) } })),
        duration: 48,
        allow_multiselect: false,
      },
    });
  }

  if (cmd === 'license') {
    if (!guildId) return replyMsg({ content: 'Run `/license` inside the Open Grid server.' }, true);
    const tier = (optStr(options, 'tier') || 'R').toUpperCase();
    const key = LICENSE_ROLE_KEY[tier];
    if (!key || tier === 'PRO') return replyMsg({ content: 'Choose one of R, D, C, B, or A.' }, true);
    const meta = await getGuildMeta(env, guildId);
    const targetRoleId = findRoleId(meta, key);
    if (!targetRoleId) return replyMsg({ content: 'License roles are not provisioned yet.' }, true);

    const memberRoles = new Set(ix.member?.roles ?? []);
    for (const k of Object.values(LICENSE_ROLE_KEY)) {
      const rid = findRoleId(meta, k);
      if (rid && rid !== targetRoleId && memberRoles.has(rid)) {
        await discordRest(env, 'DELETE', `/guilds/${guildId}/members/${userId}/roles/${rid}`).catch(() => {});
      }
    }
    await discordRest(env, 'PUT', `/guilds/${guildId}/members/${userId}/roles/${targetRoleId}`);
    return replyMsg({ content: `🪪 Updated your Open Grid license badge to **${ROLE_NAME_BY_KEY[key]}**!` }, true);
  }

  if (cmd === 'links') {
    return replyMsg({
      embeds: [
        {
          title: '🔗 Official Open Grid Links',
          color: 0x5865f2,
          fields: [
            { name: 'Discord Invite', value: LINKS.invite, inline: false },
            { name: 'GitHub Source', value: LINKS.github, inline: false },
            { name: 'Cloud Network API', value: `${LINKS.cloudApi}/v1`, inline: false },
            { name: 'Patreon (Optional Supporter Role)', value: LINKS.patreon, inline: false },
          ],
        },
      ],
    });
  }

  if (cmd === 'mod') {
    if (!guildId || !ix.channel_id) return replyMsg({ content: 'Run `/mod` inside a server channel.' }, true);
    const perms = BigInt(ix.member?.permissions ?? '0');
    const ADMIN = 1n << 3n;
    const MODERATE = 1n << 40n;
    const MANAGE_MSGS = 1n << 13n;
    if ((perms & (ADMIN | MODERATE | MANAGE_MSGS)) === 0n) {
      return replyMsg({ content: 'You need Steward / Moderator permissions to use `/mod`.' }, true);
    }
    const sub = options[0];
    if (!sub) return replyMsg({ content: 'Missing moderation subcommand.' }, true);
    const meta = await getGuildMeta(env, guildId);
    const modLogsId = findTextChannelId(meta, 'mod-logs');

    if (sub.name === 'timeout') {
      const targetId = optStr(sub.options, 'user');
      const minutes = Math.max(1, Math.min(1440, optInt(sub.options, 'minutes') ?? 10));
      const reason = optStr(sub.options, 'reason') || 'No reason provided';
      if (!targetId) return replyMsg({ content: 'Missing target user.' }, true);
      const until = new Date(Date.now() + minutes * 60_000).toISOString();
      await discordRest(env, 'PATCH', `/guilds/${guildId}/members/${targetId}`, {
        communication_disabled_until: until,
      });
      if (modLogsId) {
        await discordRest(env, 'POST', `/channels/${modLogsId}/messages`, {
          embeds: [{
            title: '⏳ Member Timed Out',
            color: 0xf59e0b,
            fields: [
              { name: 'Member', value: `<@${targetId}>`, inline: true },
              { name: 'Moderator', value: `<@${userId}>`, inline: true },
              { name: 'Duration', value: `${minutes} minutes`, inline: true },
              { name: 'Reason', value: reason },
            ],
            timestamp: new Date().toISOString(),
          }],
        }).catch(() => {});
      }
      return replyMsg({ content: `⏳ Timed out <@${targetId}> for ${minutes} min.` }, true);
    }

    if (sub.name === 'kick') {
      const targetId = optStr(sub.options, 'user');
      const reason = optStr(sub.options, 'reason') || 'No reason provided';
      if (!targetId) return replyMsg({ content: 'Missing target user.' }, true);
      await discordRest(env, 'DELETE', `/guilds/${guildId}/members/${targetId}`);
      if (modLogsId) {
        await discordRest(env, 'POST', `/channels/${modLogsId}/messages`, {
          embeds: [{
            title: '👢 Member Kicked',
            color: 0xef4444,
            fields: [
              { name: 'Member', value: `<@${targetId}> (${targetId})`, inline: true },
              { name: 'Moderator', value: `<@${userId}>`, inline: true },
              { name: 'Reason', value: reason },
            ],
            timestamp: new Date().toISOString(),
          }],
        }).catch(() => {});
      }
      return replyMsg({ content: `👢 Kicked <@${targetId}>.` }, true);
    }

    if (sub.name === 'clear') {
      const count = Math.max(1, Math.min(50, optInt(sub.options, 'count') ?? 10));
      const msgs = await discordRest<Array<{ id: string }>>(env, 'GET', `/channels/${ix.channel_id}/messages?limit=${count}`);
      const ids = (msgs ?? []).map((m) => m.id);
      if (ids.length === 1) {
        await discordRest(env, 'DELETE', `/channels/${ix.channel_id}/messages/${ids[0]}`);
      } else if (ids.length > 1) {
        await discordRest(env, 'POST', `/channels/${ix.channel_id}/messages/bulk-delete`, { messages: ids });
      }
      if (modLogsId) {
        await discordRest(env, 'POST', `/channels/${modLogsId}/messages`, {
          embeds: [{
            title: '🧹 Messages Cleared',
            color: 0x64748b,
            fields: [
              { name: 'Channel', value: `<#${ix.channel_id}>`, inline: true },
              { name: 'Count', value: String(ids.length), inline: true },
              { name: 'Moderator', value: `<@${userId}>`, inline: true },
            ],
            timestamp: new Date().toISOString(),
          }],
        }).catch(() => {});
      }
      return replyMsg({ content: `🧹 Cleared **${ids.length}** recent messages.` }, true);
    }
  }

  return replyMsg({ content: `Unknown command: \`/${cmd}\`` }, true);
}

export async function handleDiscordInteraction(req: Request, env: Env): Promise<Response> {
  if (!env.DISCORD_PUBLIC_KEY) {
    return json({ error: 'Discord interactions not configured' }, 503);
  }
  const sig = req.headers.get('x-signature-ed25519') ?? '';
  const ts = req.headers.get('x-signature-timestamp') ?? '';
  const rawBody = await req.text();

  const valid = await verifyDiscordSignature(rawBody, sig, ts, env.DISCORD_PUBLIC_KEY);
  if (!valid) return new Response('invalid request signature', { status: 401 });

  let ix: DiscordInteraction;
  try { ix = JSON.parse(rawBody) as DiscordInteraction; } catch { return new Response('bad json', { status: 400 }); }

  // 1. PING handshake required by Discord Developer Portal endpoint verification
  if (ix.type === 1) return json({ type: 1 });

  try {
    if (ix.type === 2) return await handleSlashCommand(ix, env);
    if (ix.type === 3) return await handleButton(ix, env);
    return json({ error: 'unsupported interaction type' }, 400);
  } catch (err) {
    return replyMsg({ content: `⚠️ ${(err as Error).message || 'Interaction failed'}` }, true);
  }
}
