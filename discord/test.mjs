#!/usr/bin/env node
// Automated verification for Open Grid Discord blueprint, slash commands,
// permission overwrites, AutoMod payloads, and helper formatting.

import assert from 'node:assert/strict';
import {
  CATEGORIES,
  CHANNEL_TYPE,
  LICENSE_ROLES,
  OPEN_GRID_LINKS,
  RADIO_STATIONS_INFO,
  ROLES,
  buildAutoModRules,
  buildRolePickerPayload,
  buildRulesPayload,
  buildWelcomePayload,
} from './blueprint.mjs';
import { SLASH_COMMANDS } from './commands.mjs';
import { buildOverwrites } from './setup.mjs';

// 1. Validate unique role keys and names
const roleKeys = new Set();
const roleNames = new Set();
for (const r of ROLES) {
  assert.ok(r.key && !roleKeys.has(r.key), `Duplicate or missing role key: ${r.key}`);
  assert.ok(r.name && !roleNames.has(r.name.toLowerCase()), `Duplicate or missing role name: ${r.name}`);
  assert.ok(/^\d+$/.test(r.permissions), `Invalid permission bitstring on ${r.name}`);
  roleKeys.add(r.key);
  roleNames.add(r.name.toLowerCase());
}
for (const [tier, key] of Object.entries(LICENSE_ROLES)) {
  assert.ok(roleKeys.has(key), `License tier ${tier} references missing role key ${key}`);
}

// 2. Validate categories, channels, and permission overwrites
const channelNames = new Set();
let textCount = 0;
let voiceCount = 0;
for (const cat of CATEGORIES) {
  assert.ok(cat.name.length >= 2 && cat.channels.length > 0, `Invalid category: ${cat.name}`);
  for (const ch of cat.channels) {
    const idKey = `${ch.type}:${ch.name.toLowerCase()}`;
    assert.ok(!channelNames.has(idKey), `Duplicate channel: ${ch.name}`);
    channelNames.add(idKey);
    if (ch.type === CHANNEL_TYPE.GUILD_VOICE) voiceCount++;
    else textCount++;
    const ow = buildOverwrites(ch.access, {
      everyoneId: '100',
      founderId: '200',
      stewardsId: '201',
      supporterId: '202',
      botId: '300',
    });
    if (ch.access === 'community') assert.equal(ow.length, 0);
    else assert.ok(ow.length >= 3, `Expected overwrites for ${ch.name} (${ch.access})`);
  }
}
assert.ok(textCount >= 20, `Expected >= 20 text channels, got ${textCount}`);
assert.ok(voiceCount >= 4, `Expected >= 4 voice channels, got ${voiceCount}`);

// 3. Validate AutoMod rules and community panels
const autoMod = buildAutoModRules(['200', '201'], '400');
assert.equal(autoMod.length, 3);
assert.ok(autoMod.every((r) => r.enabled && r.actions.length === 2));

const welcome = buildWelcomePayload();
assert.equal(welcome.embeds.length, 1);
assert.equal(welcome.components[0].components[0].custom_id, 'og_verify');

const rules = buildRulesPayload();
assert.ok(rules.embeds[0].fields.length >= 5);

const picker = buildRolePickerPayload();
const pickerButtons = picker.components.flatMap((row) => row.components);
const optInCount = ROLES.filter((r) => r.optIn).length;
assert.equal(pickerButtons.length, optInCount);
for (const btn of pickerButtons) {
  assert.ok(btn.custom_id.startsWith('og_role:'));
  assert.ok(roleKeys.has(btn.custom_id.slice('og_role:'.length)));
}

// 4. Validate Discord Slash Command schemas (regex + length rules)
const cmdNames = new Set();
for (const cmd of SLASH_COMMANDS) {
  assert.match(cmd.name, /^[-_\p{L}\p{N}]{1,32}$/u, `Invalid slash command name: ${cmd.name}`);
  assert.ok(!cmdNames.has(cmd.name), `Duplicate command name: ${cmd.name}`);
  assert.ok(cmd.description.length >= 1 && cmd.description.length <= 100, `Invalid description length on /${cmd.name}`);
  cmdNames.add(cmd.name);
}
assert.equal(SLASH_COMMANDS.length, 12);

// 5. Validate radio station data & default guild config
assert.equal(RADIO_STATIONS_INFO.length, 5);
assert.equal(OPEN_GRID_LINKS.guildId, '1575169206687760457');

console.log(
  `✅ All Discord checks passed: ${ROLES.length} roles, ${CATEGORIES.length} categories (${textCount} text + ${voiceCount} voice), ${autoMod.length} AutoMod rules, ${SLASH_COMMANDS.length} slash commands.`,
);
