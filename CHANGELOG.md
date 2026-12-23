# Changelog

All notable changes to **Open Grid** are documented in this file.

## December 2026: physics only

- The game (cars, cities, sounds, website, online service, Unreal project) was removed from this repository. The physics core, its tests, its validation data and the JavaScript package stay.
- The WebAssembly bridge and build moved from `web/wasm/` to `core/wasm/`.
- Patreon was removed.

## [0.2.0] - 2026-12-19

### AAA WebGPU Graphics & World Overhaul
- **Three.js r187 WebGPU + WebGL 2 Pipeline:** Upgraded to Three.js r187 with full WebGL 2 fallback parity across `Ultra`, `High`, and `Medium/Low` quality presets.
- **Automotive Surface Fidelity:** Dual-layer clearcoat + metallic micro-flake WGSL paint (`carPaintWgsl.ts`), detail normal mapping on tires/rotors/carbon trim, yaw-gated live reflection probes (`carProbe.ts`), and strict multi-tier vehicle LODs.
- **Lighting, Weather & Post-Processing:** Expanded HDRI sky library (`kitHdri.ts`) with dawn, midday, dusk, overcast, and night CC0 environments; WebGPU MRT GTAO + TRAA (`gtaoTraa.ts`), selective emissive bloom, localized height-driven wet pavement reflections (`roadReflections.ts`), all-speed GPU rain streaks, and 3-tier distance-aware vegetation LODs (`trees.ts`).
- **1:1 Real-World Cities & Street Culture:** Added 3D photogrammetry nature/facade kits (Poly Haven CC0 & Sketchfab CC-BY 4.0), Golden Line atmosphere/environment, and 1:1 GPS iconic city landmarks & street flavor (Eiffel Tower, Big Ben, Empire State Building, Shinjuku Park Tower, Tokyo vending machines, London red phone boxes & double-decker buses, Crete rural houses & olive trees).
- **Road Surface Realism:** Calibrated CC0 ambientCG KTX2 asphalt sets with dual-scale detail normals and dry midday matte roughness tuning.

### Modular Vehicles, Walkable Garage & Avatar
- **True Modular Car Panels (All 24 Cars):** Added `carPanelSplitter.ts` with exact Sutherland-Hodgman convex plane-clipping and model-space hinge pivots for real opening left/right doors (standard swing + exotic dihedral), hoods (including aftermarket variants), and trunks/engine decklids, complete with body-contoured inner liners, telescoping hydraulic struts, and layout-authentic engine bays / carpeted frunks / street trunks.
- **Interactive Walkable Garage:** Walk around your car or a friend's live co-op garage with a skeletal rigged human racing driver (Renderpeople CC-BY 4.0) with Three.js additive blending animations, avatar customizer, cockpit seat view, mobile single-circle touch joystick + drag-to-look camera, 2-post hydraulic lift, and engine hoist crane swaps.
- **Garage Cleanup:** Removed duplicate hardcoded background `vela_gt` showroom clones and defensively deduplicated the 24-car catalog.

### Gameplay, Police AI, Audio & Minimal HUD
- **Realistic Illegal Street-Racing Police AI:** Rare roadside speed cameras, realistic delayed pursuit response (~20 s), tactical guessing roadblocks (not magically locked to the racing line), and maneuver/crash evasion — unified across web and the C++20 UE 5.8 core.
- **Copyright-Free In-Car Radio & Police Scanner:** Multi-station copyright-free in-car music radio plus underground street radio comms & CH-04 police scanner terminal.
- **Minimal Zero-Overlap Desktop & Mobile UI:** Fixed Garage topbar clipping across desktop & mobile viewports, rebuilt the in-race HUD into a sleek minimal translucent layout with zero element overlaps (`#hud-top-right` flex stack, single-row radio bar, separated tachometer/NOS/mini-dials/tire-telemetry, clean mobile touch zones), and added 2D screen-space anti-overlap repulsion for floating race markers and minimap POIs.

### Physics Core, Validation & UE 5.8 Readiness (`open-grid-physics` v0.2.0)
- **Real-World Physics Validation:** Imported and verified PAC2002 `.tir` tyre datasets, 2,816 EPA public-domain coast-down drag profiles, Project Chrono vehicle/powertrain datasets, NHTSA CG/inertia bounds, FMVSS 135 braking envelopes, and Zenodo full-load engine curves in CI.
- **Exact Damage Parity & Replay Verifier:** Pinned exact web/C++ damage parity tests and improved server-authority replay verification.
- **Unreal Engine 5.8 Plugin (`ue5_plugin/`):** Single-unit MSVC + Unreal-style compile verified in CI with compiled engine audio, tactical police AI, and safe UE5 data staging.

### Governance, Community & Infrastructure
- **Strict Asset License Governance:** Verified 67 kit + 24 car asset ledgers (`tools/assets/check_licences.mjs`) and automated GLB/KTX2/Meshopt CI asset audit (`scripts/audit-assets.mjs --strict`).
- **Discord & Cloud Services:** Added one-command Discord server provisioner/bot (`discord/`) and a 24/7 serverless Discord HTTP interactions endpoint on Cloudflare Workers (`cloud/`).

## [0.1.0] - 2026-11-23
- Initial public release of Open Grid (browser WebGPU/WASM simulator + standalone `open-grid-physics` v0.1.0 package).
