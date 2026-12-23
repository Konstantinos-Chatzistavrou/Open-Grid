// Runs inside a headless page (car_page.mjs), next to the game's own modules: builds a car exactly as the garage does and
// hands over every piece of it as plain arrays. No renderer, no city. Everything here is in the car's own axes (x left,
// y up, z forward, metres); export_cars_for_ue.mjs turns it to Unreal's.
globalThis.ogCar = (async () => {
  const THREE = await import('/node_modules/.vite/deps/three_webgpu.js'), get = (p) => import(`/src/${p}.ts`);
  const [loaders, car, custom, data, cabinData, names, rims, kitMod, seats, controls, stock, materials, steering, gauges, cabinMod, cockpitMod] = await Promise.all(['scene/loaders', 'scene/car', 'scene/custom', 'custom-data', 'cabin-data', 'parts-names',
    'scene/parts/rims', 'scene/cockpit/kit', 'scene/cockpit/seats', 'scene/cockpit/controls', 'scene/cockpit/stock', 'scene/cockpit/materials', 'scene/cockpit/steering', 'scene/cockpit/gauges', 'scene/cockpit/cabin', 'scene/cockpit/cockpit'].map(get));
  loaders.initLoaders({ hasFeature: () => false, isWebGPURenderer: true, backend: {}, hasFeatureAsync: async () => false });   // nothing is drawn; without a graphics card's formats the packed pictures come out as plain RGBA
  const M4 = THREE.Matrix4, V3 = THREE.Vector3, I = new M4(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- packing: a header (JSON) and one block of numbers --------------------------------------------------------------
  let items, chunks, at;
  const begin = () => { items = []; chunks = []; at = 0; };
  const block = (a) => { const r = [at, a.length]; chunks.push(a); at += a.length * 4; return r; };
  async function send(info) {
    const head = new TextEncoder().encode(JSON.stringify({ info, items })), pad = (4 - (head.length + 4) % 4) % 4, r = await fetch(globalThis.OG_SINK, { method: 'POST', body: new Blob([new Uint32Array([head.length + pad]), head, new Uint8Array(pad).fill(32), ...chunks]) });
    if (!r.ok) throw new Error('the exporter did not take the data'); const n = items.length; begin(); return n;
  }

  // sentinel colours: what the player can recolour comes back as a parameter number instead of a colour
  const MARKED = { '#fe01fd': 1, '#01fefd': 2, '#fdfe01': 3 }, SENT = Object.entries(MARKED).map(([h, k]) => [new THREE.Color(h), k]);   // 1 accent (knob, belts, cage), 2 centre mark, 3 stitching
  const BASE = { 1: new THREE.Color('#c0160f'), 2: new THREE.Color('#0a0a0b'), 3: new THREE.Color(0x8a8d92) };
  const FLOATS = { uv: 2, uv1: 2, uv2: 2, uv3: 2 };
  /** the meshes of `list` in the frame `frame` (a matrix), joined per slot. slot(mesh) names the material; null leaves it out. */
  function put(file, list, frame, slot, extra = {}) {
    const inv = frame.clone().invert(), by = new Map(), m = new M4(), n3 = new THREE.Matrix3(), v = new V3();
    const take = (o) => {
      if (!o.isMesh || !o.geometry?.attributes.position?.count || (o.name === 'wheel_driver_backs' && file !== 'cabin/lining')) return;   // the dark inside of the panels: cabin/lining
      if (Array.isArray(o.material)) throw new Error(`${file}: ${o.name} has several materials`);
      const s = slot(o); if (!s) return; const g = o.geometry, A = g.attributes, N = A.position.count, col = A.tone, keys = [];
      if (!A.normal) g.computeVertexNormals();
      const P = new Float32Array(N * 3), Q = new Float32Array(N * 3), out = { position: P, normal: Q }; m.multiplyMatrices(inv, o.matrixWorld); n3.getNormalMatrix(m);
      for (let i = 0; i < N; i++) { v.fromBufferAttribute(A.position, i).applyMatrix4(m).toArray(P, i * 3); v.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(n3); if (v.lengthSq() < 1e-12) v.set(0, 1, 0); v.normalize().toArray(Q, i * 3); }
      if (col) {        // cabin parts: colour, metal and gloss are vertex data; as UV channels they keep their precision in Unreal
        const U = out.uv = new Float32Array(N * 2), a = out.uv1 = new Float32Array(N * 2), b = out.uv2 = new Float32Array(N * 2), c = out.uv3 = new Float32Array(N * 2);
        for (let i = 0; i < N; i++) {
          let r = col.getX(i), gr = col.getY(i), bl = col.getZ(i), k = 0; for (const [q, id] of SENT) if (Math.abs(q.r - r) + Math.abs(q.g - gr) + Math.abs(q.b - bl) < 0.004) { k = id; ({ r, g: gr, b: bl } = BASE[id]); }
          U[i * 2] = A.uv.getX(i); U[i * 2 + 1] = A.uv.getY(i); a[i * 2] = A.mr.getX(i); a[i * 2 + 1] = A.mr.getY(i); b[i * 2] = r; b[i * 2 + 1] = gr; c[i * 2] = bl; c[i * 2 + 1] = k;
        }
      } else for (const [k, w] of Object.entries(FLOATS)) if (A[k]) { const u = out[k] = new Float32Array(N * w); for (let i = 0; i < N; i++) for (let j = 0; j < w; j++) u[i * w + j] = A[k].getComponent(i, j); }
      if (A.color) { const u = out.color = new Float32Array(N * 4); for (let i = 0; i < N; i++) { u[i * 4] = A.color.getX(i); u[i * 4 + 1] = A.color.getY(i); u[i * 4 + 2] = A.color.getZ(i); u[i * 4 + 3] = A.color.itemSize > 3 ? A.color.getW(i) : 1; } }
      const nI = g.index ? g.index.count : N, ix = new Uint32Array(nI), flip = (m.determinant() < 0) !== (o.material.side === THREE.BackSide); for (let i = 0; i < nI; i++) ix[i] = g.index ? g.index.getX(i) : i;
      if (flip) for (let i = 0; i + 2 < nI; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
      if (o.material.side === THREE.BackSide) for (let i = 0; i < Q.length; i++) Q[i] = -Q[i];
      for (const k of Object.keys(out)) keys.push(k); const id = `${s}|${keys.join()}`, e = by.get(id) ?? { slot: s, parts: [] }; e.parts.push({ out, ix, N }); by.set(id, e);
    };
    for (const o of list) o.traverse(take);
    if (!by.size) return 0; const meshes = [];
    for (const { slot: s, parts } of by.values()) {
      const n = parts.reduce((a, p) => a + p.N, 0), attrs = {}, ix = new Uint32Array(parts.reduce((a, p) => a + p.ix.length, 0));
      for (const k of Object.keys(parts[0].out)) { const w = parts[0].out[k].length / parts[0].N, all = new Float32Array(n * w); let q = 0; for (const p of parts) { all.set(p.out[k], q); q += p.out[k].length; } attrs[k] = [...block(all), w]; }
      let base = 0, q = 0; for (const p of parts) { for (let i = 0; i < p.ix.length; i++) ix[q++] = p.ix[i] + base; base += p.N; } meshes.push({ slot: s, attrs, index: block(ix) });
    }
    items.push({ file, meshes, ...extra }); return meshes.length;
  }
  /** a placement: the matrix `m` seen from `ref` */
  const place = (o, ref) => new M4().copy(ref).invert().multiply(o.isMatrix4 ? o : o.matrixWorld).toArray();
  const byName = (o) => o.material.name || 'unnamed';
  const shownOnly = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };

  // ---- pictures drawn in code -----------------------------------------------------------------------------------------
  async function canvasPng(c) { const b = await (c.convertToBlob ? c.convertToBlob({ type: 'image/png' }) : new Promise((r) => c.toBlob(r, 'image/png'))); return new Uint8Array(await b.arrayBuffer()); }
  async function picture(file, tex) {
    const im = tex.image; let bytes;
    if (im.data) { const c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d'), d = new Uint8ClampedArray(im.width * im.height * 4); d.set(im.data); for (let i = 3; i < d.length; i += 4) d[i] = 255; g.putImageData(new ImageData(d, im.width, im.height), 0, 0); bytes = await canvasPng(c); }   // row 0 is v = 0, here as in Unreal
    else bytes = await canvasPng(im);
    const pad = (4 - bytes.length % 4) % 4, a = new Uint8Array(bytes.length + pad); a.set(bytes); items.push({ file, png: [at, bytes.length] }); chunks.push(a); at += a.length;
  }
  /** a KTX2 picture as raw RGBA (row 0 first), full size */
  function rawPicture(file, t) { const k = t.mipmaps?.[0] ?? t.image, d = k.data; if (d.length !== k.width * k.height * 4) throw new Error(`${file}: not decoded to RGBA`); const a = new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice(); items.push({ file, raw: [at, a.length], w: k.width, h: k.height }); chunks.push(a); at += a.length; }
  /** picture number `i` of a model file */
  async function modelPicture(cfg, i) {
    begin(); const b = await (await fetch(modelUrl(cfg))).arrayBuffer(), n = new DataView(b).getUint32(12, true), j = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 20, n))), v = j.bufferViews[j.images[i].bufferView], u = URL.createObjectURL(new Blob([new Uint8Array(b, 28 + n + (v.byteOffset ?? 0), v.byteLength)]));
    const t = await loaders.loadKTX2(u, false); URL.revokeObjectURL(u); rawPicture(`image_${i}`, t); t.dispose(); return send({});
  }
  const scansIn = async () => { for (const id of ['leather', 'suede', 'perforated', 'ribbed', 'quilted', 'cloth', 'houndstooth', 'carpet', 'headliner']) materials.pattern(id); for (let i = 0; i < 100; i++) { if (['leather', 'suede', 'perforated', 'ribbed', 'quilted', 'cloth', 'houndstooth', 'carpet', 'headliner'].every((k) => materials.pattern(k).scan)) return; await sleep(100); } throw new Error('the cabin scans did not load'); };

  const OPEN = { wheel: 'sw-gt', mark: '#01fefd', stitch: '#fdfe01', shifter: 'manual', knobColor: '#fe01fd', pedals: 'alu', mirror: 'wide', hanger: 'dice', toy: 'duck', pods: 'three' };
  async function load(cfg) {
    const v = await car.CarVisual.load(cfg); for (let i = 0; i < 100 && !v.driver.fig; i++) await sleep(50); if (!v.driver.fig) throw new Error('the driver did not load');
    const c = v.custom; c.warm = 0; for (const o of c.optional()) o.scale.copy(o === c.glow ? c.glowScale : new V3(1, 1, 1)); c.showOptional(); v.root.updateMatrixWorld(true); return v;
  }

  // ---- one car --------------------------------------------------------------------------------------------------------
  async function exportCar(id, cfg, redline, opt = {}) {
    begin(); const v = await load(cfg), c = v.custom, C = v.cockpit, R = v.model, look = data.defaultCustom(), warn = []; R.updateMatrixWorld(true); const F = R.matrixWorld.clone();
    if (id === 'vela_gt') {       // its panels modelled in Blender (main.ts fitAuthored)
      const at3 = async (n) => (await loaders.loadGLTF(`/assets/cars/v3/${n}.glb`)).scene.clone(true); c.setShells(await at3('vela_front_wide'), await at3('vela_front_track')); const extra = {};
      for (const [k, n] of [['hood-blender', 'vela_hood_domed'], ['rear-blender', 'vela_rear_wide'], ['hood-dome', 'vela_hood_dome'], ['hood-track', 'vela_hood_track'], ['hood-vent-auth', 'vela_hood_vent_auth'], ['front-split-auth', 'vela_front_split_auth'], ['front-bumper-pro', 'vela_front_bumper_pro'], ['hood-pro', 'vela_hood_pro']]) extra[k] = await at3(n).catch(() => null);
      for (const k of Object.keys(extra)) if (!extra[k]) delete extra[k]; c.setExtraParts(extra);
    }
    c.apply(look); R.updateMatrixWorld(true);
    // the generated materials by their job, the car's own by their name in its file
    const JOB = new Map([[c.aeroMat, 'og_aero'], [c.rimMat, 'og_rim'], [c.tipMat, 'og_exhaust'], [c.boreMat, 'og_bore'], [c.pinMat, 'og_detail']]), own = new Set(); (await loaders.loadGLTF(modelUrl(cfg))).scene.traverse((o) => { if (o.isMesh) own.add(o.material.name); });
    const slot = (o) => { const k = o.material; if (k === c.paint || (c.extraMat && k === c.extraMat)) return 'og_paint'; if (k === c.blackMat) return 'og_black'; if (JOB.has(k) && !(k === c.aeroMat && own.has(k.name) && !inPart)) return JOB.get(k); return k.name || 'unnamed'; }; let inPart = false;

    // the body, with the panels the garage can swap told apart: <material>__<panel>
    const panelOf = new Map(), mark = (o, p) => o && o.traverse((q) => panelOf.set(q, p));
    for (const [k, p] of [['front', 'front'], ['rear', 'rear'], ['hood', 'hood']]) mark(c.bodyStock[k], p); for (const k of ['doorL', 'doorR', 'trunk', 'roof']) for (const m of c.skins[k]) panelOf.set(m, k);
    for (const k of ['splitter', 'skirt']) for (const o of c.stockPanels[k]) mark(o, k); for (const o of C?.liners ?? []) mark(o, 'liner');
    const out = new Set([...v.wheels.flatMap((w) => [w.node, w.caliper]), v.contactShadow, v.driver.root, c.glow, c.rivets, v.flameGroup, ...c.stockWing, ...Object.values(c.wings), ...Object.values(c.kits), ...Object.values(c.bodyParts), ...(C ? C.ownedNodes() : []), ...(C?.backs ?? []), ...(cfg.hide_for_driver ?? []).map((n) => R.getObjectByName(n))].filter(Boolean)), pipes = new Set(c.exhaust.filter((m) => m !== c.tipMat)), body = [];
    const walk = (o) => { if (out.has(o)) return; if (o.isMesh) { if (/beam|flame|shadow|glow|blur/i.test(o.name) || (o.material.isMeshBasicMaterial && !own.has(o.material.name))) warn.push(`left out ${o.name || `${o.type} (${o.material.name || o.material.type}) in ${o.parent?.name}`}`); else body.push(o); } o.children.forEach(walk); }; walk(R);
    const single = body.map((o) => { const q = o.clone(false); q.matrixWorld.copy(o.matrixWorld); q.matrixWorldAutoUpdate = false; q.userData = { of: o }; q.traverse = (f) => f(q); return q; });
    put('body', single, F, (q) => { const o = q.userData.of, p = panelOf.get(o) ?? (pipes.has(o.material) ? 'exhaust' : ''); return slot(o) + (p ? `__${p}` : ''); });
    if (C?.backs?.length) { const b = C.backs.map((o) => { const s = body.includes(o.parent); return s ? o : null; }).filter(Boolean); put('cabin/lining', b, F, () => 'cabin_shell'); }

    // body parts, each alone, where it sits on the car
    inPart = true; const hub = (i) => new M4().makeTranslation(...new V3().setFromMatrixPosition(new M4().copy(F).invert().multiply(v.wheels[i].node.matrixWorld)).toArray()).premultiply(F), parts = {}, part = (cat, pid, list, frame, more) => { if (put(`parts/${pid}`, list, frame ?? F, slot, more)) (parts[cat] ??= []).push(pid); };
    if (opt.parts !== false) {
      for (const [k, o] of Object.entries(c.wings)) part('wing', k, [o]); for (const n of names.AERO_NAMES) if (c.kits[n.id]) part(n.kind, n.id, [c.kits[n.id]]);
      const lists = { front: data.FRONT_BUMPERS, rear: data.REAR_BUMPERS, hood: data.HOODS, trunk: data.TRUNKS, roof: data.ROOFS, canards: data.CANARDS }, field = { front: 'frontB', rear: 'rearB', hood: 'hood', trunk: 'trunk', roof: 'roof', canards: 'canards' };
      for (const [cat, all] of Object.entries(lists)) for (const pid of Object.keys(all)) if (c.hasBody(pid)) { c.apply({ ...look, [field[cat]]: pid }); R.updateMatrixWorld(true); if (c.bodyParts[pid]) part(cat, pid, [c.bodyParts[pid]]); }
      for (const pid of Object.keys(data.DOORS)) if (c.hasBody(pid)) { c.apply({ ...look, doors: pid }); R.updateMatrixWorld(true); for (const s of ['L', 'R']) if (c.bodyParts[`${pid}_${s}`]) part('door', `${pid}_${s}`, [c.bodyParts[`${pid}_${s}`]]); }
      for (const pid of Object.keys(data.TIPS)) if (pid !== 'stock') { c.apply({ ...look, tips: pid }); R.updateMatrixWorld(true); const t = c.tipSets[pid]; if (t) part('tips', pid, [t.node], null, { nozzles: t.nozzles }); }
      for (const pid of Object.keys(data.TYRES)) if (pid !== 'stock') { c.apply({ ...look, tyres: pid }); R.updateMatrixWorld(true); const t = c.tyreSets[pid]; if (t) for (const [i, w] of [[0, 'F'], [2, 'R']]) part('tyre', `${pid}_${w}`, [t[i]], hub(i)); }
      c.apply(look); R.updateMatrixWorld(true);
    }
    inPart = false;
    const rimSlots = [...new Set(c.rimMeshes.map((m) => m.material.name))], tyreSlots = [...new Set((c.stockTyres ?? []).map((m) => m.material.name))], sc = (i) => new V3().setFromMatrixScale(v.wheels[i].node.matrixWorld).x;
    const info = { id, warn, parts, paint: c.paint?.name ?? null, wheel_slots: { rim: rimSlots, tyre: tyreSlots }, rims: c.rimDims.map((d, i) => ({ r: d.R * sc(i), w: d.W * sc(i), x: d.x * sc(i) })), hubs: [0, 1, 2, 3].map((i) => new V3().setFromMatrixPosition(place4(hub(i), F)).toArray()) };

    // the cabin
    if (C) {
      const d = cabinData.defaultCabin(), empty = C.cfg.cabin === 'built', cab = { built: empty, eye: C.eye.toArray(), floor: C.space.floor, roof: C.cfg.roof, hips: cabinMod.hips(C.cfg), styles: {}, factory: { wheel: steering.FACTORY_WHEEL[id] ?? 'sw-gt', gauges: gauges.FACTORY_GAUGES?.[id] ?? 'gg-sport', trim: cockpitMod.BUILT[id] ?? cockpitMod.NEW }, cluster: { w: C.cfg.cluster.w, h: C.cfg.cluster.h } };
      C.setRedline(redline); const both = (o) => [o], cs = byName;
      for (const st of ['stock', 'street', 'gt', 'race']) {
        C.apply({ ...d, ...OPEN, cabin: st }); R.updateMatrixWorld(true); C.col.updateMatrixWorld(true); const e = cab.styles[st] = { cluster: place(C.cluster.group, F), shifter: place(C.lever.group, F), pedals: place(C.pedals.group, F), mirror: place(C.mirror, F), hanger: place(C.hanger, F), toy: place(C.toy.group, F), pods: C.pods.map((p) => place(p.group, F)), nav: C.nav };
        if (C.cabin) { e.built = true; put(`cabin/${st}_dash`, both(C.cabin), F, cs); C.doorCards.forEach((g, i) => put(`cabin/${st}_card_${i ? 'R' : 'L'}`, both(g), F, cs)); }
        if (st === 'stock' && !empty) { const looks = {}; for (const [n, l] of [['stock_dash', C.stock.interior], ['stock_seats', C.stock.seats]]) { put(`cabin/${n}`, l, F, (o) => { looks[o.material.name] ??= stock.lookOf(id, o.material.name); return o.material.name || 'unnamed'; }); } cab.looks = looks; }
      }
      cab.seat_default = empty ? { seat: C.seats ? 'own' : 'none' } : { seat: 'stock' };
      for (const cage of ['half', 'full']) { C.apply({ ...d, cage, cageColor: '#fe01fd' }); R.updateMatrixWorld(true); if (C.cage) put(`cabin/cage_${cage}`, both(C.cage), F, cs); }
      C.apply({ ...d, stars: true }); if (C.stars) cab.stars = [...C.stars.geometry.attributes.position.array].map((x) => +x.toFixed(4)); C.apply(d); R.updateMatrixWorld(true);
      if (C.sideGlass.children.length) put('cabin/side_mirrors', [C.sideGlass], F, () => 'cabin_mirror');
      put('cabin/cluster_frame', [C.cluster.group], C.cluster.group.matrixWorld, (o) => (o.material.name === 'gauge_face' ? 'gauge_face' : /^cabin_/.test(o.material.name) ? o.material.name : null));
      cab.column = place(C.col, F); cab.gauges = {};
      for (const g of Object.keys(cabinData.GAUGE_NAMES)) if (g !== 'stock') {
        C.cluster.set(g, '', { redline, mph: false }); const k = C.cluster, s = k.style; await picture(`cabin/dial_${g}`, k.face.t);
        cab.gauges[g] = { max: k.max, vmax: k.vmax, red: redline / k.max, ink: k.ink.value.getHexString(), needle: s.needle, dials: s.dials, digits: s.digits, bar: s.bar ?? null, bar_box: k.box.value.toArray(), dim: g === 'gg-cream' };
      }
      const D = v.driver, L = D.limbs; cab.driver = { root: place(D.root, F), body: D.body.matrix.toArray(), head: place(D.head, D.body.matrixWorld), eye_rel: D.eyeRel.toArray() };
      cab.driver.limbs = L.map((l) => ({ side: l.side, S: l.S.toArray(), E: l.E.toArray(), W: l.W.toArray(), off: l.off.toArray() })); info.cabin = cab;
    }
    const n = await send(info); v.root.removeFromParent(); return `${n} pieces${warn.length ? `, ${[...new Set(warn)].join(', ')}` : ''}`;
  }
  const place4 = (m, F) => new M4().copy(F).invert().multiply(m), modelUrl = (cfg) => globalThis.OG_MODEL(cfg.model);

  // ---- what all cars share --------------------------------------------------------------------------------------------
  async function exportShared(cfg) {
    begin(); await scansIn(); const v = await load(cfg), C = v.cockpit, S = C.mats.slots, info = { rims: [], wheels: {}, seats: [], shifters: {}, pedals: {}, mirrors: {}, hangers: [], toys: {}, belts: {}, patterns: {}, options: {}, driver: {} }, cs = byName, d = cabinData.defaultCabin();
    const mat = new THREE.MeshStandardMaterial({ name: 'og_rim' }); for (const s of rims.RIM_SPECS) { const g = s.build({ radius: 0.24, width: 0.24, mat }); g.rotation.y = Math.PI / 2; g.updateMatrixWorld(true); put(`rims/${s.id}`, [g], I, (o) => (o.material === mat ? 'og_rim' : o.material.name || 'og_detail')); info.rims.push(s.id); }
    const group = (list) => { const g = new THREE.Group(); g.add(...list); g.updateMatrixWorld(true); return g; }, kit = (f) => { const K = new kitMod.Kit(); f(K); return group([K.build(S, 'part')]); };
    for (const w of Object.keys(cabinData.WHEELS_ST)) if (w !== 'stock') {
      C.apply({ ...d, wheel: w, mark: '#01fefd', stitch: '#fdfe01' }); const W = C.wheel; C.root.updateMatrixWorld(true); W.group.updateMatrixWorld(true); const scr = C.screen;
      put(`cabin/${w}`, [W.group], C.spin.matrixWorld, (o) => { for (let q = o; q; q = q.parent) if (scr && q === scr.group) return o.material.name === 'gauge_face' ? 'gauge_face_wheel' : null; return o.material.name === 'shift_lights' ? 'shift_lights' : o.material.name; });
      info.wheels[w] = { r: W.r, grips: W.grips, screen: scr ? [scr.w, scr.h] : null, fixed_hands: ['gt3', 'formula', 'yoke'].includes(steering.STEERING[w].shape) };
    }
    for (const s of Object.keys(cabinData.SEAT_NAMES)) if (s !== 'stock') { put(`cabin/${s}`, [kit((K) => seats.seatInto(K, s, [0, 0, 0]))], I, cs); info.seats.push(s); }
    for (const [k, n] of [['belt', 3], ['six', 6]]) { put(`cabin/harness_${k}`, [kit((K) => seats.harnessInto(K, [0, 0, 0], 0xfe01fd, n))], I, cs); info.belts[k] = `harness_${k}`; }
    for (const s of Object.keys(cabinData.SHIFTERS)) if (!['stock', 'none'].includes(s)) {
      for (const k of Object.keys(cabinData.KNOBS)) { const L = controls.buildShifter(s, k, '#fe01fd', C.mats, 1); L.group.updateMatrixWorld(true); put(`cabin/stick_${s}_${k}`, [L.stick], L.stick.matrixWorld, cs);
        if (k === 'ball') { put(`cabin/shifter_${s}`, L.group.children.filter((o) => o !== L.stick && o !== L.brake), L.group.matrixWorld, cs); const b = L.sequential ? 'handbrake_upright' : 'handbrake_lever'; if (!items.some((i) => i.file === `cabin/${b}`)) put(`cabin/${b}`, [L.brake], L.brake.matrixWorld, cs); info.shifters[s] = { stick: L.stick.position.toArray(), sequential: L.sequential, brake: L.brake.position.toArray(), brake_mesh: b }; } }
    }
    for (const p of Object.keys(cabinData.PEDALS)) for (const three of [true, false]) { const P = controls.buildPedals(p, C.mats, three); P.group.updateMatrixWorld(true); const k = `${p}_${three ? 3 : 2}`, e = info.pedals[k] = {}; for (const n of ['throttle', 'brake', 'clutch']) if (P[n]) { put(`cabin/pedal_${k}_${n}`, [P[n]], P[n].matrixWorld, cs); e[n] = P[n].position.toArray(); } }
    for (const m of ['stock', 'wide']) { const g = group([controls.buildMirror(m, C.mats, C.constructor.mirrorGlass)]); put(`cabin/mirror_${m}`, [g], I, cs); }
    for (const h of Object.keys(cabinData.HANGERS)) if (h !== 'none') { put(`cabin/hanger_${h}`, [group([controls.buildHanger(h, C.mats)])], I, cs); info.hangers.push(h); }
    for (const t of Object.keys(cabinData.DASH_TOYS)) if (t !== 'none') { const T = controls.buildToy(t, C.mats), g = group([T.group]); if (T.bob) { put(`cabin/toy_${t}_head`, [T.bob], T.bob.matrixWorld, cs); T.bob.removeFromParent(); } put(`cabin/toy_${t}`, [T.group], T.group.matrixWorld, cs); info.toys[t] = { head: T.bob ? T.bob.position.toArray() : null }; void g; }
    for (const w of ['boost', 'oil', 'water']) { const p = new gauges.Pod(w, 0.029, C.mats); p.group.updateMatrixWorld(true); p.needle.removeFromParent(); put(`cabin/pod_${w}`, [p.group], I, (o) => (o.material.name === 'gauge_pod' ? `gauge_pod_${w}` : o.material.name)); await picture(`cabin/pod_${w}`, p.face.t); }
    { const n = gauges.pointer(1, '#ffffff', 1); n.updateMatrixWorld(true); put('cabin/needle', [n], I, (o) => (o === n.children[0] ? 'gauge_needle' : 'og_bore')); }
    for (const id of ['leather', 'suede', 'perforated', 'ribbed', 'quilted', 'cloth', 'houndstooth', 'carpet', 'headliner', 'tartan', 'carbon', 'forged', 'alu', 'wood', 'piano', 'plain']) { const p = materials.pattern(id); info.patterns[id] = { rough: p.rough, sheen: p.sheen, metal: p.metal ?? 0, coat: p.coat ?? 0, size: p.size, scan: !!p.scan }; { const f = p.scan ? rawPicture : picture; await f(`cabin/pattern_${id}`, p.map); await f(`cabin/pattern_${id}_normal`, p.normal); } }
    info.options = { cabin: cabinData.CABINS, rules: cabinData.CABIN_RULES, defaults: d }; { const D = v.driver, at0 = (n) => { const o = D.root.getObjectByName(n); if (!o) throw new Error(`driver: no ${n}`); return o; }, fig = D.fig; D.root.updateMatrixWorld(true);
      for (const [n, list, ref] of [['trunk', ['trunk'], D.body], ['neck', ['neck'], D.body], ['legs', ['legs'], D.root], ['boots', ['boots'], D.root], ['head', ['head'], D.head]]) put(`driver/${n}`, list.map(at0).map((o) => o), ref.matrixWorld, cs);
      D.limbs.forEach((l) => put(`driver/hand_${l.side > 0 ? 'L' : 'R'}`, [l.hand], l.hand.matrixWorld, cs)); info.driver.uv_m = fig.uvM; for (const k of ['suitN', 'suitM', 'clothC', 'clothN', 'suedeC', 'suedeN']) rawPicture(`driver/${k}`, fig.tex[k]); }
    return `${await send(info)} shared pieces`;
  }
  return { exportCar, exportShared, modelPicture };
})();
