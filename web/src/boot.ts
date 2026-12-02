// Entry gate. Every device boots the game: phones and tablets take the lighter "touch" path inside main.ts (medium
// preset, 30 fps cap, shorter streaming distance, touch controls), desktops and laptops take the full path.
// The small landing / companion page (leaderboards, profile) is opt-in only: open /?companion=1.

declare const __OPENGRID_BUILD_ID__: string | undefined;

const RELOAD_GUARD_KEY = 'og.buildReload';

function forceFreshReload(targetId: string): boolean {
  try {
    // Guard against reload loops (e.g. proxy stuck or offline) — retry at most once per buildId per tab session.
    if (sessionStorage.getItem(RELOAD_GUARD_KEY) === targetId) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, targetId);
  } catch { /* sessionStorage unavailable */ }
  // Reload cleanly WITHOUT touching localStorage/cookies so player login & saves stay 100% intact.
  const u = new URL(location.href);
  u.searchParams.set('_v', targetId);
  location.replace(u.toString());
  return true;
}

// Clean up any temporary cache-bust query param from the URL bar once loaded on the fresh build.
if (location.search.includes('_v=')) {
  try {
    const u = new URL(location.href);
    u.searchParams.delete('_v');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch { /* ignore */ }
}

// If a cached HTML tries to dynamically import a hashed chunk that was replaced by a newer deploy,
// Vite fires `vite:preloadError`: reload cleanly instead of silently failing on an old bundle.
window.addEventListener('vite:preloadError', (ev) => {
  ev.preventDefault();
  forceFreshReload(`chunk-${Date.now().toString(36)}`);
});

// Check /version.json (served with Cache-Control: no-store) in production builds so returning tabs /
// installed PWAs automatically pick up new deploys on normal refresh without clearing site data.
async function checkForNewBuild(): Promise<boolean> {
  if (import.meta.env.DEV) return false;
  const localId = typeof __OPENGRID_BUILD_ID__ === 'string' ? __OPENGRID_BUILD_ID__ : '';
  if (!localId) return false;
  try {
    const base = import.meta.env.BASE_URL || '/';
    const res = await fetch(`${base}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const data = (await res.json()) as { buildId?: string };
    if (data?.buildId && data.buildId !== localId) {
      return forceFreshReload(data.buildId);
    }
  } catch { /* offline or itch.io subpath without version.json: continue normal boot */ }
  return false;
}

function wantsCompanionPage(): boolean {
  return new URLSearchParams(location.search).get('companion') === '1';
}

const bootGame = () => {
  void import('./main').catch(() => {
    forceFreshReload(`main-${Date.now().toString(36)}`);
  });
};

void checkForNewBuild().then((reloading) => {
  if (reloading) return;
  if (wantsCompanionPage()) {
    void import('./mobileCompanion').then(({ mountMobileCompanion }) => {
      mountMobileCompanion(bootGame);
    });
  } else {
    bootGame();
  }
});
