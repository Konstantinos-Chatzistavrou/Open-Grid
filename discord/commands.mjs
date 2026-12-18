// Open Grid Discord Slash Command Definitions (REST API v10)
// Shared by setup.mjs (command registration) and bot.mjs (runtime handlers).

export const OPTION_TYPE = {
  SUB_COMMAND: 1,
  STRING: 3,
  INTEGER: 4,
  USER: 6,
};

export const SLASH_COMMANDS = [
  {
    name: 'status',
    description: 'Check live Open Grid Cloud API health, active season, and OAuth status',
  },
  {
    name: 'splits',
    description: 'Show upcoming Official Scheduled Community SOF Splits and countdowns',
  },
  {
    name: 'leaderboard',
    description: 'View verified Open Grid Global Hotlap Leaderboard times',
    options: [
      {
        name: 'track',
        description: 'Track/city code (default: nyc)',
        type: OPTION_TYPE.STRING,
        required: false,
      },
      {
        name: 'weather',
        description: 'Weather condition',
        type: OPTION_TYPE.STRING,
        required: false,
        choices: [
          { name: 'Dry', value: 'dry' },
          { name: 'Rain', value: 'rain' },
          { name: 'Night', value: 'night' },
        ],
      },
      {
        name: 'car',
        description: 'Optional car ID filter',
        type: OPTION_TYPE.STRING,
        required: false,
      },
    ],
  },
  {
    name: 'championship',
    description: 'View current Seasonal Championship standings',
    options: [
      {
        name: 'series',
        description: 'Official series to view',
        type: OPTION_TYPE.STRING,
        required: false,
        choices: [
          { name: 'Rookie GT Sprint', value: 'rookie_sprint' },
          { name: 'GT3 Championship', value: 'gt3_championship' },
          { name: 'Hypercar Pro', value: 'hypercar_pro' },
          { name: 'Endurance Special', value: 'endurance_special' },
        ],
      },
    ],
  },
  {
    name: 'leagues',
    description: 'Browse active Hosted Private Leagues on Open Grid',
  },
  {
    name: 'radio',
    description: 'List all 5 copyright-free Open Grid in-game radio stations and tracks',
  },
  {
    name: 'lobby',
    description: 'Post a P2P Lobby, Car Meet, or Cop Chase invite card with live RSVP button',
    options: [
      {
        name: 'mode',
        description: 'Session type',
        type: OPTION_TYPE.STRING,
        required: true,
        choices: [
          { name: 'P2P Race Lobby', value: 'P2P Race Lobby' },
          { name: 'Street Cruise & Cop Chase', value: 'Street Cruise & Cop Chase' },
          { name: 'Garage Car Meet', value: 'Garage Car Meet' },
          { name: 'Drift / Touge Session', value: 'Drift / Touge Session' },
          { name: 'Endurance Practice', value: 'Endurance Practice' },
        ],
      },
      {
        name: 'code',
        description: 'Party code or invite link',
        type: OPTION_TYPE.STRING,
        required: true,
      },
      {
        name: 'track',
        description: 'City or track (e.g. NYC, Tokyo, Garage)',
        type: OPTION_TYPE.STRING,
        required: false,
      },
      {
        name: 'notes',
        description: 'Car class, rules, or extra info',
        type: OPTION_TYPE.STRING,
        required: false,
      },
    ],
  },
  {
    name: 'report',
    description: 'Submit a structured Steward Incident Report for review',
    options: [
      {
        name: 'driver',
        description: 'Offending driver username',
        type: OPTION_TYPE.STRING,
        required: true,
      },
      {
        name: 'incident',
        description: 'What happened (lap/corner/event)',
        type: OPTION_TYPE.STRING,
        required: true,
      },
      {
        name: 'replay',
        description: 'Optional replay ID or video clip URL',
        type: OPTION_TYPE.STRING,
        required: false,
      },
    ],
  },
  {
    name: 'poll',
    description: 'Create an interactive button voting poll for the community or supporters',
    options: [
      {
        name: 'question',
        description: 'Poll question',
        type: OPTION_TYPE.STRING,
        required: true,
      },
      {
        name: 'options',
        description: '2 to 5 choices separated by | (e.g. Tokyo | Nurburgring | Monza)',
        type: OPTION_TYPE.STRING,
        required: true,
      },
    ],
  },
  {
    name: 'license',
    description: 'Set your Open Grid License Class badge role (R, D, C, B, A)',
    options: [
      {
        name: 'tier',
        description: 'Your current Open Grid license class',
        type: OPTION_TYPE.STRING,
        required: true,
        choices: [
          { name: 'Rookie (R)', value: 'R' },
          { name: 'Class D', value: 'D' },
          { name: 'Class C', value: 'C' },
          { name: 'Class B', value: 'B' },
          { name: 'Class A', value: 'A' },
        ],
      },
    ],
  },
  {
    name: 'links',
    description: 'Get official Open Grid links (Cloud API, GitHub, Patreon, Discord invite)',
  },
  {
    name: 'mod',
    description: 'Steward & Moderator actions (requires Moderate/Kick/Manage Messages perms)',
    default_member_permissions: String((1n << 40n) | (1n << 13n)),
    options: [
      {
        name: 'timeout',
        description: 'Timeout a member for a number of minutes',
        type: OPTION_TYPE.SUB_COMMAND,
        options: [
          { name: 'user', description: 'Member to timeout', type: OPTION_TYPE.USER, required: true },
          { name: 'minutes', description: 'Duration in minutes (1–1440)', type: OPTION_TYPE.INTEGER, required: true, min_value: 1, max_value: 1440 },
          { name: 'reason', description: 'Reason for timeout', type: OPTION_TYPE.STRING, required: false },
        ],
      },
      {
        name: 'kick',
        description: 'Kick a member from the server',
        type: OPTION_TYPE.SUB_COMMAND,
        options: [
          { name: 'user', description: 'Member to kick', type: OPTION_TYPE.USER, required: true },
          { name: 'reason', description: 'Reason for kick', type: OPTION_TYPE.STRING, required: false },
        ],
      },
      {
        name: 'clear',
        description: 'Bulk delete recent messages in the current channel (1–50)',
        type: OPTION_TYPE.SUB_COMMAND,
        options: [
          { name: 'count', description: 'Number of messages (1–50)', type: OPTION_TYPE.INTEGER, required: true, min_value: 1, max_value: 50 },
        ],
      },
    ],
  },
];
