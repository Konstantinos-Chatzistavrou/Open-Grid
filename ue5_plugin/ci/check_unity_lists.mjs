// Apache-2.0 — the Unreal plugin compiles the core and the engine sound from two single-unit files instead of the CMake targets:
//   RsCoreUnity.cpp   = CMake rs_core sources (core/CMakeLists.txt, add_library(rs_core ...))
//   RsAudioUnity.cpp  = CMake opengrid_engine_sim globs (engine_sim/src, scs/src, csv_io/src) + opengrid_engine_audio (src/engine_audio.cpp)
// A source added to one side and not the other links fine in CMake and fails at the first Unreal link (unresolved externals),
// which nobody sees until someone has Unreal running. This checks the lists match. Run from the repo root:
//   node ue5_plugin/ci/check_unity_lists.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const unityDir = 'ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics/Private';
const includes = (file) => [...read(`${unityDir}/${file}`).matchAll(/^#include "((?:src|third_party)\/[^"]+\.cpp)"/gm)].map((m) => m[1]);

const cmake = read('core/CMakeLists.txt');
const rsCore = cmake.match(/add_library\(rs_core\s+STATIC([\s\S]*?)\)/);
if (!rsCore) throw new Error('core/CMakeLists.txt: add_library(rs_core STATIC ...) not found');
const coreSources = rsCore[1].split(/\s+/).filter((s) => s.endsWith('.cpp'));

const esGlobs = ['third_party/engine_sim/src', 'third_party/engine_sim/scs/src', 'third_party/engine_sim/csv_io/src'];
for (const g of esGlobs) if (!cmake.includes(`${g}/*.cpp`)) throw new Error(`core/CMakeLists.txt no longer globs ${g}/*.cpp: update this check`);
const audioSources = [
  ...esGlobs.flatMap((d) => fs.readdirSync(path.join(root, 'core', d)).filter((f) => f.endsWith('.cpp')).map((f) => `${d}/${f}`)),
  'src/engine_audio.cpp',
];
if (!/add_library\(opengrid_engine_audio\s+STATIC\s+src\/engine_audio\.cpp\)/.test(cmake)) {
  throw new Error('core/CMakeLists.txt: opengrid_engine_audio is no longer just src/engine_audio.cpp: update this check');
}

let bad = 0;
function compare(name, unity, expected) {
  const u = new Set(unity), e = new Set(expected);
  const missing = expected.filter((s) => !u.has(s)), extra = unity.filter((s) => !e.has(s));
  const dupes = unity.filter((s, i) => unity.indexOf(s) !== i);
  if (missing.length || extra.length || dupes.length) {
    bad++;
    console.log(`${name}: does not match CMake`);
    for (const s of missing) console.log(`  missing  #include "${s}"`);
    for (const s of extra) console.log(`  extra    #include "${s}" (not in CMake)`);
    for (const s of dupes) console.log(`  twice    #include "${s}"`);
  } else console.log(`${name}: ${unity.length} sources, same as CMake`);
}
compare('RsCoreUnity.cpp', includes('RsCoreUnity.cpp'), coreSources);
compare('RsAudioUnity.cpp', includes('RsAudioUnity.cpp'), audioSources);
// every core source is in exactly one of the two units (else: missing, or defined twice at link)
const all = [...fs.readdirSync(path.join(root, 'core/src')).filter((f) => f.endsWith('.cpp')).map((f) => `src/${f}`)];
const inUnity = new Set([...includes('RsCoreUnity.cpp'), ...includes('RsAudioUnity.cpp')]);
for (const s of all) if (!inUnity.has(s)) { bad++; console.log(`core/${s} is in neither unit`); }
process.exit(bad ? 1 : 0);
