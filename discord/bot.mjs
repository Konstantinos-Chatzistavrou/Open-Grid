#!/usr/bin/env node
// Open Grid Community Discord Bot (discord.js v14)
// Connects live Open Grid Cloud API (SOF splits, hotlaps, championships, leagues)
// with interactive roles, P2P lobby RSVPs, community/supporter polls, steward
// reports, welcome greetings, and moderation logging.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
} from 'discord.js';
import {
  LICENSE_ROLES,
  OPEN_GRID_LINKS,
  RADIO_STATIONS_INFO,
  ROLES,
} from './blueprint.mjs';

const TOKEN = process.env.DISCORD_BOT_TOKEN?.trim() || '';
const GUILD_ID = process.env.DISCORD_GUILD_ID?.trim() || OPEN_GRID_LINKS.guildId;
const CLOUD_API = (process.env.OPENGRID_CLOUD_URL?.trim() || OPEN_GRID_LINKS.cloudApi).replace(/\/$/, '');
const ANNOUNCE_SPLITS = process.env.ANNOUNCE_SPLITS === '1';

// In-memory state for active P2P lobbies and interactive polls
const activeLobbies = new Map();
const activePolls = new Map();
const announcedSplitKeys = new Set();

export function formatLapMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--.---';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(3).padStart(6, '0');
  return `${mins}:${secs}`;
}

async function fetchCloudJson(path) {
  const started = Date.now();
  const res = await fetch(`${CLOUD_API}${path}`, {
    headers: { 'User-Agent': 'OpenGridDiscordBot/1.0' },
  });
  const latencyMs = Date.now() - started;
  if (!res.ok) throw new Error(`Cloud API ${path} returned HTTP ${res.status}`);
  const data = await res.json();
  return { data, latencyMs };
}

function findRoleByKey(guild, key) {
  const spec = ROLES.find((r) => r.key === key);
  if (!spec) return null;
  return guild.roles.cache.find((r) => r.name.toLowerCase() === spec.name.toLowerCase()) ?? null;
}

function findTextChannel(guild, name) {
  return guild.channels.cache.find((c) => c.isTextBased() && c.name.toLowerCase() === name.toLowerCase()) ?? null;
}

async function logToModChannel(guild, embed) {
  const modLog = findTextChannel(guild, 'mod-logs');
  if (modLog) await modLog.send({ embeds: [embed] }).catch(() => {});
}

// ---- Slash Command Handlers ----

async function handleStatus(interaction) {
  await interaction.deferReply();
  const [{ data: root, latencyMs }, { data: providers }] = await Promise.all([
    fetchCloudJson('/v1'),
    fetchCloudJson('/v1/auth/providers').catch(() => ({ data: {} })),
  ]);
  const oauthList = ['google', 'github', 'discord']
    .filter((k) => providers?.[k])
    .map((k) => k[0].toUpperCase() + k.slice(1));

  const embed = new EmbedBuilder()
    .setTitle('🟢 Open Grid Online Network Status')
    .setColor(0x22c55e)
    .addFields(
      { name: 'Cloud API', value: root?.ok ? `Online (${latencyMs}ms)` : 'Degraded', inline: true },
      { name: 'Active Season', value: String(root?.season ?? 'Unknown'), inline: true },
      { name: 'Cost / Ads', value: root?.adFree ? '100% Free & Ad-Free' : 'Free', inline: true },
      { name: 'OAuth Login', value: oauthList.length ? oauthList.join(', ') : 'Email + Guest', inline: true },
      { name: 'Endpoint', value: CLOUD_API, inline: false },
    )
    .setTimestamp();
  await interaction.editReply({ embeds: [embed] });
}

async function handleSplits(interaction) {
  await interaction.deferReply();
  const { data } = await fetchCloudJson('/v1/schedule');
  const events = Array.isArray(data?.events) ? data.events : [];

  const embed = new EmbedBuilder()
    .setTitle(`🏎️ Open Grid Official SOF Splits — Season ${data?.season ?? ''}`)
    .setColor(0x3b82f6)
    .setDescription('All official splits are 100% free for every account. Register in-game under **Online → Scheduled Splits**.');

  for (const ev of events.slice(0, 8)) {
    const startUnix = Math.floor((ev.startsAt || Date.now()) / 1000);
    embed.addFields({
      name: `${ev.title} (Class ${ev.minLicense}+)`,
      value: [
        ev.subtitle ? `*${ev.subtitle}*` : '',
        `Starts: <t:${startUnix}:R> (<t:${startUnix}:t>) · Route: \`${ev.route}\` · ${ev.laps} laps`,
        `Registered: **${ev.registrants ?? 0}** · Min Grid: ${ev.minGrid ?? 6} · Max/Split: ${ev.maxPerSplit ?? 12}`,
      ].filter(Boolean).join('\n'),
    });
  }

  await interaction.editReply({ embeds: [embed] });
}

async function handleLeaderboard(interaction) {
  await interaction.deferReply();
  const track = (interaction.options.getString('track') || 'nyc').trim().toLowerCase();
  const weather = interaction.options.getString('weather') || 'dry';
  const car = (interaction.options.getString('car') || '').trim();
  const qs = new URLSearchParams({ track, weather });
  if (car) qs.set('car', car);

  const { data } = await fetchCloudJson(`/v1/leaderboards?${qs.toString()}`);
  const entries = Array.isArray(data?.entries) ? data.entries.slice(0, 15) : [];

  const embed = new EmbedBuilder()
    .setTitle(`⏱️ Verified Hotlaps — ${track.toUpperCase()} (${weather}${car ? ` · ${car}` : ''})`)
    .setColor(0x14b8a6);

  if (entries.length === 0) {
    embed.setDescription('No verified hotlaps recorded yet for this filter — jump in-game and claim **P1**!');
  } else {
    const lines = entries.map((e, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `\`#${String(i + 1).padStart(2, ' ')}\``;
      return `${medal} **${e.username || 'Driver'}** — \`${formatLapMs(e.lap_ms)}\` (${e.car})`;
    });
    embed.setDescription(lines.join('\n'));
  }

  await interaction.editReply({ embeds: [embed] });
}

async function handleChampionship(interaction) {
  await interaction.deferReply();
  const series = interaction.options.getString('series') || 'gt3_championship';
  const { data } = await fetchCloudJson(`/v1/championships?series=${encodeURIComponent(series)}`);
  const rows = Array.isArray(data?.standings) ? data.standings.slice(0, 15) : [];

  const embed = new EmbedBuilder()
    .setTitle(`🏆 Championship Standings — ${series} (${data?.season ?? ''})`)
    .setColor(0xfacc15);

  if (rows.length === 0) {
    embed.setDescription('No championship points scored in this series yet this season.');
  } else {
    const lines = rows.map((r, i) => {
      const pos = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `\`#${String(i + 1).padStart(2, ' ')}\``;
      return `${pos} **${r.name}** [${r.license ?? 'R'} · DR ${Math.round(r.dr ?? 1500)}] — **${r.points} pts** (${r.wins}W / ${r.podiums}P / ${r.starts} starts)`;
    });
    embed.setDescription(lines.join('\n'));
  }

  await interaction.editReply({ embeds: [embed] });
}

async function handleLeagues(interaction) {
  await interaction.deferReply();
  const { data } = await fetchCloudJson('/v1/leagues');
  const leagues = Array.isArray(data?.leagues) ? data.leagues.slice(0, 10) : [];

  const embed = new EmbedBuilder()
    .setTitle('🏁 Open Grid Hosted Private Leagues')
    .setColor(0x8b5cf6);

  if (leagues.length === 0) {
    embed.setDescription('No community leagues listed yet. Create one free inside Open Grid → **Online → Leagues**!');
  } else {
    for (const l of leagues) {
      embed.addFields({
        name: `${l.is_private ? '🔒' : '🌐'} ${l.name} (${l.member_count}/${l.max_drivers} drivers)`,
        value: `${l.description}\nRules: \`${l.series_rules}\` · Join Code: \`${l.code}\``,
      });
    }
  }

  await interaction.editReply({ embeds: [embed] });
}

async function handleRadio(interaction) {
  const embed = new EmbedBuilder()
    .setTitle('📻 Open Grid In-Game Radio — 100% Original & Copyright-Free')
    .setColor(0xec4899)
    .setDescription('Stream-safe CC0 Web Audio synthesizer built right into Open Grid (toggle with the radio HUD or hotkeys).');

  for (const st of RADIO_STATIONS_INFO) {
    embed.addFields({
      name: `${st.freq} — ${st.name} (${st.genre})`,
      value: st.tracks.map((t) => `• ${t}`).join('\n'),
      inline: true,
    });
  }

  await interaction.reply({ embeds: [embed] });
}

function buildLobbyMessage(lobby) {
  const driverList = lobby.rsvps.size > 0
    ? [...lobby.rsvps].map((id) => `<@${id}>`).join(', ')
    : '*No drivers joined yet — click below to RSVP!*';

  const embed = new EmbedBuilder()
    .setTitle(`🏁 ${lobby.mode}`)
    .setColor(0x07ffcd)
    .addFields(
      { name: 'Host', value: `<@${lobby.hostId}>`, inline: true },
      { name: 'Party Code / Link', value: `\`${lobby.code}\``, inline: true },
      { name: 'Track / Location', value: lobby.track || 'Open / Vote', inline: true },
      ...(lobby.notes ? [{ name: 'Notes', value: lobby.notes, inline: false }] : []),
      { name: `Grid RSVP (${lobby.rsvps.size})`, value: driverList, inline: false },
    )
    .setTimestamp(lobby.createdAt);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`og_rsvp:${lobby.id}`)
      .setLabel(`Join / Leave Grid (${lobby.rsvps.size})`)
      .setEmoji('🏎️')
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row] };
}

async function handleLobby(interaction) {
  const mode = interaction.options.getString('mode', true);
  const code = interaction.options.getString('code', true);
  const track = interaction.options.getString('track') || 'Open';
  const notes = interaction.options.getString('notes') || '';

  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const lobby = {
    id,
    hostId: interaction.user.id,
    mode,
    code,
    track,
    notes,
    rsvps: new Set([interaction.user.id]),
    createdAt: Date.now(),
  };
  activeLobbies.set(id, lobby);

  const lfgRole = findRoleByKey(interaction.guild, 'ping_lfg');
  const content = lfgRole ? `${lfgRole} New session open!` : undefined;
  await interaction.reply({ content, ...buildLobbyMessage(lobby) });
}

async function handleReport(interaction) {
  const driver = interaction.options.getString('driver', true);
  const incident = interaction.options.getString('incident', true);
  const replay = interaction.options.getString('replay') || 'Not provided';

  const reportEmbed = new EmbedBuilder()
    .setTitle('⚖️ Steward Incident Report')
    .setColor(0xef4444)
    .addFields(
      { name: 'Reporter', value: `<@${interaction.user.id}> (${interaction.user.tag})`, inline: true },
      { name: 'Reported Driver', value: `\`${driver}\``, inline: true },
      { name: 'Incident Summary', value: incident, inline: false },
      { name: 'Replay / Clip', value: replay, inline: false },
    )
    .setFooter({ text: 'Reminder: Also submit in-game Restorative Protests for automatic DR/SR refunds.' })
    .setTimestamp();

  const stewardCh = findTextChannel(interaction.guild, 'steward-reports');
  const stewardsRole = findRoleByKey(interaction.guild, 'stewards');
  if (stewardCh) {
    await stewardCh.send({
      content: stewardsRole ? `${stewardsRole} New incident report filed:` : undefined,
      embeds: [reportEmbed],
    });
  }
  await logToModChannel(interaction.guild, reportEmbed);

  await interaction.reply({
    ephemeral: true,
    content: stewardCh
      ? `✅ Your steward report against **${driver}** has been filed in ${stewardCh}.`
      : `✅ Your steward report against **${driver}** has been logged for staff review.`,
  });
}

function buildPollMessage(poll) {
  const total = [...poll.votes.values()].length;
  const lines = poll.options.map((opt, idx) => {
    const count = [...poll.votes.values()].filter((v) => v === idx).length;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    const filled = Math.round(pct / 10);
    const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
    return `**${idx + 1}. ${opt}**\n\`${bar}\` ${count} vote${count === 1 ? '' : 's'} (${pct}%)`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`🗳️ ${poll.question}`)
    .setColor(0xfbbf24)
    .setDescription(lines.join('\n\n'))
    .setFooter({ text: `Created by ${poll.authorTag} · Total votes: ${total}` })
    .setTimestamp(poll.createdAt);

  const row = new ActionRowBuilder().addComponents(
    poll.options.map((opt, idx) =>
      new ButtonBuilder()
        .setCustomId(`og_poll:${poll.id}:${idx}`)
        .setLabel(`${idx + 1}. ${opt.slice(0, 60)}`)
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components: [row] };
}

async function handlePoll(interaction) {
  const question = interaction.options.getString('question', true);
  const rawOptions = interaction.options.getString('options', true);
  const options = rawOptions.split('|').map((s) => s.trim()).filter(Boolean).slice(0, 5);
  if (options.length < 2) {
    await interaction.reply({ ephemeral: true, content: 'Please provide at least 2 options separated by `|` (e.g. `Tokyo | Monza | Spa`).' });
    return;
  }
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const poll = {
    id,
    question,
    options,
    votes: new Map(),
    authorTag: interaction.user.tag,
    createdAt: Date.now(),
  };
  activePolls.set(id, poll);
  await interaction.reply(buildPollMessage(poll));
}

async function handleLicense(interaction) {
  const tier = interaction.options.getString('tier', true);
  const targetKey = LICENSE_ROLES[tier];
  const targetRole = findRoleByKey(interaction.guild, targetKey);
  if (!targetRole) {
    await interaction.reply({ ephemeral: true, content: 'License roles are not provisioned yet — ask an admin to run `npm run setup`.' });
    return;
  }

  const member = interaction.member;
  const allLicIds = Object.values(LICENSE_ROLES)
    .map((k) => findRoleByKey(interaction.guild, k)?.id)
    .filter(Boolean);

  for (const rid of allLicIds) {
    if (rid !== targetRole.id && member.roles.cache.has(rid)) {
      await member.roles.remove(rid).catch(() => {});
    }
  }
  await member.roles.add(targetRole);
  await interaction.reply({ ephemeral: true, content: `🪪 Updated your Open Grid license badge to **${targetRole.name}**!` });
}

async function handleLinks(interaction) {
  const embed = new EmbedBuilder()
    .setTitle('🔗 Official Open Grid Links')
    .setColor(0x5865f2)
    .addFields(
      { name: 'Discord Invite', value: OPEN_GRID_LINKS.invite, inline: false },
      { name: 'GitHub Source', value: OPEN_GRID_LINKS.github, inline: false },
      { name: 'Cloud Network API', value: `${CLOUD_API}/v1`, inline: false },
      { name: 'Patreon (Optional Supporter Role)', value: OPEN_GRID_LINKS.patreon, inline: false },
    );
  await interaction.reply({ embeds: [embed] });
}

async function handleMod(interaction) {
  const sub = interaction.options.getSubcommand();
  const perms = interaction.memberPermissions;
  if (!perms?.has(PermissionFlagsBits.ModerateMembers) && !perms?.has(PermissionFlagsBits.ManageMessages)) {
    await interaction.reply({ ephemeral: true, content: 'You need Steward / Moderator permissions to use `/mod`.' });
    return;
  }

  if (sub === 'timeout') {
    const targetUser = interaction.options.getUser('user', true);
    const minutes = interaction.options.getInteger('minutes', true);
    const reason = interaction.options.getString('reason') || 'No reason provided';
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) return interaction.reply({ ephemeral: true, content: 'Could not find that member.' });
    await member.timeout(minutes * 60 * 1000, `${reason} (by ${interaction.user.tag})`);
    await interaction.reply({ ephemeral: true, content: `⏳ Timed out **${targetUser.tag}** for ${minutes} min.` });
    await logToModChannel(
      interaction.guild,
      new EmbedBuilder()
        .setTitle('⏳ Member Timed Out')
        .setColor(0xf59e0b)
        .addFields(
          { name: 'Member', value: `<@${targetUser.id}> (${targetUser.tag})`, inline: true },
          { name: 'Moderator', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'Duration', value: `${minutes} minutes`, inline: true },
          { name: 'Reason', value: reason },
        )
        .setTimestamp(),
    );
  } else if (sub === 'kick') {
    const targetUser = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') || 'No reason provided';
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) return interaction.reply({ ephemeral: true, content: 'Could not find that member.' });
    await member.kick(`${reason} (by ${interaction.user.tag})`);
    await interaction.reply({ ephemeral: true, content: `👢 Kicked **${targetUser.tag}**.` });
    await logToModChannel(
      interaction.guild,
      new EmbedBuilder()
        .setTitle('👢 Member Kicked')
        .setColor(0xef4444)
        .addFields(
          { name: 'Member', value: `${targetUser.tag} (${targetUser.id})`, inline: true },
          { name: 'Moderator', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'Reason', value: reason },
        )
        .setTimestamp(),
    );
  } else if (sub === 'clear') {
    const count = interaction.options.getInteger('count', true);
    const deleted = await interaction.channel.bulkDelete(count, true);
    await interaction.reply({ ephemeral: true, content: `🧹 Cleared **${deleted.size}** recent messages.` });
    await logToModChannel(
      interaction.guild,
      new EmbedBuilder()
        .setTitle('🧹 Messages Cleared')
        .setColor(0x64748b)
        .addFields(
          { name: 'Channel', value: `<#${interaction.channelId}>`, inline: true },
          { name: 'Count', value: String(deleted.size), inline: true },
          { name: 'Moderator', value: `<@${interaction.user.id}>`, inline: true },
        )
        .setTimestamp(),
    );
  }
}

// ---- Button Handlers ----

async function handleButton(interaction) {
  const id = interaction.customId;

  if (id === 'og_verify') {
    const verifiedRole = findRoleByKey(interaction.guild, 'verified');
    const rookieRole = findRoleByKey(interaction.guild, 'lic_r');
    const member = interaction.member;
    if (verifiedRole && !member.roles.cache.has(verifiedRole.id)) {
      await member.roles.add(verifiedRole);
    }
    const hasAnyLicense = Object.values(LICENSE_ROLES).some((k) => {
      const r = findRoleByKey(interaction.guild, k);
      return r && member.roles.cache.has(r.id);
    });
    if (rookieRole && !hasAnyLicense) {
      await member.roles.add(rookieRole);
    }
    await interaction.reply({
      ephemeral: true,
      content: '✅ You are now a **Verified Driver**! Head to **#roles-and-links** to opt into race pings, or type `/splits` to check the next grid.',
    });
    return;
  }

  if (id.startsWith('og_role:')) {
    const roleKey = id.slice('og_role:'.length);
    const role = findRoleByKey(interaction.guild, roleKey);
    if (!role) {
      await interaction.reply({ ephemeral: true, content: 'That role no longer exists on this server.' });
      return;
    }
    const member = interaction.member;
    if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role);
      await interaction.reply({ ephemeral: true, content: `🔕 Removed **${role.name}**.` });
    } else {
      await member.roles.add(role);
      await interaction.reply({ ephemeral: true, content: `🔔 Added **${role.name}**!` });
    }
    return;
  }

  if (id.startsWith('og_rsvp:')) {
    const lobbyId = id.slice('og_rsvp:'.length);
    const lobby = activeLobbies.get(lobbyId);
    if (!lobby) {
      await interaction.reply({ ephemeral: true, content: 'This lobby session has expired.' });
      return;
    }
    if (lobby.rsvps.has(interaction.user.id)) lobby.rsvps.delete(interaction.user.id);
    else lobby.rsvps.add(interaction.user.id);
    await interaction.update(buildLobbyMessage(lobby));
    return;
  }

  if (id.startsWith('og_poll:')) {
    const [, pollId, idxStr] = id.split(':');
    const poll = activePolls.get(pollId);
    const idx = Number(idxStr);
    if (!poll || !Number.isInteger(idx) || idx < 0 || idx >= poll.options.length) {
      await interaction.reply({ ephemeral: true, content: 'This poll is no longer active.' });
      return;
    }
    poll.votes.set(interaction.user.id, idx);
    await interaction.update(buildPollMessage(poll));
  }
}

// ---- Optional Scheduled SOF Split Announcer ----

async function pollUpcomingSplits(client) {
  try {
    const guild = await client.guilds.fetch(GUILD_ID);
    const ch = findTextChannel(guild, 'sof-splits-schedule');
    if (!ch) return;
    const { data } = await fetchCloudJson('/v1/schedule');
    const now = Date.now();
    const splitsRole = findRoleByKey(guild, 'ping_splits');

    for (const ev of data?.events || []) {
      const msUntil = (ev.startsAt || 0) - now;
      if (msUntil > 0 && msUntil <= 10 * 60 * 1000 && !announcedSplitKeys.has(ev.eventKey)) {
        announcedSplitKeys.add(ev.eventKey);
        const startUnix = Math.floor(ev.startsAt / 1000);
        const embed = new EmbedBuilder()
          .setTitle(`🚦 Grid Forming Soon: ${ev.title}`)
          .setColor(0x3b82f6)
          .setDescription(`Lights out <t:${startUnix}:R> on \`${ev.route}\` (${ev.laps} laps · Class ${ev.minLicense}+). Register in-game now!`);
        await ch.send({
          content: splitsRole ? `${splitsRole}` : undefined,
          embeds: [embed],
        });
      }
    }
  } catch (err) {
    console.warn('[splits-poller]', err.message);
  }
}

// ---- Boot ----

function startBot() {
  if (!TOKEN) {
    console.error('Error: DISCORD_BOT_TOKEN is required. Copy .env.example to .env and set your token.');
    process.exit(1);
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
    ],
  });

  client.once('ready', () => {
    console.log(`🏁 Open Grid Community Bot online as ${client.user.tag} (Cloud API: ${CLOUD_API})`);
    client.user.setActivity('Open Grid · /splits', { type: 0 });
    if (ANNOUNCE_SPLITS) {
      setInterval(() => void pollUpcomingSplits(client), 60_000);
      void pollUpcomingSplits(client);
    }
  });

  client.on('guildMemberAdd', async (member) => {
    if (member.guild.id !== GUILD_ID) return;
    const general = findTextChannel(member.guild, 'general');
    const welcome = findTextChannel(member.guild, 'welcome');
    if (general) {
      await general.send(
        `🏁 Welcome to the Open Grid paddock, ${member}! Check ${welcome ?? '#welcome'} to verify your driver badge and try \`/splits\` or \`/radio\`.`,
      ).catch(() => {});
    }
    await logToModChannel(
      member.guild,
      new EmbedBuilder()
        .setTitle('➕ Driver Joined')
        .setColor(0x22c55e)
        .setDescription(`${member} (${member.user.tag}) · Member #${member.guild.memberCount}`)
        .setTimestamp(),
    );
  });

  client.on('guildMemberRemove', async (member) => {
    if (member.guild.id !== GUILD_ID) return;
    await logToModChannel(
      member.guild,
      new EmbedBuilder()
        .setTitle('➖ Driver Left')
        .setColor(0x94a3b8)
        .setDescription(`${member.user?.tag ?? member.id}`)
        .setTimestamp(),
    );
  });

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.isButton()) {
        await handleButton(interaction);
        return;
      }
      if (!interaction.isChatInputCommand()) return;
      switch (interaction.commandName) {
        case 'status': return await handleStatus(interaction);
        case 'splits': return await handleSplits(interaction);
        case 'leaderboard': return await handleLeaderboard(interaction);
        case 'championship': return await handleChampionship(interaction);
        case 'leagues': return await handleLeagues(interaction);
        case 'radio': return await handleRadio(interaction);
        case 'lobby': return await handleLobby(interaction);
        case 'report': return await handleReport(interaction);
        case 'poll': return await handlePoll(interaction);
        case 'license': return await handleLicense(interaction);
        case 'links': return await handleLinks(interaction);
        case 'mod': return await handleMod(interaction);
      }
    } catch (err) {
      console.error('[interaction error]', err);
      const msg = `⚠️ Something went wrong: ${err.message}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ ephemeral: true, content: msg }).catch(() => {});
      } else {
        await interaction.reply({ ephemeral: true, content: msg }).catch(() => {});
      }
    }
  });

  process.on('SIGINT', () => { client.destroy(); process.exit(0); });
  process.on('SIGTERM', () => { client.destroy(); process.exit(0); });

  client.login(TOKEN);
}

const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isDirectRun) {
  startBot();
}
