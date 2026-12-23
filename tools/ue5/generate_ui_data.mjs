#!/usr/bin/env node
// Apache-2.0: everything the Unreal menu lists, in one file: cities, cars with their figures, parts, colours, finished looks.
//
// The web game's own modules are the source (cities.ts, garage.ts, custom-data.ts, progression.ts, brands.ts), loaded as
// they are: Node runs TypeScript, and the few modules that need a browser or three.js are swapped for empty ones below.
// So a city or a part that is added to the web game appears in Unreal after running this again.
//
//   node tools/ue5/generate_ui_data.mjs            writes data/ue5/ui_menu.json (kept in the repository like the tables next to it)
//   node tools/ue5/generate_ui_data.mjs --check    only says whether the file is up to date (exit code 1 when it is not)
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(REPO, 'web', 'src');
const OUT = path.join(REPO, 'data', 'ue5', 'ui_menu.json');

const EMPTY = {
  assetBase: 'export const pubUrl = (s) => s; export const assetUrl = (s) => s;',
  'scene/driver': 'export const SKINS = [];',
  carMeet: 'export const DEFAULT_AVATAR_GEAR = {};',
  'scene/custom': "export * from '../custom-data';",
};
registerHooks({
  resolve(spec, context, next) {
    if (spec.startsWith('.') && !/\.\w+$/.test(spec) && context.parentURL) {
      const url = new URL(`${spec}.ts`, context.parentURL);
      if (fs.existsSync(fileURLToPath(url))) return { url: url.href, format: 'module-typescript', shortCircuit: true };
    }
    return next(spec, context);
  },
  load(url, context, next) {
    if (url.startsWith('file:')) {
      const name = path.relative(SRC, fileURLToPath(url)).replaceAll(path.sep, '/').replace(/\.ts$/, '');
      if (EMPTY[name]) return { format: 'module', source: EMPTY[name], shortCircuit: true };
    }
    return next(url, context);
  },
});
const web = (name) => import(pathToFileURL(path.join(SRC, `${name}.ts`)).href);
const read = (rel) => JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));
const round = (v, digits) => Number(Number(v).toFixed(digits));

export async function build() {
  const [{ CITIES }, garage, data, { CAR_REQ, CAR_VMAX_KMH }, brands] = await Promise.all(['cities', 'garage', 'custom-data', 'progression', 'brands'].map(web));

  // The street grid file, when there is one, brings the length of all streets; the menu reads it from there.
  const cities = CITIES.map((c) => {
    const file = `data/tracks/${path.basename(c.route)}`;
    const route = fs.existsSync(path.join(REPO, file)) ? read(file) : null;
    return { id: c.id, name: c.name, district: c.district, country: c.country, drive: c.drive, blurb: c.blurb, police: !!c.mandatoryCops, route: route?.name ?? '', routeKm: route ? round(route.length_m / 1000, 1) : 0 };
  });

  const cars = read('data/cars/catalog.json').cars.map((car) => {
    const physics = read(`data/${car.physics ?? `cars/${car.id}.json`}`), s = garage.statsOf(physics), need = CAR_REQ[car.id] ?? {};
    const brand = car.brand ? brands.BRANDS[car.brand] : brands.brandOfCar(car.id);
    return {
      id: car.id, name: car.name, brand: brand?.fullName ?? '', tag: car.tag ?? '', config: car.physics ?? `cars/${car.id}.json`, paint: car.paint,
      price: car.price ?? need.price ?? 0, level: car.spLevel ?? need.spLevel ?? 1,
      hp: Math.round(s.hp), kg: Math.round(s.mass), grip: round(s.grip, 2), vmax: car.vmaxKmh ?? CAR_VMAX_KMH[car.id] ?? Math.round(s.vmax), accel: round(s.accel, 1), downforce: round(s.downforce, 2),
      layout: String(physics.drivetrain?.layout ?? 'rwd').toLowerCase(), engine: car.engineLabel ?? brands.stockEngineOfCar(car.id)?.label ?? '',
    };
  });

  // the workshop's own notes in brackets ("Wide (authored)") mean nothing to a player
  const clean = (s) => s.replace(/\s*\((authored|modelled)\)/gi, '');
  // and "Hood Vented" in the list called Hood is just "Vented", unless there is one of that name already
  const short = (list) => {
    const names = Object.fromEntries(Object.entries(list).map(([id, s]) => [id, clean(s)])), taken = new Set(Object.values(names));
    for (const [id, s] of Object.entries(names)) {
      const cut = s.replace(/^(Hood|Fender|Front|Rear) /, '').replace(/ Skirt$/, '');
      if (cut !== s && !taken.has(cut)) { names[id] = cut; taken.add(cut); }
    }
    return names;
  };
  const parts = (key, name, list) => ({
    key, name, kind: 'part',
    options: Object.entries(short(list)).map(([id, name]) => { const e = garage.partEffect(id); return { id, name, ...(e.kg ? { kg: round(e.kg, 1) } : {}), ...(e.df ? { df: round(e.df, 3) } : {}), ...(e.drag ? { drag: round(e.drag, 3) } : {}) }; }),
  });
  const choice = (key, name, list) => ({ key, name, kind: 'choice', options: Object.entries(list).map(([id, label]) => ({ id, name: label })) });
  const colour = (key, name, list) => ({ key, name, kind: 'colour', options: list.map((hex) => ({ id: hex, name: '' })) });
  // Left out, because the Unreal cars do not show them yet: the colour of the headlights and the way the doors open.
  const garageTabs = [
    { id: 'looks', name: 'Looks', groups: [{ key: 'look', name: 'Finished looks', kind: 'look', options: garage.LOOK_PRESETS.map((p) => ({ id: p.id, name: p.label, set: { paint: p.paint, finish: p.finish, ...p.parts } })) }] },
    { id: 'paint', name: 'Paint', groups: [colour('paint', 'Colour', garage.SWATCHES), choice('finish', 'Finish', Object.fromEntries(Object.entries(garage.FINISHES).map(([k, v]) => [k, v.label])))] },
    { id: 'wraps', name: 'Wraps', groups: [choice('livery', 'Stripes', data.LIVERIES), colour('liveryColor', 'Colour', data.PART_COLOURS)] },
    { id: 'front', name: 'Front', groups: [parts('frontB', 'Bumper', data.FRONT_BUMPERS), parts('splitter', 'Splitter', data.SPLITTERS), parts('canards', 'Canards', data.CANARDS)] },
    { id: 'rear', name: 'Rear', groups: [parts('rearB', 'Bumper', data.REAR_BUMPERS), parts('diffuser', 'Diffuser', data.DIFFUSERS)] },
    { id: 'wing', name: 'Wing', groups: [parts('wing', 'Wing', data.WINGS), choice('aero', 'Finish', data.AERO_FINISHES)] },
    { id: 'hood', name: 'Hood', groups: [parts('hood', 'Hood', data.HOODS)] },
    { id: 'doors', name: 'Doors', groups: [parts('doors', 'Doors', data.DOORS)] },
    { id: 'topside', name: 'Roof', groups: [parts('roof', 'Roof', data.ROOFS), parts('trunk', 'Boot lid', data.TRUNKS)] },
    { id: 'bodykit', name: 'Body', groups: [parts('fenders', 'Fenders', data.FENDERS), parts('skirt', 'Skirts', data.SKIRTS)] },
    { id: 'wheels', name: 'Wheels', groups: [parts('rims', 'Rims', data.RIMS), parts('rimsR', 'Rear rims', data.REAR_RIMS), parts('tyres', 'Tyres', data.TYRES), colour('rimColor', 'Rim colour', data.PART_COLOURS), choice('rimFinish', 'Rim finish', data.RIM_FINISHES), colour('caliper', 'Brake calipers', data.PART_COLOURS)] },
    { id: 'lights', name: 'Lights', groups: [colour('underglow', 'Underglow', data.GLOW_COLOURS), choice('smokedTails', 'Tail lights', { 0: 'Clear', 1: 'Smoked' }), choice('tint', 'Window tint', { 0: 'Light', 1: 'Dark', 2: 'Black' })] },
    { id: 'exhaust', name: 'Exhaust', groups: [parts('tips', 'Tips', data.TIPS), choice('exhaust', 'Finish', { chrome: 'Chrome', black: 'Black', titanium: 'Titanium' })] },
  ];
  const { cabin, ...stock } = data.defaultCustom();       // the cabin is not in this garage; it stays as it is
  return { v: 1, cities, cars, starter: 'vela_gt', stock: { finish: 'gloss', ...stock }, garage: garageTabs };
}

/** one line per city, car and category: small file, readable differences */
export function print(menu) {
  const lines = Object.entries(menu).map(([k, v]) => Array.isArray(v) ? `"${k}":[\n${v.map((x) => ' ' + JSON.stringify(x)).join(',\n')}\n]` : `"${k}":${JSON.stringify(v)}`);
  return `{\n${lines.join(',\n')}\n}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = print(await build()), before = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (process.argv.includes('--check')) {
    if (text !== before) { console.error('data/ue5/ui_menu.json is out of date: run node tools/ue5/generate_ui_data.mjs'); process.exit(1); }
    console.log('data/ue5/ui_menu.json is up to date');
  } else {
    fs.writeFileSync(OUT, text);
    const menu = JSON.parse(text);
    console.log(`data/ue5/ui_menu.json: ${menu.cities.length} cities, ${menu.cars.length} cars, ${menu.garage.length} garage categories, ${(text.length / 1024).toFixed(0)} KB`);
  }
}
