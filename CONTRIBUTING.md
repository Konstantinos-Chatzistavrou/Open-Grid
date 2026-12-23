# Contributing to Open Grid

Thanks for looking. This repository holds the Open Grid physics core. It is feature-frozen since December 2026 and takes
bug fixes only, so small, focused pull requests are the ones that get merged. For anything bigger, open an issue first;
you are also free to fork it under its licences.

Useful places to start: the [testing program](docs/testing_program.md), the [known data gaps](docs/physics-data-gaps.md)
and the [bot API](docs/bots.md).

## Get the code, build and test

```sh
git clone --filter=blob:none https://github.com/Konstantinos-Chatzistavrou/Open-Grid.git   # older versions carry large files
cmake -S core -B core/build -DCMAKE_BUILD_TYPE=Release && cmake --build core/build -j && ctest --test-dir core/build
cd packages/vehicle-physics && npm test
```

CI runs these plus the data checks in `tools/`. A pull request must pass them.

Changing `core/` or `core/wasm/bridge.cpp`? Rebuild the WebAssembly with `bash core/wasm/build.sh` (needs
[Emscripten](https://emscripten.org/)) and commit `core/wasm/rs_core.{js,wasm}` with your change.

## Pull requests

- One topic per pull request. Say what changed and how you checked it (test output, a screenshot, a lap time).
- **Physics changes** must keep `rs_tests reference` and `rs_tests characters` passing. If a change moves a number in
  [docs/validation.md](docs/validation.md), update the page and say why the new number is closer to reality, with a
  source.
- Keep the style of the code around you. No new dependencies without asking.
- Sign off your commits (`git commit -s`). It certifies the [Developer Certificate of Origin](https://developercertificate.org/):
  that you wrote the change or have the right to submit it under the project's licences.

## Licences: what you agree to

Your contribution is published under the licence of the folder it goes into (details in [LICENSING.md](LICENSING.md)):

- **Code** (C++, JavaScript, Python, scripts): **Apache-2.0**.
- **The conformance suite's documents and the tyre-validation data** (`conformance/`, `docs/verify.md`, `data/validation/mf62/`): **CC BY 4.0**, credit required, commercial use allowed.
- **Car and track data, other docs**: **CC BY-NC 4.0**.
- The bots and examples in `packages/vehicle-physics/` marked CC0 stay CC0.

Third-party material must allow that, and is credited in `CREDITS.md`: public-domain, CC0 or CC BY data; MIT, BSD, Apache-2.0
or similar code. No GPL-family code, and no data taken from other games.

## Sign your commits (Developer Certificate of Origin)

By adding `Signed-off-by: Your Name <your@email>` to a commit (`git commit -s`) you certify the Developer Certificate of Origin, version 1.1 (https://developercertificate.org/): the work is yours or you have the right to submit it
under the licence of the folder it goes into. It is a statement about where the work comes from; it does not transfer copyright and it does not let the project relicense your contribution under other terms. Nothing checks sign-offs automatically yet:
the maintainer will ask for one before merging an outside contribution.

## Names and credit

The names "Open Grid" / "OpenGrid", the logo and the "OpenGrid Conformant" mark are covered by [TRADEMARKS.md](TRADEMARKS.md). If you build on the project, credit it as [NOTICE](NOTICE) and [CITATION.cff](CITATION.cff) ask;
to check what it claims, [docs/verify.md](docs/verify.md).

## Conduct

Be kind and specific. Criticise the work, not the person. Harassment, discrimination or personal attacks get you
removed from the project. To report a problem privately, contact the maintainer through the maintainer's GitHub profile
([@Konstantinos-Chatzistavrou](https://github.com/Konstantinos-Chatzistavrou)).
