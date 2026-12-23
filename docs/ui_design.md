# Open Grid interface: design

One design for the web game and the Unreal port. The web version is `web/src/menu.ts` + `ui.css`; the Unreal version is Slate in `ue5/Source/OpenGrid/UI`.
It replaces sections 2 and 3 of `BRAND_IDENTITY.md` for menus (the wordmark and the red stay).

## What was wrong
Text of 9 to 12 px on a 1080p screen, everything in wide-tracked capitals, five levels of labels, a stock-looking dark street behind every screen, a grid of
equal boxes for 18 cities with no picture of any of them, cut corners and leaning buttons on everything, and red used for a dozen things at once.

## The idea
Open Grid is real streets, one to one. So the interface is made of two things only we have: **our places** and **their street grids**.
- Behind every menu stands a full-screen picture of the game itself: the player's own car in the garage, or the city that is about to be driven.
- The signature is the **street grid**: the real street network of the chosen city drawn as fine lines from our own map data. It draws itself when a city is
  chosen, it carries the race route, and it is the loading screen (the streets fill in with the progress). It appears nowhere as mere decoration.
Everything else is quiet.

## Rules
1. One picture, one title, one main action per screen. Secondary things sit one level deeper, never in a second equal column.
2. No text under 16 px at 1080p (units below are 1080p pixels and scale with the height of the window; on phones with its width). Played from a wheel or a sofa.
3. Sentence case. No all-capital labels, no wide tracking, no tag pills, no emoji, no slogans or technical boasts ("400 Hz", "WebGPU", "1:1 open world").
4. Red means "this is where you are / this goes": the focus bar and the one main action. Nothing else is red (except flags and damage in the race).
5. Group what belongs together on one soft translucent dark panel (`#14171a`, 85 %) with a hairline light edge and generous spacing; no panel inside a panel. Over a picture without a panel: a smooth darkening from the edge.
6. Rounded edges: 8 (swatches, key caps, inputs), 12 (buttons, rows), 18 (cards, panels, pictures), full (tabs, segmented choices, switches, slider knobs). One of several = a segmented control whose light part slides to the chosen one (200 ms); on/off = a switch. No chamfers, no leaning shapes, no glow, no gradients on buttons.
7. Every screen works with keyboard, gamepad, wheel buttons, mouse and touch; the focused item is always visible; `Esc`/B always goes back one step.
8. Nothing that exists today is lost. Rarely used things move deeper; all actions keep working, in all languages of `i18n.ts`.

## Tokens
| Name | Value | Use |
|---|---|---|
| road | `#0E1012` | base, behind everything |
| kerb | `#1A1D20` | solid surfaces: lists over no picture, inputs, dialogs |
| line | `#F1EFEA` at 14 % | the few separators |
| paint | `#F1EFEA` | text, street grid main roads (a warm white, like road paint) |
| dust | `#A9A8A3` | secondary text (contrast on road 7:1) |
| signal | `#FF1F14` | focus bar, main action |
| sodium | `#FFB454` | money, XP, records, warnings |
| go | `#46C07A` | better than before, connected, ready |

Type (all SIL OFL, self-hosted): **Archivo** at width 112 to 125, weight 600 to 700 for titles and names of places and cars; **Barlow** 400 / 500 / 600 for
everything else, with tabular figures for times and numbers. The wordmark keeps Barlow Condensed 900 italic and appears on the home, loading and pause screens only.
Sizes: title 72, section 40, menu entry 34, body 20, small 16. Line length at most 60 characters. Spacing steps 8, 16, 24, 40, 64, 104; screen margin 104 x 64.

Motion: moving the focus 90 ms; a new screen 220 ms (the picture cross-fades, the text follows by 40 ms and moves 16 px); the street grid draws in 700 ms, main
roads first. With "reduce motion" everything appears at once. No other movement.

## Frame of every screen
```
|104|  Title (72)                                                    name, level   credits |
|   |                                                                                      |
|   |  content on the left third to half                 the picture stays clear here      |
|   |                                                                                      |
|   |  [A] Choose   [B] Back   [Y] ...   (the prompts of the device in use; 20 px)          |
```

## Screens
- **Home.** The player's car, large, in the garage (live where the frame rate allows it, a still of it otherwise). Lower left, 34 px, one under the other:
  Drive / Race / Multiplayer / Garage / Market / Career / Settings. Only the focused entry shows one line of explanation. "Drive" goes straight into free roam in the
  city shown under it ("Drive in Tokyo", change with left/right). Weekly event: a single line at the lower right. Links (Discord, GitHub ...), privacy
  and credits: in Settings > About.
- **Cities.** The most important screen after home. The picture of the focused city fills the screen; the names of all cities stand in one tall list on the left
  (34 px, scrolls, current one marked "You are here"); lower right the street grid of the focused city draws itself, with its facts in plain words: the district,
  km of streets, which side of the road, police or not. Main action "Drive here". In a party only the leader can choose, and it says so.
- **Race.** Step 1 the city and route (the route drawn on the street grid), step 2 laps, rivals, their skill, police, weather and time, on one page with one
  "Start race". Settings are rows: name left, value right, changed with left/right.
- **Garage.** The live car fills the screen. Categories in one row at the bottom, the parts of the open category as a strip above it, the changed figures
  (power, weight, grip) beside the car with the difference to now. Prices only where one is due.
- **Market.** Cars as large pictures in a horizontal strip, one car per view with its figures; owned ones say "In your garage".
- **Multiplayer.** Join a race, Make a party, Friends, Hot laps. The party page: the players in a column with their cars, the city and rules at the right.
- **Career / profile.** Level, licence, history, account and security.
- **Settings.** Sections on the left, rows on the right (name, value, one sentence what it does). Picture, Sound, Controls and wheel, Driving help, Language and
  access, Account, About.
- **Pause.** The frozen race stays visible at the right; Resume / Map / Restart / Settings / Leave. **Results.** Place in 200 px, the order as a table, what
  was earned as one sentence, then "Again" and "Next".
- **Loading.** The street grid of the city fills with progress; the name of the city; one useful driving hint. Nothing else.
- **Race display.** Same type and tokens; content and position unchanged in this step.

## Shared files (made by `tools/ui/`, used by both versions)
- `web/public/ui/cities/<id>.webp`: 2560 x 1440 picture of the city taken in our own game at a landmark (`tools/ui/capture_city_plates.mjs`, repeatable: the
  camera positions are in `tools/ui/plates.json`). For Unreal the same script writes `.png` at 1920 x 1080 to `ue5/Content/UI/Cities/`.
- `web/public/ui/grids/<id>.json`: the street grid, from the city's `map.json` (`tools/ui/build_street_grids.py`):
  `{"v":1,"id":"paris","km":412,"size":[1000,h],"roads":[[c,[x,y,x,y,...]],...],"route":[x,y,...],"water":[[x,y,...],...]}`. Integers, y down, width 1000; class c 0 = main
  road, 1 = street, 2 = lane; sorted by c; under 60 KB a city. Unreal reads the same files, copied to `ue5/Content/UI/Grids/`.
- Fonts: `web/public/fonts/*.woff2`; the same faces as `.ttf` in `ue5/Content/UI/Fonts/`.

## Phones (web)

A phone is held on its side: 844x390, 740x360 and 932x430 are the sizes to design for. Upright, a page asks to turn it (a tap on it goes to full screen, sideways where the browser allows that); tablets and narrow desktop windows may stay upright.
- Height is scarce: title and tabs share one line, the list is on one side and the picture, map or car on the other, the main button is always in view. Targets 44 px or more, text 14 px or more, `dvh` and safe areas.
- Home and pause are tiles in two columns at the right; the car stands free at the left. In the garage the parts are a panel at the right.
- With the on-screen keyboard open the menu shrinks to what is left and shows only the form.
- Race display: speed, map, position and lap, steering, pedals, camera and pause. Everything else is behind Pause, More.
- Pictures: `<id>_s.webp` (1280 px cities, 960 px cars).

## Next step: the picture is the menu (agreed 2026-12-23)

The first version is tidy but reads like an app: too many boxes, the same dim garage behind everything, hard cuts between screens. The user chose a calmer,
more expensive direction, with the quality of Gran Turismo on a big screen as the measure. Our own look: no layout, icon, font or picture of another game is copied.
Rounded edges, landscape-only phones, our fonts, colours and street grids stay.

1. **Home:** the car fills the whole screen in a beautiful spot of the chosen city. One large "Drive" button. Everything else is one slim row of icons with names at the bottom.
2. **City selector:** full-screen city pictures to swipe through, the name very large, the street grid drawing itself.
3. **Garage:** the car in bright studio light. The camera glides to the part being changed, for every part and every setting (ride height, springs, camber, caster,
   toe, track width, tyre pressure, brake bias, differential, aero). Tiny changes get a thin helper line with the value. One row of choices at the bottom, and "Whole car" to go back.
4. **Between screens:** the camera travels from one place to the next; no hard cuts. With reduced motion: a short fade.
5. **Sound:** quiet music and soft clicks, each with its own volume, and off when the player wants silence.
6. **Fewer things:** no outline around everything, no box inside a box, no picture darkened until the car disappears. Text sits on the calm part of the picture.
7. **Weak phones:** live scenes become still pictures of the same view, so the menus stay smooth.

Order: home and garage first, on a landscape phone and on desktop, in the running game. The user judges those two before any other screen is changed. Then the Unreal version follows.
