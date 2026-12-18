# Party and room protocol (free roam and party races)

What a client sends and receives to drive with other players outside ranked races. Written down so a second client (Unreal)
can join the same lobbies as the web build. Ranked races use a different path, the Cloudflare race room (`cloud/src/room.ts`,
`/v1/room/<party>`), which the Unreal client already speaks (`ue5/Source/OpenGrid/OpenGridOnlineSubsystem.cpp`).

Sources of truth: the `Msg` union in `web/src/party.ts` and `onMessage` in `server/rooms.js`. `server/test_protocol_doc.mjs`
fails when the table below and those two files disagree, so edit all three together.

## Transports

| transport | who relays | limits | used for |
|---|---|---|---|
| PeerJS (WebRTC data channel), `web/src/party.ts` | the leader's browser | about 16 players free roam, 12 race | normal parties, races with friends |
| WebSocket, JSON text frames, `server/rooms.js` | a self-hosted room server (`?server=wss://host`) | 64 per city room (MAX_PLAYERS), 4 connections per address | big free-roam servers |

Both carry the same JSON objects, one message per frame, the type in `t`. The room server sends `welcome` first (`id`, server
`name`, `cap`, `protocol`, currently 1); the client answers with `hello` within 10 s or is dropped.

## Units and axes

Positions and velocities are three.js world axes as the web build uses them: **metres, Y up, right-handed** (X and Z on the
ground). Quaternions are `qx qy qz qw` in the same frame. An Unreal client converts from Unreal's centimetres, Z up,
left-handed frame before sending and back after receiving; `core/include/rs/ue5_bridge.hpp` has the core frame <-> Unreal
conversion, and the web bridge maps three.js to the core frame as `core = (x, -z, y)` (`web/wasm/bridge.cpp`, `to_core`).

Rates: a car sends `pose` at most 20 times a second, only when it moved 2 cm or turned about 0.6 degrees, and at least once a
second while parked (`web/src/net.ts`). Values are rounded (position 1 mm, quaternion 1e-4, velocity 1 cm/s). The room
server allows 30 poses a second (burst 40) and 20 other messages a second (burst 30) per connection, and drops a pose more
than 50 km from the origin, with a quaternion far from unit length, or a speed of 150 m/s or more.

## Messages

`id` on a relayed message is the sender's id, added by whoever relays it (a client never needs to send its own).
Direction: **C** = client to relay, **R** = relay to clients. "rooms.js" says what the room server does with it.

| t | dir | payload | meaning | rooms.js |
|---|---|---|---|---|
| `welcome` | R | `id`, `name`, `cap`, `protocol` | room server only: your id, the server's name and room size | sent on connect |
| `hello` | C | `name`, `car`, `paint` (0xRRGGBB int), `skin?`, `look?`, `city?`, `pw?` | join (or update yourself); `city` picks the room on a server, `pw` the server password | handled: join |
| `lobby` | R | `members[]` (`id name car paint host ready skin? look? city?`), `mode`, `laps`, `realism`, `copMode`, `phase`, `cap?` | who is in, what the leader picked | sent |
| `start` | R | `mode`, `laps`, `realism`, `copMode` | the leader started a session: load it, then send `loaded` | not used |
| `loaded` | C | | this client finished loading | answered with `go` |
| `go` | R | | everyone is loaded: drive (a race counts down 3-2-1) | sent |
| `lobbyback` | R | | the leader went back to the lobby | not used |
| `pose` | C, R | `p` (`x y z qx qy qz qw vx? vy? vz?`), `c?` (paint) | a car's pose and velocity | relayed to players within AOI_RADIUS_M (400 m), far ones at a lower rate |
| `prog` | C, R | `g` (`d` m along the route, `lap`, `fin` s or -1, `best`, `dnf?`) | race progress | not relayed (free roam only) |
| `gone` | C, R | | the car left (menu, garage, disconnect) | relayed to those who saw it |
| `pole` | C, R | `x`, `y`, `vx`, `vz` | a knocked-over street pole (shared debris) | relayed within 2 x AOI |
| `breach` | C, R | `b` (`cx cy face u seed`) | a wall breach (shared destruction) | relayed within 2 x AOI |
| `flash` | C, R | | headlight flash | relayed to those who see the car |
| `wager` | C, R | `w` (`kind` offer/accept/decline/finish, `wagerId`, `to`, `stake`, `amount`, `startX startZ dirX dirZ distM`, `finishSec?`) | 1v1 drag wager | relayed to those who see the car |
| `zone` | C, R | `z` (`zoneId zoneName kind score stars car name`) | speed trap / drift zone score | relayed to the whole room |
| `gstate` | C, R | `g` (garage state: car, paint, look, camber, swap, turbo, ... or null) | co-op garage, host's car | not relayed |
| `gevent` | C, R | `e` (`kind` rev/rev_start/rev_stop/ignition/emote/leave, `fromName`, `text?`, `engineOn?`) | co-op garage event | not relayed |
| `gwalk` | C, R | `w` (`x z yaw name skin?`) | co-op garage, a friend walking | not relayed |
| `radio` | C, R | `r` (`from text x z mode ts`) | street radio chat (120 characters) | relayed within RADIO_RANGE_M (5 km) |
| `bye` | R | `reason` | you were refused or the party ended | sent (full, wrong password, name taken, ...) |

Everything a peer sends is checked for shape and range only. Neither transport has accounts or anti-cheat: ranked results
go through the race room and the replay verifier, never through these.

## What an Unreal client needs

1. A WebSocket client for `server/rooms.js` (Unreal's `WebSockets` module, already used for the race room) speaking the table
   above; that alone gives big free-roam servers.
2. For friends' parties, a WebRTC data channel to PeerJS (the PeerJS signalling server, then a data channel per peer). There
   is no maintained PeerJS client for Unreal; the practical route is to let Unreal players join parties through a room server
   (point 1) and keep PeerJS for browser-only parties.
3. The axis conversion above, and the same `data/` version as everyone in the lobby (`docs/platforms.md`).
