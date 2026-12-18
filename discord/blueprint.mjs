// Open Grid Community Discord Blueprint
// Single source of truth for roles, categories, channels, permissions, AutoMod,
// and pinned community panels for https://discord.gg/RhKdTvAdf.

export const OPEN_GRID_LINKS = {
  invite: 'https://discord.gg/RhKdTvAdf',
  guildId: '1575169206687760457',
  cloudApi: 'https://opengrid.opengrid-racing.workers.dev',
  patreon: 'https://www.patreon.com/Open_Grid',
  github: 'https://github.com/Konstantinos-Chatzistavrou/Open-Grid',
};

// Discord Permission Bitflags (BigInt strings for REST API v10)
export const PERM = {
  KICK_MEMBERS: 1n << 1n,
  BAN_MEMBERS: 1n << 2n,
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  ADD_REACTIONS: 1n << 6n,
  VIEW_AUDIT_LOG: 1n << 7n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MUTE_MEMBERS: 1n << 22n,
  DEAFEN_MEMBERS: 1n << 23n,
  MOVE_MEMBERS: 1n << 24n,
  CHANGE_NICKNAME: 1n << 26n,
  MANAGE_NICKNAMES: 1n << 27n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  MODERATE_MEMBERS: 1n << 40n,
};

export const bits = (...flags) => flags.reduce((acc, f) => acc | f, 0n).toString();

// Discord Channel Types
export const CHANNEL_TYPE = {
  GUILD_TEXT: 0,
  GUILD_VOICE: 2,
  GUILD_CATEGORY: 4,
  GUILD_ANNOUNCEMENT: 5,
};

// Roles ordered from highest authority to opt-in ping roles.
export const ROLES = [
  {
    key: 'founder',
    name: 'Founder / Maintainer',
    color: 0xff3b30,
    hoist: true,
    mentionable: false,
    permissions: bits(PERM.ADMINISTRATOR),
  },
  {
    key: 'stewards',
    name: 'Stewards & Mods',
    color: 0xf59e0b,
    hoist: true,
    mentionable: true,
    permissions: bits(
      PERM.KICK_MEMBERS,
      PERM.BAN_MEMBERS,
      PERM.MODERATE_MEMBERS,
      PERM.MANAGE_MESSAGES,
      PERM.MANAGE_THREADS,
      PERM.MANAGE_NICKNAMES,
      PERM.MUTE_MEMBERS,
      PERM.MOVE_MEMBERS,
      PERM.VIEW_AUDIT_LOG,
      PERM.VIEW_CHANNEL,
      PERM.SEND_MESSAGES,
      PERM.READ_MESSAGE_HISTORY,
      PERM.CONNECT,
      PERM.SPEAK,
    ),
  },
  {
    key: 'supporter',
    name: 'Patreon Supporter',
    color: 0xfbbf24,
    hoist: true,
    mentionable: false,
    permissions: '0',
  },
  {
    key: 'creator',
    name: 'Content Creator',
    color: 0xa855f7,
    hoist: true,
    mentionable: false,
    permissions: '0',
  },
  {
    key: 'modder',
    name: 'Modder / Track Builder',
    color: 0x10b981,
    hoist: false,
    mentionable: false,
    permissions: '0',
  },
  // Open Grid Official License Ladder (R -> PRO)
  { key: 'lic_pro', name: 'PRO License', color: 0xfacc15, hoist: false, mentionable: false, permissions: '0' },
  { key: 'lic_a', name: 'A License', color: 0x38bdf8, hoist: false, mentionable: false, permissions: '0' },
  { key: 'lic_b', name: 'B License', color: 0x22c55e, hoist: false, mentionable: false, permissions: '0' },
  { key: 'lic_c', name: 'C License', color: 0xf97316, hoist: false, mentionable: false, permissions: '0' },
  { key: 'lic_d', name: 'D License', color: 0xef4444, hoist: false, mentionable: false, permissions: '0' },
  { key: 'lic_r', name: 'Rookie License', color: 0x94a3b8, hoist: false, mentionable: false, permissions: '0' },
  {
    key: 'verified',
    name: 'Verified Driver',
    color: 0x60a5fa,
    hoist: false,
    mentionable: false,
    permissions: bits(
      PERM.VIEW_CHANNEL,
      PERM.SEND_MESSAGES,
      PERM.EMBED_LINKS,
      PERM.ATTACH_FILES,
      PERM.ADD_REACTIONS,
      PERM.READ_MESSAGE_HISTORY,
      PERM.CREATE_PUBLIC_THREADS,
      PERM.SEND_MESSAGES_IN_THREADS,
      PERM.CONNECT,
      PERM.SPEAK,
      PERM.CHANGE_NICKNAME,
    ),
  },
  // Self-assignable opt-in ping roles
  { key: 'ping_splits', name: 'Race Splits Ping', color: 0x3b82f6, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '🏎️' },
  { key: 'ping_meets', name: 'Car Meets & Cruise', color: 0xec4899, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '🚘' },
  { key: 'ping_hotlaps', name: 'Hotlap Challenges', color: 0x14b8a6, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '⏱️' },
  { key: 'ping_lfg', name: 'LFG / P2P Lobbies', color: 0x8b5cf6, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '🏁' },
  { key: 'ping_dev', name: 'Dev Updates', color: 0x64748b, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '🛠️' },
  { key: 'ping_modding', name: 'Modding & Liveries', color: 0x84cc16, hoist: false, mentionable: true, permissions: '0', optIn: true, emoji: '🎨' },
];

export const LICENSE_ROLES = {
  R: 'lic_r',
  D: 'lic_d',
  C: 'lic_c',
  B: 'lic_b',
  A: 'lic_a',
  PRO: 'lic_pro',
};

// Channel access presets resolved into Discord permission_overwrites during setup
// - 'readonly'  : @everyone can view + read history + react, cannot send; Staff can send
// - 'community' : @everyone can view + chat (standard public channel)
// - 'supporter' : hidden from @everyone; Patreon Supporter + Staff can view + chat
// - 'staff'     : hidden from @everyone; Stewards & Mods + Founder only
export const CATEGORIES = [
  {
    name: '🏁 START HERE',
    channels: [
      {
        name: 'welcome',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'readonly',
        topic: 'Welcome to Open Grid! Verify to unlock your driver badge and jump on track.',
      },
      {
        name: 'rules',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'readonly',
        topic: 'Community code of conduct, clean racing etiquette, and 0x Victim Shield stewarding policy.',
      },
      {
        name: 'announcements',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'readonly',
        topic: 'Official Open Grid releases, major feature launches, and community events.',
      },
      {
        name: 'dev-updates',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'readonly',
        topic: 'Automated GitHub commits, changelog notes, and engine build updates.',
      },
      {
        name: 'roles-and-links',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'readonly',
        topic: 'Pick your opt-in race ping roles and grab official Open Grid links.',
      },
    ],
  },
  {
    name: '💬 COMMUNITY',
    channels: [
      {
        name: 'general',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Main paddock chat for everything Open Grid.',
      },
      {
        name: 'car-meets-and-garages',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Show off your walkable garage builds, custom setups, and friend meetups.',
      },
      {
        name: 'livery-and-media',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Share screenshots, race replays, drift clips, cop chases, and custom liveries.',
      },
      {
        name: 'radio-and-music',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Discuss Open Grid copyright-free radio stations and submit original CC0 music ideas.',
      },
      {
        name: 'off-topic',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Real-world motorsport, sim hardware, and non-Open-Grid chat.',
      },
    ],
  },
  {
    name: '🏎️ RACING & ONLINE',
    channels: [
      {
        name: 'lfg-and-lobbies',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Use /lobby to post P2P party codes, street cruises, cop chases, and car meets with live RSVP.',
      },
      {
        name: 'sof-splits-schedule',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Scheduled Community SOF Splits (Rookie Sprint, GT3, Hypercar Pro, Endurance). Use /splits.',
      },
      {
        name: 'hotlap-leaderboards',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Verified Global Hotlap Leaderboards and time-attack battles. Use /leaderboard.',
      },
      {
        name: 'championships-and-teams',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Seasonal Championships (best 8 of 12), Endurance Teams, and Hosted Private Leagues. Use /championship or /leagues.',
      },
      {
        name: 'steward-reports',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Submit incident reports and replay links with /report for restorative DR/SR review.',
      },
    ],
  },
  {
    name: '⭐ SUPPORTERS',
    channels: [
      {
        name: 'supporter-lounge',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'supporter',
        topic: 'Thank you for supporting Open Grid on Patreon! Hang out and preview upcoming work.',
      },
      {
        name: 'supporter-polls',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'supporter',
        topic: 'Supporter voting on upcoming cars, tracks, features, and community events.',
      },
    ],
  },
  {
    name: '🛠️ DEVELOPMENT & SUPPORT',
    channels: [
      {
        name: 'help-and-setup',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'WebGPU, wheels/controllers, cloud login, P2P lobbies, and troubleshooting.',
      },
      {
        name: 'bug-reports',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Report reproducible bugs with browser/OS, GPU, steps to reproduce, and console logs.',
      },
      {
        name: 'feature-suggestions',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Pitch cars, cities, physics tweaks, radio stations, and quality-of-life ideas.',
      },
      {
        name: 'modding-and-tracks',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Custom cars, .tir tyre models, track builds, and UE5 modding tools.',
      },
      {
        name: 'open-source-dev',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'community',
        topic: 'Contributors discussing PRs, physics engine, shaders, and Cloudflare Worker backend.',
      },
    ],
  },
  {
    name: '🎙️ VOICE & PADDOCK',
    channels: [
      { name: 'Paddock Lounge', type: CHANNEL_TYPE.GUILD_VOICE, access: 'community' },
      { name: 'Split Lobby 1', type: CHANNEL_TYPE.GUILD_VOICE, access: 'community' },
      { name: 'Split Lobby 2', type: CHANNEL_TYPE.GUILD_VOICE, access: 'community' },
      { name: 'Street Cruise & Cop Chase', type: CHANNEL_TYPE.GUILD_VOICE, access: 'community' },
      { name: 'Garage Hangout', type: CHANNEL_TYPE.GUILD_VOICE, access: 'community' },
    ],
  },
  {
    name: '🛡️ STAFF',
    channels: [
      {
        name: 'staff-chat',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'staff',
        topic: 'Private coordination for Maintainers and Stewards.',
      },
      {
        name: 'mod-logs',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'staff',
        topic: 'Automated audit log for joins, leaves, moderation actions, and steward filings.',
      },
      {
        name: 'server-alerts',
        type: CHANNEL_TYPE.GUILD_TEXT,
        access: 'staff',
        topic: 'Discord AutoMod alerts and cloud health notifications.',
      },
    ],
  },
];

// Official copyright-free in-game stations from web/src/musicRadio.ts
export const RADIO_STATIONS_INFO = [
  { freq: '98.4 FM', name: 'PHONK FM', genre: 'Drift Phonk · 808', tracks: ['Midnight Cowbell', 'Touge Ghost', 'Asphalt Drift'] },
  { freq: '104.7 FM', name: 'OUTRUN SYNTH', genre: 'Tokyo Night Synthwave', tracks: ['Neon Expressway', 'Wangan Horizon', 'Rain on Shinjuku'] },
  { freq: '101.9 FM', name: 'PURSUIT DNB', genre: 'High-Speed Drum & Bass', tracks: ['Redline Interceptor', 'Code Three', 'No Roadblock Holds'] },
  { freq: '94.2 FM', name: 'EURO TECHNO', genre: 'Autobahn Warehouse Techno', tracks: ['Autobahn Pulse', 'Black Tarmac', 'Apex Velocity'] },
  { freq: '88.9 FM', name: 'GARAGE LO-FI', genre: '3AM Wrenching & Cruise', tracks: ['3AM Turntable', 'Rainy Pit Lane', 'After Hours Build'] },
];

// Native Discord AutoMod rules (zero third-party cost)
export function buildAutoModRules(staffRoleIds, alertChannelId) {
  const exemptRoles = staffRoleIds.filter(Boolean);
  const actions = [{ type: 1 }]; // BLOCK_MESSAGE
  if (alertChannelId) {
    actions.push({ type: 2, metadata: { channel_id: alertChannelId } }); // SEND_ALERT_MESSAGE
  }

  return [
    {
      name: 'Open Grid — Anti-Spam Guard',
      event_type: 1,
      trigger_type: 3, // SPAM
      trigger_metadata: {},
      actions,
      enabled: true,
      exempt_roles: exemptRoles,
      exempt_channels: [],
    },
    {
      name: 'Open Grid — Mention Spam Limit',
      event_type: 1,
      trigger_type: 5, // MENTION_SPAM
      trigger_metadata: { mention_total_limit: 5, mention_raid_protection_enabled: true },
      actions,
      enabled: true,
      exempt_roles: exemptRoles,
      exempt_channels: [],
    },
    {
      name: 'Open Grid — Scam & Unsolicited Invite Filter',
      event_type: 1,
      trigger_type: 1, // KEYWORD
      trigger_metadata: {
        keyword_filter: ['*free nitro*', '*steam gift*nitro*', '*crypto airdrop*', '*discord.gg/*', '*discord.com/invite/*'],
        allow_list: ['*discord.gg/RhKdTvAdf*'],
      },
      actions,
      enabled: true,
      exempt_roles: exemptRoles,
      exempt_channels: [],
    },
  ];
}

// Initial pinned community embeds & interactive buttons
export function buildWelcomePayload() {
  return {
    embeds: [
      {
        title: '🏁 Welcome to the Official Open Grid Community!',
        color: 0x07ffcd,
        description: [
          '**Open Grid** is a 100% free, open-source, ad-free browser & desktop motorsport sim with real physics, walkable garages, cop chases, copyright-free radio, Glicko-2 DR / Fault-Aware SR (`0x Victim Shield`), scheduled SOF splits, seasonal championships, and private P2P lobbies.',
          '',
          '### Get Started in 30 Seconds',
          '1. Read **#rules** for clean racing etiquette and stewarding.',
          '2. Click **✅ Verify Driver** below to unlock your `Verified Driver` badge.',
          '3. Head to **#roles-and-links** to opt into race split pings, car meets, or dev updates.',
          '4. Use `/splits`, `/leaderboard`, `/championship`, `/lobby`, or `/radio` anywhere!',
        ].join('\n'),
        fields: [
          { name: '🌐 Cloud Network', value: `[Live API Status](${OPEN_GRID_LINKS.cloudApi}/v1)`, inline: true },
          { name: '💻 Open Source', value: `[GitHub Repo](${OPEN_GRID_LINKS.github})`, inline: true },
          { name: '⭐ Optional Support', value: `[Patreon (Supporter Role + Vote)](${OPEN_GRID_LINKS.patreon})`, inline: true },
        ],
        footer: { text: 'Open Grid — 100% Free & Ad-Free for Every Driver' },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 3, // SUCCESS (Green)
            label: 'Verify Driver',
            emoji: { name: '✅' },
            custom_id: 'og_verify',
          },
          {
            type: 2,
            style: 5, // LINK
            label: 'GitHub',
            url: OPEN_GRID_LINKS.github,
          },
          {
            type: 2,
            style: 5, // LINK
            label: 'Patreon',
            url: OPEN_GRID_LINKS.patreon,
          },
        ],
      },
    ],
  };
}

export function buildRulesPayload() {
  return {
    embeds: [
      {
        title: '📜 Open Grid Community & Racing Rules',
        color: 0xf59e0b,
        description: 'Follow these guidelines on track and in chat so everyone enjoys clean, competitive racing.',
        fields: [
          {
            name: '1. Respect Every Driver',
            value: 'No harassment, hate speech, slurs, doxxing, or personal attacks. Friendly racing rivalry is welcome; toxicity is not.',
          },
          {
            name: '2. Race Clean — Zero Intentional Wrecking',
            value: 'Leave racing room, rejoin safely off the racing line, and avoid divebombs. Habitual wreckers face Bad-Sport quarantine and server bans.',
          },
          {
            name: '3. Restorative Protests & 0x Victim Shield',
            value: 'If someone intentionally ruins your race, stay calm and file a report using `/report` in **#steward-reports** with a clip or replay link. Upheld protests restore lost DR/SR.',
          },
          {
            name: '4. No Cheating, Speedhacking, or Exploits',
            value: 'All ranked replays are checked by `opengrid_replay_verifier`. Report bugs responsibly in **#bug-reports** instead of abusing them.',
          },
          {
            name: '5. Keep Channels On-Topic & Spam-Free',
            value: 'No unsolicited ads, scam links, self-promo spam, or NSFW content. Use **#lfg-and-lobbies** for party codes and **#livery-and-media** for clips.',
          },
          {
            name: '6. Free Forever Policy',
            value: 'Never pay anyone for Open Grid access, cars, or mods. Open Grid is 100% free and open source; optional Patreon support only grants the Discord Supporter role & roadmap vote.',
          },
        ],
        footer: { text: 'By participating in this server you agree to Discord ToS and these rules.' },
      },
    ],
  };
}

export function buildRolePickerPayload() {
  const optInRoles = ROLES.filter((r) => r.optIn);
  const rows = [];
  for (let i = 0; i < optInRoles.length; i += 3) {
    rows.push({
      type: 1,
      components: optInRoles.slice(i, i + 3).map((r) => ({
        type: 2,
        style: 2, // SECONDARY
        label: r.name,
        emoji: { name: r.emoji },
        custom_id: `og_role:${r.key}`,
      })),
    });
  }

  return {
    embeds: [
      {
        title: '🎛️ Pick Your Open Grid Notification Roles',
        color: 0x5865f2,
        description: [
          'Click any button below to toggle your opt-in ping roles:',
          ...optInRoles.map((r) => `• ${r.emoji} **${r.name}**`),
          '',
          '**License Roles (`R → PRO`):** Run `/license <tier>` in any channel to display your current Open Grid License class!',
          `**Patreon Supporters:** Link Discord on [Patreon](${OPEN_GRID_LINKS.patreon}) to receive the **Patreon Supporter** role and access **#supporter-polls**.`,
        ].join('\n'),
        footer: { text: 'Click a button again anytime to remove the role.' },
      },
    ],
    components: rows,
  };
}
