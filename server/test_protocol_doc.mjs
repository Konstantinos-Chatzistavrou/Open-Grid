// docs/protocol_party.md is the written party / room protocol for a second client (Unreal). This keeps it true: every message
// type in web/src/party.ts (the Msg union) and every type server/rooms.js handles or sends must be in the doc's table, the doc
// must not list types neither knows, and the table's "rooms.js" column must match what rooms.js relays. Run: node test_protocol_doc.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const doc = read('../docs/protocol_party.md');
const party = read('../web/src/party.ts');
const rooms = read('./rooms.js');

// the doc's message table: | `t` | dir | payload | meaning | rooms.js |
const rows = new Map();
for (const line of doc.split('\n')) {
  const m = /^\| `([a-z_]+)` \| ([^|]+)\|[^|]*\|[^|]*\| ([^|]+)\|$/.exec(line.trim());
  if (m) rows.set(m[1], { dir: m[2].trim(), rooms: m[3].trim() });
}
assert.ok(rows.size >= 15, `docs/protocol_party.md: message table not found (${rows.size} rows)`);

// party.ts: the t literals of `type Msg = | { t: '...' ... }`
const union = /type Msg =([\s\S]*?);\n\n/.exec(party);
assert.ok(union, 'web/src/party.ts: type Msg union not found');
const partyTypes = new Set([...union[1].matchAll(/\{ t: '([a-z_]+)'/g)].map((m) => m[1]));

// rooms.js: what it handles (m.t === / case) and what it sends ({ t: '...' })
const handled = new Set([...rooms.matchAll(/m\.t === '([a-z_]+)'/g), ...rooms.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]));
const sent = new Set([...rooms.matchAll(/\{ t: '([a-z_]+)'/g)].map((m) => m[1]));
const relayed = new Set([...rooms.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]).filter((t) => t !== 'loaded'));   // loaded is answered (go), not relayed

for (const t of partyTypes) assert.ok(rows.has(t), `party.ts message '${t}' is missing from docs/protocol_party.md`);
for (const t of [...handled, ...sent]) assert.ok(rows.has(t), `rooms.js message '${t}' is missing from docs/protocol_party.md`);
for (const t of rows.keys()) assert.ok(partyTypes.has(t) || handled.has(t) || sent.has(t), `docs/protocol_party.md lists '${t}', which neither party.ts nor rooms.js knows`);

for (const [t, r] of rows) {
  const says = r.rooms;
  if (/^not (used|relayed)/.test(says)) assert.ok(!handled.has(t) || t === 'pose', `docs say rooms.js ignores '${t}', but rooms.js handles it`);
  if (/^relayed/.test(says)) assert.ok(relayed.has(t) || t === 'pose', `docs say rooms.js relays '${t}', but it has no case for it`);
}
for (const t of relayed) assert.match(rows.get(t).rooms, /^relayed/, `rooms.js relays '${t}': say so in the doc's rooms.js column`);
console.log(`protocol doc: ${rows.size} messages, matches party.ts (${partyTypes.size}) and rooms.js (${handled.size} handled, ${sent.size} sent)`);
