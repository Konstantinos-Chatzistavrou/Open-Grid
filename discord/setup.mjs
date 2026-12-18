#!/usr/bin/env node
// Idempotent Open Grid Discord Server Provisioner (Discord REST API v10)
// Zero external dependencies (requires Node 20+ native fetch).
//
// Usage:
//   DISCORD_BOT_TOKEN=xxx npm run setup          # provisions the live server
//   npm run setup:dry                            # prints full plan without calling Discord API

import {
  CATEGORIES,
  CHANNEL_TYPE,
  OPEN_GRID_LINKS,
  PERM,
  ROLES,
  bits,
  buildAutoModRules,
  buildRolePickerPayload,
  buildRulesPayload,
  buildWelcomePayload,
} from './blueprint.mjs';
import { SLASH_COMMANDS } from './commands.mjs';

const API_BASE = 'https://discord.com/api/v10';
const DRY_RUN = process.argv.includes('--dry-run');
const TOKEN = process.env.DISCORD_BOT_TOKEN?.trim() || '';
const GUILD_ID = process.env.DISCORD_GUILD_ID?.trim() || OPEN_GRID_LINKS.guildId;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function discordRequest(method, route, body) {
  const url = `${API_BASE}${route}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bot ${TOKEN}`,
        'Content-Type': 'application/json',
        'User-Agent': 'OpenGridDiscordSetup (https://github.com/Konstantinos-Chatzistavrou/Open-Grid, 1.0)',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 429) {
      const data = await res.json().catch(() => ({}));
      const waitMs = Math.ceil(((data.retry_after ?? 1.5) + 0.25) * 1000);
      console.log(`  [rate-limit] waiting ${waitMs}ms on ${method} ${route}...`);
      await sleep(waitMs);
      continue;
    }

    if (res.status === 204) return null;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* plain text */ }

    if (!res.ok) {
      const msg = json?.message || text || `HTTP ${res.status}`;
      const err = new Error(`Discord API ${method} ${route} failed (${res.status}): ${msg}`);
      err.status = res.status;
      err.details = json;
      throw err;
    }
    return json;
  }
  throw new Error(`Exceeded rate-limit retries on ${method} ${route}`);
}

export function buildOverwrites(access, ids) {
  const { everyoneId, founderId, stewardsId, supporterId, botId } = ids;
  const overwrites = [];

  if (access === 'readonly') {
    overwrites.push({
      id: everyoneId,
      type: 0,
      allow: bits(PERM.VIEW_CHANNEL, PERM.READ_MESSAGE_HISTORY, PERM.ADD_REACTIONS),
      deny: bits(PERM.SEND_MESSAGES, PERM.CREATE_PUBLIC_THREADS, PERM.SEND_MESSAGES_IN_THREADS),
    });
    for (const rid of [founderId, stewardsId]) {
      if (rid) {
        overwrites.push({
          id: rid,
          type: 0,
          allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.MANAGE_MESSAGES, PERM.EMBED_LINKS, PERM.ATTACH_FILES),
          deny: '0',
        });
      }
    }
    if (botId) {
      overwrites.push({
        id: botId,
        type: 1,
        allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.EMBED_LINKS, PERM.MANAGE_MESSAGES),
        deny: '0',
      });
    }
  } else if (access === 'supporter') {
    overwrites.push({
      id: everyoneId,
      type: 0,
      allow: '0',
      deny: bits(PERM.VIEW_CHANNEL),
    });
    for (const rid of [founderId, stewardsId, supporterId]) {
      if (rid) {
        overwrites.push({
          id: rid,
          type: 0,
          allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.READ_MESSAGE_HISTORY, PERM.ADD_REACTIONS, PERM.EMBED_LINKS, PERM.ATTACH_FILES),
          deny: '0',
        });
      }
    }
    if (botId) {
      overwrites.push({
        id: botId,
        type: 1,
        allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.EMBED_LINKS),
        deny: '0',
      });
    }
  } else if (access === 'staff') {
    overwrites.push({
      id: everyoneId,
      type: 0,
      allow: '0',
      deny: bits(PERM.VIEW_CHANNEL),
    });
    for (const rid of [founderId, stewardsId]) {
      if (rid) {
        overwrites.push({
          id: rid,
          type: 0,
          allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.READ_MESSAGE_HISTORY, PERM.MANAGE_MESSAGES, PERM.EMBED_LINKS),
          deny: '0',
        });
      }
    }
    if (botId) {
      overwrites.push({
        id: botId,
        type: 1,
        allow: bits(PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.EMBED_LINKS),
        deny: '0',
      });
    }
  }

  return overwrites;
}

async function ensurePinnedPanel(channelId, botUserId, titleMarker, payload) {
  const recent = await discordRequest('GET', `/channels/${channelId}/messages?limit=25`);
  const already = (recent || []).find(
    (m) => m.author?.id === botUserId && m.embeds?.some((e) => e.title?.includes(titleMarker)),
  );
  if (already) {
    await discordRequest('PATCH', `/channels/${channelId}/messages/${already.id}`, payload);
    console.log(`  [updated panel] ${titleMarker} in <#${channelId}>`);
    return already;
  }
  const msg = await discordRequest('POST', `/channels/${channelId}/messages`, payload);
  await discordRequest('PUT', `/channels/${channelId}/pins/${msg.id}`).catch(() => {});
  console.log(`  [posted + pinned] ${titleMarker} in <#${channelId}>`);
  return msg;
}

async function run() {
  if (DRY_RUN) {
    const channelCount = CATEGORIES.reduce((sum, c) => sum + c.channels.length, 0);
    const autoModCount = buildAutoModRules(['1', '2'], '3').length;
    console.log('=== Open Grid Discord Provisioner (DRY RUN) ===');
    console.log(`Target Guild ID : ${GUILD_ID} (${OPEN_GRID_LINKS.invite})`);
    console.log(`Roles           : ${ROLES.length}`);
    console.log(`Categories      : ${CATEGORIES.length}`);
    console.log(`Channels        : ${channelCount}`);
    console.log(`AutoMod Rules   : ${autoModCount}`);
    console.log(`Slash Commands  : ${SLASH_COMMANDS.length} (${SLASH_COMMANDS.map((c) => `/${c.name}`).join(', ')})`);
    for (const cat of CATEGORIES) {
      console.log(`\n${cat.name}`);
      for (const ch of cat.channels) {
        const icon = ch.type === CHANNEL_TYPE.GUILD_VOICE ? '🔊' : '#';
        console.log(`  ${icon} ${ch.name} [${ch.access}]`);
      }
    }
    console.log('\nDry run complete. Set DISCORD_BOT_TOKEN and run `npm run setup` to provision the live server.');
    return;
  }

  if (!TOKEN) {
    console.error('Error: DISCORD_BOT_TOKEN is required.');
    console.error('Copy .env.example to .env, add your bot token, or run:');
    console.error('  DISCORD_BOT_TOKEN=your_token npm run setup');
    process.exit(1);
  }

  console.log(`\n🏁 Provisioning Open Grid Discord Server (Guild ${GUILD_ID})...\n`);

  const me = await discordRequest('GET', '/users/@me');
  const app = await discordRequest('GET', '/oauth2/applications/@me');
  const guild = await discordRequest('GET', `/guilds/${GUILD_ID}`);
  console.log(`Connected as ${me.username} (${me.id}) on server "${guild.name}" (${guild.id}).`);

  // 1. Roles
  console.log('\n[1/5] Syncing roles...');
  const existingRoles = await discordRequest('GET', `/guilds/${GUILD_ID}/roles`);
  const roleByKey = new Map();
  for (const spec of ROLES) {
    let found = existingRoles.find((r) => r.name.toLowerCase() === spec.name.toLowerCase());
    if (!found) {
      found = await discordRequest('POST', `/guilds/${GUILD_ID}/roles`, {
        name: spec.name,
        color: spec.color,
        hoist: spec.hoist,
        mentionable: spec.mentionable,
        permissions: spec.permissions,
      });
      console.log(`  + created role: ${spec.name}`);
    } else {
      console.log(`  = exists role : ${spec.name}`);
    }
    roleByKey.set(spec.key, found.id);
  }

  const permIds = {
    everyoneId: GUILD_ID,
    founderId: roleByKey.get('founder'),
    stewardsId: roleByKey.get('stewards'),
    supporterId: roleByKey.get('supporter'),
    botId: me.id,
  };

  // 2. Categories & Channels
  console.log('\n[2/5] Syncing categories & channels...');
  const existingChannels = await discordRequest('GET', `/guilds/${GUILD_ID}/channels`);
  const channelByName = new Map();

  let catPos = 0;
  for (const catSpec of CATEGORIES) {
    let cat = existingChannels.find(
      (c) => c.type === CHANNEL_TYPE.GUILD_CATEGORY && c.name.toLowerCase() === catSpec.name.toLowerCase(),
    );
    if (!cat) {
      cat = await discordRequest('POST', `/guilds/${GUILD_ID}/channels`, {
        name: catSpec.name,
        type: CHANNEL_TYPE.GUILD_CATEGORY,
        position: catPos,
      });
      console.log(`  + created category: ${catSpec.name}`);
    } else {
      console.log(`  = exists category : ${catSpec.name}`);
    }
    catPos++;

    let chPos = 0;
    for (const chSpec of catSpec.channels) {
      const overwrites = buildOverwrites(chSpec.access, permIds);
      let ch = existingChannels.find(
        (c) => c.type === chSpec.type && c.name.toLowerCase() === chSpec.name.toLowerCase(),
      );
      if (!ch) {
        ch = await discordRequest('POST', `/guilds/${GUILD_ID}/channels`, {
          name: chSpec.name,
          type: chSpec.type,
          parent_id: cat.id,
          topic: chSpec.topic || undefined,
          position: chPos,
          permission_overwrites: overwrites,
        });
        console.log(`    + created ${chSpec.type === CHANNEL_TYPE.GUILD_VOICE ? '🔊' : '#'}${chSpec.name}`);
      } else {
        await discordRequest('PATCH', `/channels/${ch.id}`, {
          parent_id: cat.id,
          topic: chSpec.topic || undefined,
          position: chPos,
          permission_overwrites: overwrites.length > 0 ? overwrites : undefined,
        });
        console.log(`    = synced  ${chSpec.type === CHANNEL_TYPE.GUILD_VOICE ? '🔊' : '#'}${chSpec.name}`);
      }
      channelByName.set(chSpec.name.toLowerCase(), ch.id);
      chPos++;
    }
  }

  // 3. Configure guild verification level & system welcome channel
  console.log('\n[3/5] Applying server safety settings...');
  await discordRequest('PATCH', `/guilds/${GUILD_ID}`, {
    description: 'Official community for Open Grid — 100% free, open-source motorsport sim.',
    verification_level: Math.max(guild.verification_level ?? 0, 1), // Low (verified email)
    explicit_content_filter: 2, // Scan media from all members
    default_message_notifications: 1, // Only @mentions
    system_channel_id: channelByName.get('welcome') ?? null,
  }).catch((err) => {
    console.warn(`  [warn] Could not update some guild metadata: ${err.message}`);
  });

  // 4. Native Discord AutoMod rules
  console.log('\n[4/5] Syncing native Discord AutoMod rules...');
  try {
    const existingAutoMod = await discordRequest('GET', `/guilds/${GUILD_ID}/auto-moderation/rules`);
    const desiredAutoMod = buildAutoModRules(
      [permIds.founderId, permIds.stewardsId],
      channelByName.get('server-alerts'),
    );
    for (const rule of desiredAutoMod) {
      const exists = (existingAutoMod || []).find((r) => r.name === rule.name);
      if (exists) {
        console.log(`  = exists AutoMod: ${rule.name}`);
      } else {
        await discordRequest('POST', `/guilds/${GUILD_ID}/auto-moderation/rules`, rule);
        console.log(`  + created AutoMod: ${rule.name}`);
      }
    }
  } catch (err) {
    console.warn(`  [warn] AutoMod setup skipped (${err.message})`);
  }

  // 5. Post pinned panels & register Slash Commands
  console.log('\n[5/5] Posting community panels & registering Slash Commands...');
  if (channelByName.has('welcome')) {
    await ensurePinnedPanel(channelByName.get('welcome'), me.id, 'Welcome to the Official Open Grid', buildWelcomePayload());
  }
  if (channelByName.has('rules')) {
    await ensurePinnedPanel(channelByName.get('rules'), me.id, 'Open Grid Community & Racing Rules', buildRulesPayload());
  }
  if (channelByName.has('roles-and-links')) {
    await ensurePinnedPanel(channelByName.get('roles-and-links'), me.id, 'Pick Your Open Grid Notification Roles', buildRolePickerPayload());
  }

  const registered = await discordRequest('PUT', `/applications/${app.id}/guilds/${GUILD_ID}/commands`, SLASH_COMMANDS);
  console.log(`  ✓ Registered ${registered.length} guild slash commands instantly.`);

  console.log('\n✅ Open Grid Discord server is fully provisioned and ready!');
  console.log('Next step: run `npm start` to keep the Open Grid Community Bot online.\n');
}

const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isDirectRun) {
  run().catch((err) => {
    console.error('\n❌ Setup failed:', err.message);
    if (err.details) console.error(JSON.stringify(err.details, null, 2));
    process.exit(1);
  });
}
