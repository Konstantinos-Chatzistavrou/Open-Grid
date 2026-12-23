// Front end: the state of the menus and what every button does. The screens themselves are functions in ui/ that return
// HTML (docs/ui_design.md); they stand in front of one picture (ui/backdrop.ts) or of the live game.
// main.ts owns the state machine; this file reports choices through callbacks.
import type { Identity } from './identity';
import { usernameError } from './username';
import { cleanView, defaultCabin, defaultView, type CockpitView } from './cabin-data';
import { applyLookPreset, customOf, modsOf, paintOf, saveSelection, type CatalogCar, type Finish, type Mode, type ModKey, type Selection } from './garage';
import { cleanCode, type GarageStateNetMsg, type Party, type PartyMode } from './party';
import type { ControlsUi } from './controls-menu';
import { applyPreset, matchPreset, type AssistSettings, type BrakingAssistLevel, type Preset, type SteeringAssistLevel } from './assists';
import type { Career, MpCareer, SpCareer } from './career';
import type { Cloud, OAuthProvider, OAuthProvidersStatus, OfficialSeriesEvent } from './cloud';
import type { RankedResult } from './ranked';
import type { Loader } from './loading';
import type { Custom } from './scene/custom';
import { skinOf } from './scene/driver';
import { setLang, type LangCode } from './i18n';
import type { AccessibilitySettings, ColorblindMode, UiScale } from './accessibility';
import type { AvatarGear } from './carMeet';
import { conditionOf, recordRaceDamage, repairCarCondition, saveMaintenance, type MaintenanceStore, type ReportCategory } from './maintenance';
import { MAJOR_SERVICE_KM, NOS_MAX_LITERS, NOS_PRICE_PER_LITER_XP, engineOf, performEngineSwap, performMajorService, performMinorService, performOilChange, saveStreetTuning, stanceOf, type ManifoldId, type StreetTuningStore, type SwapId, type TurboId } from './streetTuning';
import { appraiseCarForSale, generateLiveAuctionLots, loadAuctionMarket, marketEntryOf, recordMarketTrade, type AuctionMarketStore, type LiveAuctionLot } from './auctionMarket';
import type { RetentionStore } from './retention';
import type { SplitLayout } from './splitScreen';
import { loadModHub, toggleModSub, type ModHubStore } from './modHub';
import { ACADEMY_LESSONS, WEEKLY_CALENDAR, loadCompletedLessons, type AcademyLesson, type CalendarEvent } from './careerEvents';
import { AI_DIFFICULTY_PRESETS, difficultyProfile } from './aiPlanner';
import { AVATAR_PRESETS, loadDriverAvatarProfile, saveDriverAvatarProfile, type DriverAvatarProfile } from './scene/garage/avatarCustomizer';
import type { CarPartToggle, GarageCarPartsState } from './scene/garage/carDoors';
import { clearGate, markGate } from './gate';
import { slideChoices } from './ui/kit';
import { Backdrop, carPicture, cityPicture } from './ui/backdrop';
import { BRAND_NAME } from './ui/brandIcons';
import { cities, showCity } from './ui/cities';
import { GARAGE_CAMS, GTABS, garage, liveStats, type GaragePillar } from './ui/garage';
import { home } from './ui/home';
import { market, marketCar } from './ui/market';
import { multiplayer } from './ui/multiplayer';
import { profile } from './ui/profile';
import { race, rivalFigures } from './ui/race';
import { pause, results } from './ui/session';
import { controls, settings, type SettingsTab } from './ui/settings';
import { StreetGrid } from './ui/streetGrid';
import { L } from './ui/text';
import { pickName, welcome } from './ui/welcome';

export type Gfx = 'auto' | 'max' | 'ultra' | 'high' | 'medium' | 'low' | 'potato';
export type FpsCap = 'auto' | '30' | '60' | '120' | 'unlimited';
export type Screen = 'none' | 'welcome' | 'title' | 'garage' | 'modes' | 'cities' | 'lobby' | 'pause' | 'results' | 'busy' | 'controls' | 'settings' | 'shop' | 'profile';
/** One line of the race standings. fin: finish time (s) or -1; d: distance covered (m); dnf: out of the race. */
export interface Standing { name: string; you: boolean; fin: number; d: number; best: number; ai: boolean; dnf?: boolean; why?: string }
export interface ResultData {
  total: number; best: number; laps: number[]; laps_target: number; standings: Standing[]; routeLength: number; online: boolean;
  /** credits/XP paid for this race */ earned?: number;
  /** Tow Truck Fee deducted when totaled, saved structural damage %, Insurance discount, and race time penalties */
  towFeeXp?: number; repairBillXp?: number; insured?: boolean; damagePct?: number; penaltySec?: number;
  /** Assist Graduation ladder tip when player drove cleanly with low assist intervention */
  graduationTip?: string;
}

export interface MenuHooks {
  /** a visual choice changed (car, paint, finish): main updates the preview */
  preview(): void;
  /** game modes screen: start a single-player session */
  play(mode: Mode): void;
  /** game modes screen: start 2-player local Split-Screen (Laptop + Smart TV / 2 Controllers / Shared Keyboard) */
  playSplit?(mode: 'race' | 'free', layout: SplitLayout, p2CarId: string): void;
  gfx(g: Gfx): void;
  fpsCap?(cap: FpsCap): void;
  bench?(): void;
  resume(): void;
  /** the buttons of the race display that a phone keeps on the pause page */
  touchTool?(tool: 'reset' | 'cam' | 'gear' | 'full'): void;
  restart(): void;
  /** leave the session for the main menu / game modes (single player) or the lobby (party) */
  quit(to: 'title' | 'modes'): void;
  /** spend reputation to clear the wanted level (the bank/pay choice, docs/design/heat-and-cops.md) */
  layLow?(): void;
  /** the shown screen changed (title <-> garage move the camera) */
  screen(s: Screen): void;
  /** garage camera preset */
  cam?(az: number, el: number, dist: number): void;
  /** the driving camera mode chosen in Settings */
  camMode?(mode: string): void;
  /** garage camera at the driver's eyes, looking this way (degrees; + = towards the passenger) */
  inside?(yaw: number, pitch: number): void;
  /** driving position / cockpit view settings changed */
  cockpit?(v: CockpitView): void;
  mirror?(on: boolean): void;
  /** go to another real city (cities.ts); done when it is there */
  city?(id: string): Promise<void>;
  /** length of a lap in this city */
  routeKm?(): number;
  cities?(): { list: { id: string; name: string; district: string; country: string; drive: 'left' | 'right'; blurb: string; mandatoryCops: boolean; patrolNote: string }[]; current: string };
  partyCreate(): void;
  partyJoin(code: string): void;
  partyLeave(): void;
  partyMode(mode: PartyMode, laps: number, realism: boolean, copMode: boolean): void;
  partyStart(): void;
  /** leader: everybody back to the lobby */
  partyLobby(): void;
  /** rejoin a free roam the party is already driving */
  partyRejoin(): void;
  /** our name changed */
  partyMe(): void;
  /** driving assists changed (settings screen) */
  assists(): void;
  /** a visual part, colour or the driver's skin changed: apply to the car on show (no reload) */
  look(): void;
  /** results screen: watch the cars still racing */
  spectate(): void;
  /** Content Creator Suite, Telemetry, Car Meet, Accessibility & Localization hooks */
  photoMode?(): void;
  replayMode?(): void;
  exportMotec?(): void;
  simhubToggle?(on: boolean): void;
  carMeet?(): void;
  returnFreeRoam?(): void;
  accessibility?(): void;
  language?(code: LangCode): void;
  cloudSync?(): void;
  repairCar?(): void;
  toggleInsurance?(on: boolean): void;
  reportPlayer?(player: string, category: ReportCategory): void;
  garageIgnition?(): void;
  garageDyno?(): void;
  garageLift?(on: boolean): void;
  garageCrane?(on: boolean): void;
  garageServiceAnim?(kind: 'repair' | 'oil' | 'service' | 'rebuild' | 'swap', fromSwap?: SwapId, toSwap?: SwapId): void;
  garageRev?(): void;
  garageRevHold?(held: boolean): void;
  garageWalk?(on: boolean): void;
  garageWalkHold?(action: string, down: boolean): void;
  garageWalkJoy?(x: number, y: number): void;
  garageWalkCrouch?(on: boolean): void;
  garageWalkFocus?(): void;
  garageWalkGesture?(name: 'wave' | 'agree' | 'inspect'): void;
  garageCarPart?(part: CarPartToggle): void;
  garageCarEnter?(enter: boolean): void;
  garageAvatarProfile?(profile: DriverAvatarProfile): void;
  garageAvatarCustomize?(open: boolean): void;
  garageInvite?(): void;
  garageVisitJoin?(): void;
  garageVisitLeave?(): void;
  garageEmote?(text: string): void;
  nrChanged?(): void;
  buyAuction?(lotId: string): void;
  prestigeReset?(): void;
  voiceToggle?(): void;
  voiceMode?(m: 'ptt' | 'open'): void;
  voiceMutePeer?(peerId: string): void;
  voiceBlockPeer?(peerId: string): void;
  publicMatchmake?(): void;
  musicToggle?(on: boolean): void;
  radioNext?(): void;
  audioEngineMode?(mode: 'real_samples' | 'engine_sim'): void;
  spotterToggle?(on: boolean): void;
  registerOfficialSeries?(seriesId: string): void;
  joinOfficialSplit?(eventKey: string): void;
  refreshSchedule?(): void;
  refreshHubTab?(tab: 'splits' | 'champs' | 'hotlaps' | 'leagues', seriesId?: string): void;
  connectPatreon?(): void;
  refreshSubscription?(): void;
  createTeam?(name: string, tag: string): void;
  createLeague?(spec: { name: string; description?: string; seriesRules?: string; password?: string }): void;
  joinLeague?(code: string, password?: string): void;
  fileProtest?(raceId: string, accused: string, incidentType: 'intentional_wreck' | 'unsafe_rejoin' | 'blocking' | 'ramming' | 'chat_abuse'): void;
  useJoker?(raceId: string): void;
  launchAcademy?(lesson: AcademyLesson): void;
  launchCalendar?(ev: CalendarEvent): void;
  specClassToggle?(on: boolean): void;
  sanctionedToggle?(on: boolean): void;
  onAiDifficulty?(pct: number, adaptive: boolean): void;
}

/** Standings order: finished (by time), then still racing, then out (DNF); each by distance covered. */
export function rank(list: Standing[]) {
  return list.slice().sort((a, b) => {
    if ((a.fin >= 0) !== (b.fin >= 0)) return a.fin >= 0 ? -1 : 1;
    if (a.fin >= 0) return a.fin - b.fin;
    if (!!a.dnf !== !!b.dnf) return a.dnf ? 1 : -1;
    return b.d - a.d;
  });
}
export class Menu {
  private root = document.getElementById('menu')!;
  /** the screen itself (redrawn), in front of the picture (stays) */
  readonly view = document.createElement('div');
  readonly backdrop = new Backdrop();
  readonly streets = new StreetGrid();
  screen: Screen = 'none';
  /** phones and tablets: the pause page also has the buttons that are not on the race display there */
  touch = false;
  /** the garage is ready and may show the car behind the home page (main decides; not on phones and weak devices) */
  liveHome = false;
  /** the city next to Drive on the home page, and the one the city selector shows */
  homeCity = '';
  cityPick = '';
  raceTab: 'race' | 'week' | 'school' | 'split' = 'race';
  settingsTab: SettingsTab = 'picture';
  profileTab: 'career' | 'friends' | 'account' = 'career';
  shopPick = '';
  garageToolsOpen = false;
  /** graphics tuning in progress: the title shows a cover instead of the live scene */
  tuning = false;
  gfx: Gfx = 'auto';
  fpsCap: FpsCap = 'auto';
  gfxNote = '';
  /** multiplayer: the party we are in (main owns it), a status / error line, an invite from the URL */
  party: Party | null = null;
  partyNote = '';
  partyBusy = false;
  invite = '';
  inviteKind: 'party' | 'garage' = 'party';
  visitingGarage: GarageStateNetMsg | null = null;
  garageFeed: string[] = [];
  joinCode = '';
  private lastResults: ResultData | null = null;
  /** the Controls screen (main sets it up: it needs the input and force-feedback objects) */
  ctl: ControlsUi | null = null;
  private controlsFrom: Screen = 'title';
  /** credits / owned cars and upgrades, and the driving assists (main sets them up) */
  sp!: SpCareer;
  mp!: MpCareer;
  cloud!: Cloud;
  /** username and friends (identity.ts) */
  identity!: Identity;
  unameDraft: string | null = null;
  unameNote = '';
  unameBusy = false;
  private unameSeq = 0;
  /** wanted heat 0-5, shown on the title so the dial is visible outside a session (docs/design/heat-and-cops.md) */
  heat = 0;
  /** XP the Lay low button costs, shown on it (-1 hides the button: the online career has no spend path yet) */
  layLowCost = -1;
  friendDraft = '';
  friendNote = '';
  authEmail = '';
  authPass = '';
  authTotp = '';
  authNeeds2fa = false;
  authForgotOpen = false;
  authResetEmail = '';
  authResetCode = '';
  authResetPass = '';
  recoveryCodes: string[] = [];
  totpSetup: { secret: string; otpauthUri: string } | null = null;
  totpVerifyCode = '';
  totpDisableOpen = false;
  totpDisableCode = '';
  pwPanelOpen = false;
  pwCur = '';
  pwNew = '';
  delPanelOpen = false;
  delPass = '';
  delConfirm = '';
  authNote = '';
  authBusy = false;
  officialEvents: OfficialSeriesEvent[] = [];
  officialSeason = '';
  officialNote = '';
  patreonInfo: { patreonUrl?: string | null; patreonConnected?: boolean; patreonOAuthEnabled?: boolean; proMinUsd?: number; teamMinUsd?: number; daysLeft?: number } | null = null;
  oauthProviders: OAuthProvidersStatus = { google: false, github: false, discord: false };
  lobbyTab: 'splits' | 'champs' | 'hotlaps' | 'leagues' | 'friends' = 'splits';
  champSeries = 'gt3_championship';
  champStandings: { account: string; name: string; license: string; dr: number; locked_car: string; points: number; starts: number; wins: number; podiums: number }[] = [];
  hotlapEntries: { id: string; username: string; car: string; lap_ms: number; created: number }[] = [];
  myTeams: { id: string; name: string; tag: string; role: string }[] = [];
  publicLeagues: { id: string; name: string; code: string; description: string; series_rules: string; bop_enabled: number; max_drivers: number; is_private: number; member_count: number; created: number }[] = [];
  teamNameDraft = '';
  teamTagDraft = '';
  leagueNameDraft = '';
  leagueDescDraft = '';
  leaguePassDraft = '';
  leagueJoinCode = '';
  leagueJoinPass = '';
  protestNote = '';
  spotterOn = true;
  private profileFrom: Screen = 'title';
  private friendsTimer = 0;
  /** the career the garage and shop show (single player / online) */
  get career(): Career { return this.sel.career === 'mp' ? this.mp : this.sp; }
  /** the online race room's verdict on the last party race */
  rankedRes: RankedResult | null = null;
  recoveryShown = false;
  settingsNote = '';
  /** the driving camera chosen in Settings (main owns the rig) */
  camMode = 'chase';
  /** driving position and what the cockpit view shows (main.ts loads and saves it) */
  cockpitView: CockpitView = defaultView();
  /** swing the garage camera to a tab's view: round the car, or inside it */
  private tabCam(cam: string) { if (cam.startsWith('in:')) { const [y, p] = cam.slice(3).split(',').map(Number); this.hooks.inside?.(y, p); } else { const [az, el, dist] = cam.split(',').map(Number); this.hooks.cam?.(az, el, dist); } }
  /** console-cert accessibility (colorblind mode + HUD UI scale), telemetry & cloud save status */
  a11y: AccessibilitySettings = { colorblind: 'off', uiScale: 1 };
  maint: MaintenanceStore = { cars: {}, insured: false, reports: [] };
  nr: StreetTuningStore = { engines: {}, stance: {}, walkableGarage: true, boughtLots: [] };
  ret: RetentionStore = { dayKey: '', challenges: [], reputation: 0, prestige: 0, seasonYear: new Date().getUTCFullYear(), badges: [] };
  voiceStatus = 'Voice Off';
  voiceOn = false;
  voiceMode: 'ptt' | 'open' = 'ptt';
  voiceMutedPeers = new Set<string>();
  garageWalkActive = false;
  garageWalkCrouchOn = false;
  garageWalkSeated = false;
  garageAvatarDrawerOpen = false;
  garageCarParts: GarageCarPartsState = { doorL: false, doorR: false, hood: false, trunk: false, lights: false };
  avatarProfile: DriverAvatarProfile = loadDriverAvatarProfile();
  private activeWalkHold: string | null = null;
  private joyPid = -1;
  private joyCenterX = 0;
  private joyCenterY = 0;
  private joyRadius = 46;
  garageEngineOn = false;
  garageLiftActive = false;
  garageCraneActive = false;
  private revHoldActive = false;
  musicOn = true;
  radioLabel = '📻 98.4 PHONK FM';
  audioEngineMode: 'real_samples' | 'engine_sim' = 'real_samples';
  specClass = false;
  sanctionedMode = false;
  modHub: ModHubStore = loadModHub();
  completedLessons: string[] = loadCompletedLessons();
  carFilter: 'all' | 'fav' | 'S' | 'A' | 'B' = 'all';
  carSort: 'name' | 'power' | 'weight' = 'name';
  favCars: string[] = (() => { try { return JSON.parse(localStorage.getItem('nr.favcars.v1') ?? '[]'); } catch { return []; } })();
  reportTarget = '';
  simhubOn = false;
  telemetrySamples = 0;
  shopTab: 'lots' | 'market' | 'sell' | 'mods' = 'market';
  splitLayout: SplitLayout = 'horizontal';
  splitP2Car = '';
  market!: AuctionMarketStore;
  private lotWindowOffset = 0;
  garageNote = '';
  /** the rear-view mirror at the top of the screen while driving */
  mirror = true;
  assists!: AssistSettings;
  settingsFrom: Screen = 'title';
  citiesFrom: Screen = 'title';
  /** the loading screen ('busy' shows it; main may hold it while the game warms up) */
  loader!: Loader;
  shopNote = '';
  garagePillar: GaragePillar = 'rides';
  garageTab = 'paint';
  garageCamIdx = 0;
  garageHideUi = false;
  /** Persistent scroll positions (vertical + horizontal) across re-renders until the menu screen itself is closed. */
  private scrollMem = new Map<string, { top: number; left: number }>();
  /** True when the Garage right/bottom customization drawer is visible (so camera frames car cleanly on the left/upper stage). */
  get garageDrawerOpen(): boolean { return this.screen === 'garage' && !this.visitingGarage && this.garagePillar !== 'rides' && !this.garageHideUi; }
  /** can this car carry that part (main.ts asks the car model) */
  fits: (id: string) => boolean = () => true;
  /** the option under the pointer: the live panel previews its effect without applying it */
  hover: { k: string; v: string | number } | null = null;

  constructor(readonly sel: Selection, readonly cars: CatalogCar[], readonly physics: Record<string, unknown>, readonly hooks: MenuHooks) {
    this.view.className = 'view';
    this.root.append(this.backdrop.el, this.view);
    this.market = loadAuctionMarket(this.cars.map((c) => c.id));
    this.root.addEventListener('click', (e) => this.click(e));
    // Press-and-hold momentary Garage Rev button (mouse + touch, never toggled, no DOM re-render mid-hold)
    const releaseRev = () => {
      if (!this.revHoldActive) return;
      this.revHoldActive = false;
      this.hooks.garageRevHold?.(false);
      this.root.querySelectorAll('.g-rev-btn.revving').forEach((el) => el.classList.remove('revving'));
    };
    const releaseWalkHold = () => {
      if (!this.activeWalkHold) return;
      const act = this.activeWalkHold;
      this.activeWalkHold = null;
      this.hooks.garageWalkHold?.(act, false);
      this.root.querySelectorAll('.g-walk-btn.pressed').forEach((el) => el.classList.remove('pressed'));
    };
    const updateJoy = (clientX: number, clientY: number) => {
      const dx = clientX - this.joyCenterX;
      const dy = clientY - this.joyCenterY;
      const dist = Math.hypot(dx, dy);
      const maxR = Math.max(24, this.joyRadius);
      const clamped = Math.min(dist, maxR);
      const nx = dist > 1e-3 ? (dx / dist) * (clamped / maxR) : 0;
      const ny = dist > 1e-3 ? (dy / dist) * (clamped / maxR) : 0;
      const knob = document.getElementById('g-walk-knob');
      const pad = document.getElementById('g-walk-joy');
      if (knob) knob.style.transform = `translate(${(nx * maxR).toFixed(1)}px, ${(ny * maxR).toFixed(1)}px)`;
      if (pad) pad.classList.toggle('sprint', clamped / maxR > 0.78);
      this.hooks.garageWalkJoy?.(nx, ny);
    };
    const releaseJoy = () => {
      if (this.joyPid === -1) return;
      this.joyPid = -1;
      const knob = document.getElementById('g-walk-knob');
      const pad = document.getElementById('g-walk-joy');
      if (knob) knob.style.transform = 'translate(0px, 0px)';
      if (pad) pad.classList.remove('active', 'sprint');
      this.hooks.garageWalkJoy?.(0, 0);
    };
    this.root.addEventListener('pointerdown', (e) => {
      const joyEl = (e.target as HTMLElement | null)?.closest?.('[data-walk-joy]') as HTMLElement | null;
      if (joyEl) {
        e.preventDefault();
        e.stopPropagation();
        const rect = joyEl.getBoundingClientRect();
        this.joyPid = e.pointerId;
        this.joyCenterX = rect.left + rect.width * 0.5;
        this.joyCenterY = rect.top + rect.height * 0.5;
        this.joyRadius = Math.max(28, rect.width * 0.38);
        joyEl.classList.add('active');
        try { joyEl.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
        updateJoy(e.clientX, e.clientY);
        return;
      }
      const walkBtn = (e.target as HTMLElement | null)?.closest?.('[data-walk-hold]') as HTMLElement | null;
      if (walkBtn) {
        e.preventDefault();
        const act = walkBtn.dataset.walkHold || '';
        if (act) {
          releaseWalkHold();
          this.activeWalkHold = act;
          walkBtn.classList.add('pressed');
          this.hooks.garageWalkHold?.(act, true);
        }
        return;
      }
      const btn = (e.target as HTMLElement | null)?.closest?.('[data-hold="g-rev"]') as HTMLElement | null;
      if (!btn) return;
      e.preventDefault();
      this.revHoldActive = true;
      btn.classList.add('revving');
      this.hooks.garageRevHold?.(true);
      // Sync Ignition toggle button in-place without re-rendering (keeps pointer hold uninterrupted!)
      const ign = document.getElementById('g-ign-btn');
      if (ign && this.garageEngineOn) {
        ign.classList.add('on');
        const lbl = ign.querySelector('.lbl');
        if (lbl) lbl.textContent = ' Stop';
      }
    });
    this.root.addEventListener('pointerout', (e) => {
      const walkBtn = (e.target as HTMLElement | null)?.closest?.('[data-walk-hold]') as HTMLElement | null;
      if (walkBtn && this.activeWalkHold) {
        const to = (e as PointerEvent).relatedTarget as HTMLElement | null;
        if (!to || !walkBtn.contains(to)) releaseWalkHold();
      }
      if (!this.revHoldActive) return;
      const btn = (e.target as HTMLElement | null)?.closest?.('[data-hold="g-rev"]') as HTMLElement | null;
      if (!btn) return;
      const to = (e as PointerEvent).relatedTarget as HTMLElement | null;
      if (to && btn.contains(to)) return;
      releaseRev();
    });
    window.addEventListener('pointermove', (e) => {
      if (this.joyPid !== -1 && e.pointerId === this.joyPid) {
        updateJoy(e.clientX, e.clientY);
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (this.joyPid !== -1 && e.pointerId === this.joyPid) releaseJoy();
      releaseRev();
      releaseWalkHold();
    });
    window.addEventListener('pointercancel', (e) => {
      if (this.joyPid !== -1 && e.pointerId === this.joyPid) releaseJoy();
      releaseRev();
      releaseWalkHold();
    });
    window.addEventListener('blur', () => { releaseJoy(); releaseRev(); releaseWalkHold(); });
    // live previews: hovering a part shows what it would do without applying it
    this.root.addEventListener('pointerover', (e) => this.hoverPart(e, true));
    this.root.addEventListener('pointerout', (e) => this.hoverPart(e, false));
    this.root.addEventListener('nav-focus', (e) => {
      const b = e.target as HTMLElement;
      if (b.dataset.act === 'city-pick' && b.dataset.v !== this.cityPick) { this.cityPick = b.dataset.v!; showCity(this); }
      this.hoverPart(e, true);
    });
    this.root.addEventListener('input', (e) => this.input(e));
    this.root.addEventListener('change', (e) => this.change(e));
    this.root.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Enter' && t.id === 'joincode') this.hooks.partyJoin(this.joinCode);
      if (e.key === 'Enter' && t.id === 'uname') void this.saveName();
      if (e.key === 'Enter' && t.id === 'fadd') void this.friendAct(this.friendDraft, 'add');
      // welcome gate: Enter in the email / password / 2FA box logs in (a new account needs the explicit Create Account button)
      if (e.key === 'Enter' && this.screen === 'welcome' && (t.id === 'auth-email' || t.id === 'auth-pass' || t.id === 'auth-totp')) void this.submitAuth('login');
      if (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text') e.stopPropagation();   // typing a name or code never drives the car
    });
  }

  show(s: Screen, busyText = '', opts: { keepLoader?: boolean } = {}) {
    clearInterval(this.friendsTimer);
    if (s !== this.screen) {
      this.scrollMem.clear();
      this.view.classList.remove('enter');
      void this.view.offsetWidth;   // restart the entry motion
      this.view.classList.add('enter');
    }
    if (s === 'profile') { void this.identity.loadFriends(); this.friendsTimer = window.setInterval(() => void this.identity.loadFriends(), 20_000); }
    this.screen = s;
    this.root.hidden = s === 'none';
    this.root.dataset.screen = s;
    if (s === 'busy') void this.loader.show(busyText); else if (!opts.keepLoader) this.loader.hide();
    this.render();
    this.hooks.screen(s);
  }

  openCities(from: Screen = this.screen) {
    this.citiesFrom = from === 'cities' ? this.citiesFrom : from;
    this.cityPick = (from === 'title' && this.homeCity) || this.hooks.cities?.().current || '';
    this.show('cities');
  }

  setTuning(on: boolean, note = '') {
    this.tuning = on;
    this.gfxNote = note;
    if (this.screen === 'title') this.render();
  }

  /** Big number (3, 2, 1, GO) over the scene; '' hides it. */
  countdown(text: string) {
    const el = document.getElementById('countdown')!;
    el.textContent = text;
    el.classList.toggle('show', !!text);
    if (text) { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; }
  }

  /** Public helper for 3D click-on-part customization in the Garage. */
  openGarageTab(tabId: string) {
    if (this.screen !== 'garage') return;
    // Map legacy 3D click aliases to our new granular NFS Heat sub-categories
    const alias: Record<string, string> = { body: 'front', aero: 'wing', fenders: 'bodykit', glass: 'exhaust', engine: 'swaps' };
    const id = alias[tabId] ?? tabId;
    const t = GTABS.find((x) => x.id === id);
    if (!t) return;
    this.garagePillar = t.pillar;
    this.garageTab = t.id;
    this.tabCam(t.cam);
    this.render();
  }

  car() { return this.cars.find((c) => c.id === this.sel.car)!; }
  private save() { saveSelection(this.sel); }

  render() {
    // don't rebuild under the cursor while someone types a name or code
    const focused = document.activeElement as HTMLInputElement | null;
    const keep = focused && this.root.contains(focused) && focused.tagName === 'INPUT' ? { id: focused.id, a: focused.selectionStart, b: focused.selectionEnd } : null;
    for (const el of this.view.querySelectorAll<HTMLElement>('[data-scroll]')) this.scrollMem.set(el.dataset.scroll!, { top: el.scrollTop, left: el.scrollLeft });
    this.view.innerHTML = this.html();
    for (const el of this.view.querySelectorAll<HTMLElement>('[data-scroll]')) {
      const mem = this.scrollMem.get(el.dataset.scroll!);
      if (mem) { el.scrollTop = mem.top; el.scrollLeft = mem.left; }
    }
    slideChoices(this.view);
    this.picture();
    if (keep?.id) {
      const el = document.getElementById(keep.id) as HTMLInputElement | null;
      if (el) { el.focus(); try { el.setSelectionRange(keep.a, keep.b); } catch { /* not a text input */ } }
    }
  }

  private html(): string {
    switch (this.screen) {
      case 'welcome': return welcome(this);
      case 'title': return this.identity.needsPick ? pickName(this) : home(this);
      case 'garage': return garage(this);
      case 'modes': return race(this);
      case 'cities': return cities(this);
      case 'lobby': return multiplayer(this);
      case 'pause': return pause(this);
      case 'controls': return controls(this);
      case 'settings': return settings(this);
      case 'shop': return market(this);
      case 'profile': return profile(this);
      case 'results': return this.lastResults ? results(this, this.lastResults) : '';
      default: return '';   // driving, or the loading screen (loading.ts) covers it
    }
  }

  /** What is behind the screen: the live game, the city or the car. */
  picture() {
    const b = this.backdrop, here = this.hooks.cities?.().current ?? '', inGame = this.settingsFrom === 'pause' && (this.screen === 'settings' || this.screen === 'controls');
    this.streets.place(null);
    switch (this.screen) {
      case 'garage': b.set(null, 'none'); break;
      case 'pause': b.set(null, 'left'); break;
      case 'results': b.set(null, 'full'); break;
      case 'cities': showCity(this, !this.scrollMem.has('cities')); break;
      case 'welcome': b.set(cityPicture(here), 'left'); break;
      case 'title': if (this.identity.needsPick) b.set(cityPicture(here), 'left'); else b.set(this.liveHome ? null : carPicture(this.sel.car), 'left'); break;
      case 'shop': b.set(carPicture(marketCar(this)), 'soft'); break;
      case 'modes':
        b.set(cityPicture(here), 'full');
        this.streets.showRoute = true;
        this.streets.place(this.view.querySelector('.route-grid'));
        void this.streets.show(here).then(() => {
          const el = this.view.querySelector('#route-text'), km = this.hooks.routeKm?.() ?? 0;
          if (el && km) el.textContent = L('{a} km a lap, {b} km in all', { a: km.toFixed(1), b: (km * this.sel.laps).toFixed(1) });
        });
        break;
      case 'none': case 'busy': b.set(null, 'none'); break;
      default: b.set(inGame ? null : this.screen === 'lobby' ? cityPicture(here) : carPicture(this.sel.car), 'full');
    }
  }

  showResults(r: ResultData) {
    this.lastResults = r;
    this.screen = 'results';
    this.root.hidden = false;
    this.root.dataset.screen = 'results';
    this.render();
  }
  /** Results already on screen: new finishers came in (party race). */
  updateResults(standings: Standing[]) {
    if (this.screen !== 'results' || !this.lastResults) return;
    this.lastResults.standings = standings;
    this.render();
  }

  // ---- market and garage --------------------------------------------------------------------------------------------
  /** the auction lots on offer now (a new set every quarter of an hour) */
  currentLiveLots(): LiveAuctionLot[] {
    const slot = Math.floor(Date.now() / (15 * 60_000)) + this.lotWindowOffset;
    const nameOf = (id: string) => this.cars.find((c) => c.id === id)?.name ?? id;
    return generateLiveAuctionLots(this.market, this.cars.map((c) => c.id), nameOf, slot);
  }

  private hoverPart(e: Event, on: boolean) {
    const t = (e.target as HTMLElement | null)?.closest?.('[data-act="cu"]') as HTMLElement | null;
    if (!t || this.screen !== 'garage') return;
    if (!on) {
      const to = (e as PointerEvent).relatedTarget as HTMLElement | null;
      if (to && t.contains(to)) return;
    }
    const k = t.dataset.k, v = t.dataset.v;
    this.hover = on && k && v !== undefined ? { k, v } : null;
    const live = document.getElementById('g-live');
    if (live) live.innerHTML = liveStats(this);
  }

  /** The online race room's verdict arrived (results screen or later). */
  ranked(r: RankedResult | null) { this.rankedRes = r; if (this.screen === 'results' || this.screen === 'title') this.render(); }

  // ---- events ----------------------------------------------------------------------------------
  /** Fullscreen needs a user gesture, so the first menu click asks for it (once per page; ?fs=0 turns it off, F toggles later). */
  private fsAsked = false;
  private askFullscreen() {
    if (this.fsAsked || document.fullscreenElement || new URLSearchParams(location.search).get('fs') === '0') return;
    this.fsAsked = true;
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(() => {
      (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => {});
    }).catch(() => { /* refused (iframe, policy): stay windowed */ });
  }

  private click(e: Event) {
    const b = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!b || (b as HTMLButtonElement).disabled) return;
    const act = b.dataset.act!;
    if (['home-drive', 'garage-open', 'start-race', 'start-free', 'start-test-free', 'start-test-garage', 'pstart', 'invite', 'prejoin'].includes(act)) this.askFullscreen();
    const v = b.dataset.v ?? '', sel = this.sel;
    if (act === 'controls-open') { this.controlsFrom = this.settingsFrom = this.screen; this.show('controls'); return; }
    if (act === 'settings-open') { this.settingsFrom = this.screen; if (v) this.settingsTab = v as SettingsTab; this.show('settings'); return; }
    if (act === 'settab') {
      if (v === 'controls') { this.controlsFrom = this.settingsFrom; this.show('controls'); return; }
      if (this.screen === 'controls') this.ctl?.leave();
      this.settingsTab = v as SettingsTab;
      this.show('settings');
      return;
    }
    if (act === 'settings-back') { this.show(this.settingsFrom); return; }
    if (act === 'cities-open') { this.openCities(); return; }
    if (act === 'cities-back') { if (this.citiesFrom === 'none') this.hooks.resume(); else this.show(this.citiesFrom); return; }
    if (act.startsWith('as-')) { this.assistClick(act, v); return; }
    if (act === 'c-back') { this.ctl?.leave(); this.show(this.controlsFrom); return; }
    if (act.startsWith('c-') && this.ctl?.click(act, v)) return;
    switch (act) {
      case 'play': this.sp.last = this.mp.last = null; this.show('modes'); break;
      case 'cam-mode': this.camMode = v; this.hooks.camMode?.(v); this.render(); break;
      case 'mirror': this.mirror = v === '1'; this.hooks.mirror?.(this.mirror); this.render(); break;
      case 'home-drive': void this.driveIn(v); break;
      case 'home-city': {
        const cs = this.hooks.cities?.();
        if (!cs) break;
        const i = cs.list.findIndex((c) => c.id === (this.homeCity || cs.current)), n = cs.list.length;
        this.homeCity = cs.list[(i + Number(v) + n) % n].id;
        this.render();
        break;
      }
      case 'city-pick':
        // the first press chooses, the second one goes there; with keys or a pad the focus has already chosen
        if (v === this.cityPick) { this.view.querySelector<HTMLElement>('[data-act="city"]')?.click(); break; }
        this.cityPick = v;
        showCity(this, false);
        break;
      case 'city': void this.goTo(v); break;
      case 'rtab': this.raceTab = v as typeof this.raceTab; this.render(); break;
      case 'ptab': this.profileTab = v as typeof this.profileTab; this.friendNote = ''; this.render(); break;
      case 'race-weather': sel.weather = v as typeof sel.weather; this.save(); this.render(); break;
      case 'race-hour': sel.hour = Number(v); this.save(); this.render(); break;
      case 'shop-pick': this.shopPick = v; this.shopNote = ''; this.render(); break;
      case 'g-tools': this.garageToolsOpen = !this.garageToolsOpen; this.render(); break;
      case 't-reset': case 't-cam': case 't-gear': case 't-full': this.hooks.touchTool?.(act.slice(2) as 'reset' | 'cam' | 'gear' | 'full'); break;
      case 'laylow': this.hooks.layLow?.(); break;
      case 'garage-open': this.garageHideUi = false; this.garageNote = ''; this.show('garage'); this.hooks.preview(); break;
      case 'home': this.show('title'); break;
      // welcome gate (gate.ts): play as a guest, or carry on after signing in / saving the recovery codes of a new account
      case 'gate-guest': markGate('guest'); this.authNote = ''; this.show('title'); break;
      case 'gate-continue': markGate('account'); this.authNote = ''; this.recoveryCodes = []; this.show('title'); break;
      case 'profile-open': this.profileFrom = this.screen === 'profile' ? this.profileFrom : this.screen; this.unameDraft = null; this.unameNote = ''; this.friendNote = ''; if (v) this.profileTab = v as typeof this.profileTab; else if (this.identity.friends.incoming.length) this.profileTab = 'friends'; this.show('profile'); break;
      case 'profile-back': this.show(this.profileFrom); break;
      case 'uname-save': void this.saveName(); break;
      case 'friend-add': void this.friendAct(this.friendDraft, 'add'); break;
      case 'friend-accept': void this.friendAct(v, 'accept'); break;
      case 'friend-remove': void this.friendAct(v, 'remove'); break;
      case 'friend-join': this.joinCode = v; this.setCareer('mp'); this.show('lobby'); this.hooks.partyJoin(v); break;
      case 'shop-open': this.shopNote = ''; this.shopPick = ''; this.shopTab = 'market'; this.show('shop'); break;
      case 'auction-sell-open': this.shopNote = ''; this.shopTab = 'sell'; this.shopPick = sel.car; this.show('shop'); break;
      case 'shop-gear': this.garagePillar = 'driver'; this.garageTab = 'driver'; this.show('garage'); break;
      case 'stab': this.shopTab = v as typeof this.shopTab; this.shopNote = ''; this.shopPick = ''; this.render(); break;
      case 'refresh-lots': this.lotWindowOffset += 1; this.shopNote = ''; this.render(); break;
      case 'buy-live-lot': {
        const lot = this.currentLiveLots().find((x) => x.id === v);
        if (!lot || this.market.boughtDynamicLots.includes(lot.id)) break;
        this.shopNote = '…'; this.render();
        void this.career.buyAuctionCar(lot.carId, lot.priceCr).then((note) => {
          this.shopNote = note;
          if (note.startsWith('✓')) {
            this.market.boughtDynamicLots.push(lot.id);
            recordMarketTrade(this.market, lot.carId, 'buy', lot.priceCr);
            const eng = engineOf(this.nr, lot.carId);
            eng.health = lot.startHealth;
            eng.mileageKm = lot.mileageKm;
            eng.engineKm = lot.mileageKm;
            eng.oilLife = lot.kind === 'salvage' ? 28 : 100;
            eng.lastOilChangeKm = Math.max(0, lot.mileageKm - (lot.kind === 'salvage' ? 4_600 : 1_200));
            eng.lastServiceKm = Math.max(0, lot.mileageKm - (lot.kind === 'salvage' ? 9_500 : 2_000));
            eng.lastMajorServiceKm = Math.max(0, Math.floor(lot.mileageKm / MAJOR_SERVICE_KM) * MAJOR_SERVICE_KM);
            eng.tags = [...lot.tags];
            if (lot.swap) eng.swap = lot.swap;
            if (lot.turbo) eng.turbo = lot.turbo;
            if (lot.manifold) eng.manifold = lot.manifold;
            saveStreetTuning(this.nr);
            if (lot.startDamage > 0.02) recordRaceDamage(this.maint, lot.carId, lot.startDamage, false);
            else repairCarCondition(this.maint, lot.carId);
            saveMaintenance(this.maint);
            sel.car = lot.carId;
            this.save();
            this.hooks.nrChanged?.();
            this.hooks.preview();
          }
          this.render();
        });
        break;
      }
      case 'buy-market-car': {
        const entry = marketEntryOf(this.market, v);
        const price = entry.price;
        this.shopNote = '…'; this.render();
        void this.career.buyAuctionCar(v, price).then((note) => {
          this.shopNote = note;
          if (note.startsWith('✓')) {
            recordMarketTrade(this.market, v, 'buy', price);
            const eng = engineOf(this.nr, v);
            eng.health = 100; eng.oilLife = 100; eng.mileageKm = 420; eng.engineKm = 420;
            eng.lastOilChangeKm = 0; eng.lastServiceKm = 0; eng.lastMajorServiceKm = 0; eng.tags = [];
            saveStreetTuning(this.nr);
            repairCarCondition(this.maint, v);
            saveMaintenance(this.maint);
            sel.car = v;
            this.save();
            this.hooks.nrChanged?.();
            this.hooks.preview();
          }
          this.render();
        });
        break;
      }
      case 'sell-car': {
        const cond = conditionOf(this.maint, v);
        const eng = engineOf(this.nr, v);
        const mods = this.sel.mods[v] ?? { engine: 0, tyres: 0, weight: 0, aero: 0 };
        const ap = appraiseCarForSale(this.market, v, cond, eng, mods);
        this.shopNote = '…'; this.render();
        void this.career.sellAuctionCar(v, ap.netPayout).then((note) => {
          this.shopNote = note;
          if (note.startsWith('✓')) {
            recordMarketTrade(this.market, v, 'sell', ap.netPayout);
            // Reset sold car's mods/engine/damage cleanly so re-buying starts fresh
            delete sel.mods[v];
            eng.swap = 'stock'; eng.turbo = 'stock'; eng.manifold = 'stock';
            eng.health = 100; eng.oilLife = 100; eng.mileageKm = 1_200; eng.engineKm = 1_200;
            eng.lastOilChangeKm = 0; eng.lastServiceKm = 0; eng.lastMajorServiceKm = 0; eng.tags = [];
            saveStreetTuning(this.nr);
            repairCarCondition(this.maint, v);
            saveMaintenance(this.maint);
            this.career.fit(sel);
            this.save();
            this.hooks.nrChanged?.();
            this.hooks.preview();
          }
          this.render();
        });
        break;
      }
      case 'garage-buy-mod': {
        const k = b.dataset.k as ModKey;
        const st = Number(v);
        this.garageNote = '…'; this.render();
        void this.career.buy('mod', `${sel.car}:${k}`, st).then((note) => {
          this.garageNote = note;
          if (note.startsWith('✓')) {
            const m = { ...modsOf(sel) };
            m[k] = st;
            sel.mods[sel.car] = m;
            this.save();
            this.hooks.nrChanged?.();
          }
          this.render();
        });
        break;
      }
      case 'garage-buy-skin': {
        this.garageNote = '…'; this.render();
        void this.career.buy('skin', v).then((note) => {
          this.garageNote = note;
          if (note.startsWith('✓') && this.career.ownsSkin(v)) {
            sel.skin = v;
            const sk = skinOf(v);
            Object.assign(sel.avatarGear, { helmet: sk.helmet, accent: sk.accent, visor: sk.visor, suit: sk.suit, gloves: sk.gloves });
            this.save();
            this.hooks.look();
            this.hooks.partyMe();
          }
          this.render();
        });
        break;
      }
      case 'gpillar': {
        this.garagePillar = v as GaragePillar;
        if (this.garagePillar === 'rides') {
          this.hooks.cam?.(NaN, 0, 0);
        } else {
          const first = GTABS.find((x) => x.pillar === this.garagePillar);
          if (first) {
            this.garageTab = first.id;
            this.tabCam(first.cam);
          }
        }
        this.render();
        break;
      }
      case 'g-cam-cycle': {
        this.garageCamIdx = (this.garageCamIdx + 1) % GARAGE_CAMS.length;
        const c = GARAGE_CAMS[this.garageCamIdx];
        if (c.v === 'orbit') this.hooks.cam?.(NaN, 0, 0);
        else { const [az, el, dist] = c.v.split(',').map(Number); this.hooks.cam?.(az, el, dist); }
        this.render();
        break;
      }
      case 'gtab': { this.garageTab = v; const t = GTABS.find((x) => x.id === v); if (t) { this.garagePillar = t.pillar; this.tabCam(t.cam); } this.render(); break; }
      case 'ci': { const c = customOf(sel).cabin as unknown as Record<string, unknown>, k = b.dataset.k!; c[k] = k === 'stars' ? v === 'true' : v; this.save(); this.hooks.look(); this.render(); break; }
      case 'ci-reset': customOf(sel).cabin = defaultCabin(); this.save(); this.hooks.look(); this.render(); break;
      case 'cv': { const k = b.dataset.k!; this.setView({ [k]: k === 'wheelRange' ? Number(v) : v === 'true' }); this.render(); break; }
      case 'cv-reset': this.setView(defaultView()); this.render(); break;
      case 'cu': {
        const c = customOf(sel), k = b.dataset.k as keyof Custom;
        const val = k === 'livery' || k === 'tint' ? Number(v) : k === 'smokedTails' ? v === 'true' : v;
        (c as unknown as Record<string, unknown>)[k] = val;
        this.save(); this.hooks.look(); this.render();
        break;
      }
      case 'skin': if (this.career.ownsSkin(v)) { sel.skin = v; const sk = skinOf(v); Object.assign(sel.avatarGear, { helmet: sk.helmet, accent: sk.accent, visor: sk.visor, suit: sk.suit, gloves: sk.gloves }); this.save(); this.hooks.look(); this.hooks.partyMe(); this.render(); } break;
      case 'gear': {
        const k = b.dataset.k as keyof AvatarGear;
        if (k) { sel.avatarGear[k] = v; this.save(); this.hooks.look(); this.render(); }
        break;
      }
      case 'gear-match': {
        const paint = paintOf(sel, this.cars);
        const liveryCol = customOf(sel).liveryColor || '#ff2d6a';
        Object.assign(sel.avatarGear, { helmet: paint, accent: liveryCol, suit: paint, gloves: liveryCol, shoes: liveryCol });
        this.save(); this.hooks.look(); this.render();
        break;
      }
      case 'lang': setLang(v as LangCode); this.hooks.language?.(v as LangCode); this.render(); break;
      case 'a11y-cb': this.a11y.colorblind = v as ColorblindMode; this.hooks.accessibility?.(); this.render(); break;
      case 'a11y-scale': this.a11y.uiScale = Number(v) as UiScale; this.hooks.accessibility?.(); this.render(); break;
      case 'simhub': this.simhubOn = v === '1'; this.hooks.simhubToggle?.(this.simhubOn); this.render(); break;
      case 'export-motec': this.hooks.exportMotec?.(); break;
      case 'photo-open': this.hooks.photoMode?.(); break;
      case 'replay-open': this.hooks.replayMode?.(); break;
      case 'carmeet-open': this.hooks.carMeet?.(); break;
      case 'return-freeroam': this.lastResults = null; this.hooks.returnFreeRoam?.(); break;
      case 'cloud-sync': this.hooks.cloudSync?.(); break;
      case 'insure': this.maint.insured = v === '1'; this.hooks.toggleInsurance?.(this.maint.insured); this.render(); break;
      case 'repair-car': this.garageToolsOpen = false; this.hooks.repairCar?.(); this.render(); break;
      case 'report-open': this.reportTarget = v; this.render(); break;
      case 'report-cancel': this.reportTarget = ''; this.render(); break;
      case 'report-send': {
        const cat = b.dataset.k as ReportCategory;
        this.reportTarget = '';
        this.hooks.reportPlayer?.(v, cat);
        this.render();
        break;
      }
      case 'g-hide-ui': this.garageHideUi = !this.garageHideUi; this.render(); break;
      case 'g-ignition': this.hooks.garageIgnition?.(); break;
      case 'g-dyno': this.hooks.garageDyno?.(); break;
      case 'g-lift':
        this.garageLiftActive = !this.garageLiftActive;
        if (this.garageLiftActive) this.garageCraneActive = false;
        this.hooks.garageLift?.(this.garageLiftActive);
        this.render();
        break;
      case 'g-crane':
        this.garageCraneActive = !this.garageCraneActive;
        if (this.garageCraneActive) this.garageLiftActive = false;
        this.hooks.garageCrane?.(this.garageCraneActive);
        this.render();
        break;
      case 'g-open-service': {
        this.garagePillar = 'perf';
        this.garageTab = 'care';
        const t = GTABS.find((x) => x.id === 'care');
        if (t) { const [az, el, dist] = t.cam.split(',').map(Number); this.hooks.cam?.(az, el, dist); }
        this.render();
        break;
      }
      case 'g-rev': this.hooks.garageRev?.(); break;
      case 'g-walk':
        this.garageWalkActive = !this.garageWalkActive;
        if (!this.garageWalkActive) {
          this.garageWalkSeated = false;
          this.garageAvatarDrawerOpen = false;
        }
        this.hooks.garageWalk?.(this.garageWalkActive);
        this.render();
        break;
      case 'g-walk-crouch':
        this.garageWalkCrouchOn = !this.garageWalkCrouchOn;
        this.hooks.garageWalkCrouch?.(this.garageWalkCrouchOn);
        this.render();
        break;
      case 'g-walk-focus':
        this.hooks.garageWalkFocus?.();
        break;
      case 'g-walk-gesture':
        if (v === 'wave' || v === 'agree' || v === 'inspect') this.hooks.garageWalkGesture?.(v);
        break;
      case 'g-car-part':
        if (v === 'doorL' || v === 'doorR' || v === 'hood' || v === 'trunk' || v === 'lights') {
          this.hooks.garageCarPart?.(v);
        }
        break;
      case 'g-car-enter':
        this.garageWalkSeated = !this.garageWalkSeated;
        if (this.garageWalkSeated) this.garageAvatarDrawerOpen = false;
        this.hooks.garageCarEnter?.(this.garageWalkSeated);
        this.render();
        break;
      case 'g-av-open':
        this.garageAvatarDrawerOpen = !this.garageAvatarDrawerOpen;
        if (this.garageAvatarDrawerOpen && this.garageWalkSeated) {
          this.garageWalkSeated = false;
          this.hooks.garageCarEnter?.(false);
        }
        this.hooks.garageAvatarCustomize?.(this.garageAvatarDrawerOpen);
        this.render();
        break;
      case 'g-av-preset': {
        const pr = AVATAR_PRESETS.find((x) => x.id === v);
        if (pr) {
          this.avatarProfile = { ...pr.profile };
          saveDriverAvatarProfile(this.avatarProfile);
          this.hooks.garageAvatarProfile?.(this.avatarProfile);
          this.render();
        }
        break;
      }
      case 'g-av-set': {
        const key = (b.dataset.k ?? '') as keyof DriverAvatarProfile;
        if (key === 'hansDevice') {
          this.avatarProfile = { ...this.avatarProfile, hansDevice: v === '1' };
        } else if (key) {
          this.avatarProfile = { ...this.avatarProfile, presetId: 'custom', [key]: v } as DriverAvatarProfile;
        }
        saveDriverAvatarProfile(this.avatarProfile);
        this.hooks.garageAvatarProfile?.(this.avatarProfile);
        this.render();
        break;
      }
      case 'g-invite': this.hooks.garageInvite?.(); break;
      case 'g-invite-open':
        this.garageHideUi = false;
        this.show('garage');
        this.hooks.preview();
        this.hooks.garageInvite?.();
        break;
      case 'quick-day-race':
        this.sanctionedMode = true;
        this.hooks.sanctionedToggle?.(true);
        sel.mode = 'race';
        this.setCareer('sp');
        this.save();
        this.hooks.play('race');
        break;
      case 'quick-night-race':
        this.sanctionedMode = false;
        this.hooks.sanctionedToggle?.(false);
        sel.mode = 'race';
        this.setCareer('sp');
        this.save();
        this.hooks.play('race');
        break;
      case 'lobby-tab-open':
        this.partyNote = '';
        this.lobbyTab = (v as typeof this.lobbyTab) || 'splits';
        this.setCareer('mp');
        this.show('lobby');
        this.hooks.refreshSchedule?.();
        if (this.lobbyTab !== 'friends') this.hooks.refreshHubTab?.(this.lobbyTab, this.champSeries);
        break;
      case 'g-visit-join': this.hooks.garageVisitJoin?.(); break;
      case 'g-visit-leave': this.hooks.garageVisitLeave?.(); break;
      case 'g-emote': this.hooks.garageEmote?.(v); break;
      case 'nr-walk': this.nr.walkableGarage = v === '1'; if (!this.nr.walkableGarage) this.garageWalkActive = false; this.hooks.nrChanged?.(); this.render(); break;
      case 'nr-stance': {
        const st = stanceOf(this.nr, sel.car);
        const k = b.dataset.k as 'camberFront' | 'camberRear' | 'rideHeightMm' | 'springMul';
        if (k) { st[k] = Number(v); this.hooks.nrChanged?.(); this.render(); }
        break;
      }
      case 'nr-turbo': engineOf(this.nr, sel.car).turbo = v as TurboId; this.hooks.nrChanged?.(); this.render(); break;
      case 'nr-man': engineOf(this.nr, sel.car).manifold = v as ManifoldId; this.hooks.nrChanged?.(); this.render(); break;
      case 'nr-swap': {
        const eng = engineOf(this.nr, sel.car);
        const prevSwap = eng.swap;
        const nextSwap = v as SwapId;
        performEngineSwap(eng, nextSwap);
        this.garageCraneActive = true;
        this.garageLiftActive = false;
        this.hooks.nrChanged?.();
        if (this.hooks.garageServiceAnim) this.hooks.garageServiceAnim('swap', prevSwap, nextSwap);
        else this.hooks.garageRev?.();
        this.render();
        break;
      }
      case 'nr-oil': {
        const eng = engineOf(this.nr, sel.car);
        performOilChange(eng);
        if (this.sp.kind === 'sp' && !this.sp.testingMode) this.sp.penalty(50);
        this.garageLiftActive = true;
        this.garageCraneActive = false;
        this.hooks.garageServiceAnim?.('oil');
        this.hooks.nrChanged?.();
        this.render();
        break;
      }
      case 'nr-service': {
        const eng = engineOf(this.nr, sel.car);
        performMinorService(eng);
        if (this.sp.kind === 'sp' && !this.sp.testingMode) this.sp.penalty(150);
        this.garageLiftActive = true;
        this.garageCraneActive = false;
        this.hooks.garageServiceAnim?.('service');
        this.hooks.nrChanged?.();
        this.render();
        break;
      }
      case 'nr-rebuild': {
        const eng = engineOf(this.nr, sel.car);
        performMajorService(eng);
        if (this.sp.kind === 'sp' && !this.sp.testingMode) this.sp.penalty(350);
        this.garageLiftActive = true;
        this.garageCraneActive = false;
        this.hooks.garageServiceAnim?.('rebuild');
        this.hooks.nrChanged?.();
        this.render();
        break;
      }
      case 'nr-nos': {
        const eng = engineOf(this.nr, sel.car);
        const add = Math.min(NOS_MAX_LITERS - eng.nosLiters, Number(v) || 5);
        if (add > 0.1) {
          eng.nosLiters = Math.min(NOS_MAX_LITERS, eng.nosLiters + add);
          if (this.sp.kind === 'sp') this.sp.penalty(Math.round(add * NOS_PRICE_PER_LITER_XP));
          this.hooks.nrChanged?.();
          this.render();
        }
        break;
      }
      case 'buy-auction': this.hooks.buyAuction?.(v); this.render(); break;
      case 'prestige': this.hooks.prestigeReset?.(); this.render(); break;
      case 'voice-toggle': this.hooks.voiceToggle?.(); break;
      case 'voice-mode': this.hooks.voiceMode?.(v as 'ptt' | 'open'); this.render(); break;
      case 'voice-mute': this.hooks.voiceMutePeer?.(v); this.render(); break;
      case 'voice-block': this.hooks.voiceBlockPeer?.(v); this.render(); break;
      case 'pmatch': this.hooks.publicMatchmake?.(); break;
      case 'official-reg': this.hooks.registerOfficialSeries?.(v); break;
      case 'official-join': this.hooks.joinOfficialSplit?.(v); break;
      case 'official-refresh': if (this.lobbyTab !== 'friends') this.hooks.refreshHubTab?.(this.lobbyTab, this.champSeries); this.hooks.refreshSchedule?.(); break;
      case 'patreon-connect': this.hooks.connectPatreon?.(); break;
      case 'patreon-refresh': this.hooks.refreshSubscription?.(); break;
      case 'lobby-tab':
        this.lobbyTab = (v as typeof this.lobbyTab) || 'splits';
        this.officialNote = this.friendNote = '';
        if (this.lobbyTab === 'friends') void this.identity.loadFriends(); else this.hooks.refreshHubTab?.(this.lobbyTab, this.champSeries);
        this.render();
        break;
      case 'champ-series':
        this.champSeries = v || 'gt3_championship';
        this.hooks.refreshHubTab?.('champs', this.champSeries);
        this.render();
        break;
      case 'team-create':
        if (this.teamNameDraft.trim() && this.teamTagDraft.trim()) {
          this.hooks.createTeam?.(this.teamNameDraft.trim(), this.teamTagDraft.trim());
          this.teamNameDraft = '';
          this.teamTagDraft = '';
        }
        break;
      case 'league-create':
        if (this.leagueNameDraft.trim()) {
          this.hooks.createLeague?.({ name: this.leagueNameDraft.trim(), description: this.leagueDescDraft.trim(), password: this.leaguePassDraft || undefined });
          this.leagueNameDraft = '';
          this.leagueDescDraft = '';
          this.leaguePassDraft = '';
        }
        break;
      case 'league-join':
        if (this.leagueJoinCode.trim()) {
          this.hooks.joinLeague?.(this.leagueJoinCode.trim().toUpperCase(), this.leagueJoinPass || undefined);
          this.leagueJoinPass = '';
        }
        break;
      case 'league-quickjoin':
        this.hooks.joinLeague?.(v, this.leagueJoinPass || undefined);
        break;
      case 'protest-send': {
        const itype = b.dataset.k as 'intentional_wreck' | 'unsafe_rejoin' | 'blocking' | 'ramming' | 'chat_abuse';
        const raceId = this.rankedRes?.raceId ?? '';
        this.reportTarget = '';
        if (raceId) this.hooks.fileProtest?.(raceId, v, itype);
        this.render();
        break;
      }
      case 'use-joker':
        this.hooks.useJoker?.(v);
        break;
      case 'spotter':
        this.spotterOn = v === '1';
        this.hooks.spotterToggle?.(this.spotterOn);
        this.render();
        break;
      case 'auth-register': void this.submitAuth('register'); break;
      case 'auth-login': void this.submitAuth('login'); break;
      case 'auth-2fa-login-cancel':
        this.authNeeds2fa = false;
        this.authTotp = '';
        this.authNote = '';
        this.render();
        break;
      case 'auth-forgot-toggle':
        this.authForgotOpen = !this.authForgotOpen;
        if (this.authForgotOpen && !this.authResetEmail && this.authEmail) this.authResetEmail = this.authEmail;
        if (this.authForgotOpen) { this.authNeeds2fa = false; this.authTotp = ''; }
        this.authNote = '';
        this.render();
        break;
      case 'auth-forgot-send': void this.submitForgotPassword(); break;
      case 'auth-reset-submit': void this.submitResetPassword(); break;
      case 'auth-copy-codes': this.copyRecoveryCodes(); break;
      case 'auth-dismiss-codes':
        this.recoveryCodes = [];
        if (this.screen === 'welcome' && this.mp.profile?.email) { markGate('account'); this.authNote = ''; this.show('title'); }   // codes saved: the gate is done
        else this.render();
        break;
      case 'auth-2fa-setup': void this.start2faSetup(); break;
      case 'auth-2fa-enable': void this.submitEnable2fa(); break;
      case 'auth-2fa-cancel':
        this.totpSetup = null;
        this.totpVerifyCode = '';
        this.render();
        break;
      case 'auth-2fa-disable-toggle':
        this.totpDisableOpen = !this.totpDisableOpen;
        this.totpDisableCode = '';
        if (this.totpDisableOpen) { this.totpSetup = null; this.pwPanelOpen = false; this.delPanelOpen = false; }
        this.render();
        break;
      case 'auth-2fa-disable-submit': void this.submitDisable2fa(); break;
      case 'auth-pw-toggle':
        this.pwPanelOpen = !this.pwPanelOpen;
        this.pwCur = '';
        this.pwNew = '';
        if (this.pwPanelOpen) { this.totpSetup = null; this.totpDisableOpen = false; this.delPanelOpen = false; }
        this.render();
        break;
      case 'auth-pw-submit': void this.submitChangePassword(); break;
      case 'auth-recovery-regen': void this.submitRegenerateRecoveryCodes(); break;
      case 'auth-delete-toggle':
        this.delPanelOpen = !this.delPanelOpen;
        this.delPass = '';
        this.delConfirm = '';
        if (this.delPanelOpen) { this.totpSetup = null; this.totpDisableOpen = false; this.pwPanelOpen = false; }
        this.render();
        break;
      case 'auth-delete-submit': void this.submitDeleteAccount(); break;
      case 'auth-oauth': {
        const prov = v as OAuthProvider;
        if (prov === 'google' || prov === 'github' || prov === 'discord') void this.startOAuthLogin(prov);
        break;
      }
      case 'auth-logout': void this.submitLogout(); break;
      case 'music': this.musicOn = v === '1'; this.hooks.musicToggle?.(this.musicOn); this.render(); break;
      case 'radio-next': this.hooks.radioNext?.(); break;
      case 'audio-engine': {
        const m = v === 'engine_sim' ? 'engine_sim' : 'real_samples';
        this.audioEngineMode = m;
        this.hooks.audioEngineMode?.(m);
        this.render();
        break;
      }
      case 'audio-engine-toggle': {
        const m = this.audioEngineMode === 'real_samples' ? 'engine_sim' : 'real_samples';
        this.audioEngineMode = m;
        this.hooks.audioEngineMode?.(m);
        this.render();
        break;
      }
      case 'spec-class': this.specClass = v === '1'; this.hooks.specClassToggle?.(this.specClass); this.render(); break;
      case 'sanctioned': this.sanctionedMode = v === '1'; this.hooks.sanctionedToggle?.(this.sanctionedMode); this.render(); break;
      case 'mod-sub': {
        const on = toggleModSub(this.modHub, v);
        this.shopNote = on ? `✓ ${L('Installed')}` : '';
        this.render();
        break;
      }
      case 'gfilter': this.carFilter = v as typeof this.carFilter; this.render(); break;
      case 'gsort': this.carSort = v as typeof this.carSort; this.render(); break;
      case 'fav-car': {
        const i = this.favCars.indexOf(v);
        if (i >= 0) this.favCars.splice(i, 1); else this.favCars.push(v);
        try { localStorage.setItem('nr.favcars.v1', JSON.stringify(this.favCars)); } catch { /* blocked */ }
        this.render();
        break;
      }
      case 'cal-go': {
        const ev = WEEKLY_CALENDAR.find((x) => x.dayIdx === Number(v));
        if (ev) this.hooks.launchCalendar?.(ev);
        break;
      }
      case 'ac-go': {
        const l = ACADEMY_LESSONS.find((x) => x.id === v);
        if (l) this.hooks.launchAcademy?.(l);
        break;
      }
      case 'wear-skin': if (this.career.ownsSkin(v)) { sel.skin = v; this.save(); this.hooks.look(); this.hooks.partyMe(); this.render(); } break;
      case 'shop-drive': sel.car = v; this.save(); this.render(); this.hooks.preview(); break;
      case 'buy': {
        const st = b.dataset.stage ? Number(b.dataset.stage) : undefined;
        this.shopNote = '…'; this.render();
        void this.career.buy(b.dataset.kind as 'car' | 'mod' | 'skin', v, st).then((note) => { this.shopNote = note; this.render(); });
        break;
      }
      case 'career': {
        sel.career = v === 'mp' ? 'mp' : 'sp';
        this.career.fit(sel); this.save(); this.shopNote = '';
        if (sel.career === 'mp' && !this.mp.ready) void this.mp.refresh();
        this.render(); this.hooks.preview();
        break;
      }
      case 'recovery': this.recoveryShown = !this.recoveryShown; this.render(); break;
      case 'restore': {
        const code = (document.getElementById('restore') as HTMLInputElement | null)?.value ?? '';
        if (this.cloud.restore(code)) { this.mp.profile = null; this.settingsNote = '✓ Account restored on this device.'; void this.mp.refresh(); } else this.settingsNote = 'That is not a recovery code.';
        this.render();
        break;
      }
      case 'modes': this.show('modes'); break;
      case 'quit-modes': this.lastResults = null; this.hooks.quit('modes'); break;
      case 'lobby': this.partyNote = ''; this.setCareer('mp'); this.show('lobby'); this.hooks.refreshSchedule?.(); break;
      case 'gfx': this.gfx = v as Gfx; this.hooks.gfx(this.gfx); this.render(); break;
      case 'fps-cap': this.fpsCap = v as FpsCap; this.hooks.fpsCap?.(this.fpsCap); this.render(); break;
      case 'bench': this.hooks.bench?.(); break;
      case 'car': sel.car = v; this.save(); this.render(); this.hooks.preview(); break;
      case 'paint': sel.paint[sel.car] = v; this.save(); this.render(); this.hooks.preview(); break;
      case 'finish': sel.finish = v as Finish; this.save(); this.render(); this.hooks.preview(); break;
      case 'look': {
        // one chip sets paint + finish + every part; preview() re-applies the paint and the look uniforms together
        if (applyLookPreset(sel, v)) { this.save(); this.render(); this.hooks.preview(); this.hooks.look(); }
        break;
      }
      case 'mod': { const m = { ...modsOf(sel) }; m[b.dataset.k as ModKey] = Number(v); sel.mods[sel.car] = m; this.save(); this.render(); break; }
      case 'laps': sel.laps = Number(v); this.save(); this.render(); break;
      case 'copmode': sel.copMode = v === '1'; this.save(); this.render(); break;
      case 'ai-preset': {
        if (v === 'adaptive') {
          sel.aiAdaptive = true;
        } else {
          const preset = AI_DIFFICULTY_PRESETS.find((p) => p.id === v);
          if (preset) {
            sel.aiAdaptive = false;
            sel.aiDiff = preset.pct;
          }
        }
        this.save();
        this.hooks.onAiDifficulty?.(sel.aiDiff, sel.aiAdaptive);
        this.render();
        break;
      }
      case 'start-race': sel.mode = 'race'; this.setCareer('sp'); this.save(); this.hooks.play('race'); break;
      case 'start-free': sel.mode = 'free'; this.setCareer('sp'); this.save(); this.hooks.play('free'); break;
      case 'split-layout': this.splitLayout = v === 'vertical' ? 'vertical' : 'horizontal'; this.render(); break;
      case 'split-p2car': this.splitP2Car = v; this.render(); break;
      case 'start-split-race': sel.mode = 'race'; this.setCareer('sp'); this.save(); this.hooks.playSplit?.('race', this.splitLayout, this.splitP2Car); break;
      case 'start-split-free': sel.mode = 'free'; this.setCareer('sp'); this.save(); this.hooks.playSplit?.('free', this.splitLayout, this.splitP2Car); break;
      case 'start-test-free':
        this.sp.setTestingMode(true);
        sel.mode = 'free';
        this.setCareer('sp');
        this.save();
        this.hooks.play('free');
        break;
      case 'start-test-garage':
        this.sp.setTestingMode(true);
        this.setCareer('sp');
        this.save();
        this.show('garage');
        this.hooks.preview();
        break;
      case 'toggle-testing':
        this.sp.setTestingMode(!this.sp.testingMode);
        this.setCareer('sp');
        this.career.fit(sel);
        this.save();
        this.render();
        this.hooks.preview();
        break;
      case 'resume': this.hooks.resume(); break;
      case 'restart': this.hooks.restart(); break;
      case 'quit': this.lastResults = null; this.hooks.quit('title'); break;
      case 'cam': { if (v === 'orbit') { this.hooks.cam?.(NaN, 0, 0); break; } const [az, el, dist] = v.split(',').map(Number); this.hooks.cam?.(az, el, dist); break; }
      // multiplayer
      case 'invite': this.joinCode = this.invite; this.show('lobby'); this.hooks.partyJoin(this.invite); break;
      case 'noinvite': this.invite = ''; this.render(); break;
      case 'pcreate': this.hooks.partyCreate(); break;
      case 'pjoin': this.hooks.partyJoin(this.joinCode); break;
      case 'pleave': this.hooks.partyLeave(); break;
      case 'pmode': this.party && this.hooks.partyMode(v as PartyMode, this.party.laps, this.party.realism, v === 'free' ? false : this.party.copMode); break;
      case 'plaps': this.party && this.hooks.partyMode(this.party.mode, Number(v), this.party.realism, this.party.copMode); break;
      case 'preal': this.party && this.hooks.partyMode(this.party.mode, this.party.laps, v === '1', this.party.copMode); break;
      case 'pcop': this.party && this.hooks.partyMode(this.party.mode, this.party.laps, this.party.realism, v === '1'); break;
      case 'realism': sel.realism = v === '1'; this.save(); this.render(); break;
      case 'spectate': this.hooks.spectate(); break;
      case 'pstart': this.hooks.partyStart(); break;
      case 'plobby': this.hooks.partyLobby(); break;
      case 'prejoin': this.hooks.partyRejoin(); break;
      case 'pcopy': this.copyLink(); break;
      case 'pshare': if (this.party) navigator.share?.({ title: 'OpenGrid party', text: `Join my OpenGrid party (code ${this.party.code})`, url: this.party.link }).catch(() => {}); break;
    }
  }
  private assistClick(act: string, v: string) {
    const a = this.assists;
    if (act === 'as-preset') applyPreset(a, v as Preset);
    else {
      if (act === 'as-sa') a.steeringAssist = v as SteeringAssistLevel;
      if (act === 'as-ba') a.brakingAssist = v as BrakingAssistLevel;
      if (act === 'as-abs') a.abs = v as typeof a.abs;
      if (act === 'as-tc') a.tc = Number(v);
      if (act === 'as-esc') a.stability = v === '1';
      if (act === 'as-cs') a.countersteer = v as typeof a.countersteer;
      if (act === 'as-gb') a.gearbox = v as typeof a.gearbox;
      if (act === 'as-ac') a.autoClutch = v as typeof a.autoClutch;
      if (act === 'as-line') a.line = v as typeof a.line;
      matchPreset(a);
    }
    this.hooks.assists();
    this.render();
  }

  /** Home, "Drive in ...": to that city if it is another one, then onto its streets. */
  private async driveIn(id: string) {
    const cs = this.hooks.cities?.();
    if (cs && id && id !== cs.current && !this.party) await this.hooks.city?.(id);
    if (cs && id && this.hooks.cities?.().current !== id && !this.party) return;   // the switch failed (its message is up)
    this.homeCity = '';
    this.sel.mode = 'free'; this.setCareer('sp'); this.save();
    this.hooks.play('free');
  }
  /** The city selector's main action. From home: drive there. From the race page or the party: back with that city. Else: travel now. */
  private async goTo(id: string) {
    if (this.party && !this.party.isHost && this.screen === 'cities') return;
    const from = this.screen === 'cities' ? this.citiesFrom : 'lobby';
    if (from === 'title') { this.askFullscreen(); await this.driveIn(id); return; }
    await this.hooks.city?.(id);
    if (from === 'modes' || from === 'lobby') this.show(from);
  }

  /** The session about to start belongs to this career: its car / upgrades / gear. */
  private setCareer(k: 'sp' | 'mp') {
    if (this.sel.career === k) return;
    this.sel.career = k;
    this.career.fit(this.sel);
    this.save();
    if (k === 'mp' && !this.mp.ready) void this.mp.refresh();
    this.hooks.preview();
  }

  // ---- welcome gate (gate.ts) ----------------------------------------------------------------------------------------------
  private async liveCheck(u: string) {
    const seq = ++this.unameSeq;
    const local = usernameError(u.trim());
    if (local || !u.trim()) { this.unameNote = u.trim() ? local! : ''; this.paintNote(); return; }
    await new Promise((r) => setTimeout(r, 350));   // typing: ask the server once it pauses
    if (seq !== this.unameSeq) return;
    const why = await this.identity.check(u.trim());
    if (seq !== this.unameSeq) return;
    this.unameNote = why || (this.cloud.available ? '✓ Available' : '');
    this.paintNote();
  }
  /** the note under the username input, without re-rendering (the input keeps its caret) */
  private paintNote() {
    const el = document.getElementById('uname-note');
    if (!el) return;
    el.textContent = this.unameNote;
    el.classList.toggle('bad', !!this.unameNote && !this.unameNote.startsWith('✓'));
  }
  private async saveName() {
    const u = (this.unameDraft ?? this.sel.name).trim();
    this.unameBusy = true; this.render();
    const why = await this.identity.pick(u);
    this.unameBusy = false;
    if (why) { this.unameNote = why; this.render(); return; }
    this.unameDraft = null;
    this.unameNote = this.identity.note || '✓ Saved';
    this.hooks.partyMe();
    this.render();
  }
  private async friendAct(u: string, action: 'add' | 'accept' | 'remove') {
    if (!u.trim()) return;
    this.friendNote = await this.identity.friend(u, action);
    if (action === 'add' && this.friendNote.startsWith('✓')) this.friendDraft = '';
    this.render();
  }
  private resetSecurityPanels() {
    this.authNeeds2fa = false;
    this.authTotp = '';
    this.authForgotOpen = false;
    this.authResetCode = '';
    this.authResetPass = '';
    this.totpSetup = null;
    this.totpVerifyCode = '';
    this.totpDisableOpen = false;
    this.totpDisableCode = '';
    this.pwPanelOpen = false;
    this.pwCur = '';
    this.pwNew = '';
    this.delPanelOpen = false;
    this.delPass = '';
    this.delConfirm = '';
  }

  private async submitAuth(kind: 'register' | 'login') {
    if (this.authBusy || !this.cloud.available) return;
    this.authBusy = true;
    this.authNote = kind === 'register' ? 'Saving account…' : (this.authNeeds2fa ? 'Verifying 2FA code…' : 'Signing in…');
    this.render();
    try {
      if (kind === 'register') {
        // a first-time player has no valid username yet (the default name is reserved and the server rejects it): send one only when valid
        const wanted = this.identity.claimed ? '' : (this.unameDraft ?? this.sel.name).trim();
        const res = await this.cloud.registerEmail(this.authEmail, this.authPass, wanted && !usernameError(wanted) ? wanted : undefined);
        this.mp.profile = res.profile;
        if (res.profile.username) { this.sel.name = res.profile.username; this.save(); }
        this.authPass = '';
        this.resetSecurityPanels();
        if (res.recoveryCodes?.length) this.recoveryCodes = res.recoveryCodes;
        this.authNote = `✓ Account saved for ${res.profile.email ?? this.authEmail} — works across Web & UE 5.8!`;
        void this.mp.refresh();
        void this.identity.sync(res.profile);
        this.gatePassed();
      } else {
        const res = await this.cloud.loginEmail(this.authEmail, this.authPass, this.authNeeds2fa ? this.authTotp.trim() : undefined);
        if (res.requires2fa) {
          this.authNeeds2fa = true;
          this.authTotp = '';
          this.authNote = 'Enter the 6-digit code from your authenticator app (or an 8-character backup code).';
        } else {
          this.mp.profile = res.profile;
          if (res.profile.username) { this.sel.name = res.profile.username; this.save(); }
          this.authPass = '';
          this.resetSecurityPanels();
          this.authNote = `✓ Welcome back, ${res.profile.name}!`;
          void this.mp.refresh();
          void this.identity.sync(res.profile);
          this.gatePassed();
        }
      }
    } catch (e) {
      this.authNote = (e as Error).message || 'Authentication failed.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitForgotPassword() {
    if (this.authBusy || !this.cloud.available) return;
    const email = this.authResetEmail.trim();
    if (!email) { this.authNote = 'Enter your account email address first.'; this.render(); return; }
    this.authBusy = true;
    this.authNote = 'Requesting password reset code…';
    this.render();
    try {
      const r = await this.cloud.forgotPassword(email);
      this.authNote = r.message
        ? (r.emailSent ? `✓ ${r.message}` : r.message)
        : (r.emailSent ? '✓ Reset code sent! Check your email inbox.' : 'Enter one of your saved 8-character recovery codes below to reset your password.');
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not request password reset.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitResetPassword() {
    if (this.authBusy || !this.cloud.available) return;
    const email = this.authResetEmail.trim();
    const code = this.authResetCode.trim();
    const pw = this.authResetPass;
    if (!email || !code || !pw) {
      this.authNote = 'Enter your email, reset/recovery code, and new password (8+ chars).';
      this.render();
      return;
    }
    this.authBusy = true;
    this.authNote = 'Resetting password…';
    this.render();
    try {
      const res = await this.cloud.resetPassword(email, code, pw);
      this.mp.profile = res.profile;
      if (res.profile.username) { this.sel.name = res.profile.username; this.save(); }
      this.authEmail = email;
      this.authPass = '';
      this.resetSecurityPanels();
      this.authNote = `✓ Password reset! Signed in as ${res.profile.name}.`;
      void this.mp.refresh();
      void this.identity.sync(res.profile);
      this.gatePassed();
    } catch (e) {
      this.authNote = (e as Error).message || 'Password reset failed.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async start2faSetup() {
    if (this.authBusy || !this.cloud.available) return;
    this.authBusy = true;
    this.authNote = 'Generating 2FA secret…';
    this.render();
    try {
      this.totpDisableOpen = false;
      this.pwPanelOpen = false;
      this.delPanelOpen = false;
      this.totpSetup = await this.cloud.setup2fa();
      this.totpVerifyCode = '';
      this.authNote = 'Scan the QR code in your authenticator app (generated locally in your browser) and enter the 6-digit code.';
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not start 2FA setup.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitEnable2fa() {
    if (this.authBusy || !this.cloud.available) return;
    const code = this.totpVerifyCode.trim();
    if (!code) { this.authNote = 'Enter the 6-digit code from your authenticator app.'; this.render(); return; }
    this.authBusy = true;
    this.authNote = 'Verifying 2FA code…';
    this.render();
    try {
      const res = await this.cloud.enable2fa(code);
      if (res.profile) this.mp.profile = res.profile;
      else if (this.mp.profile) this.mp.profile = { ...this.mp.profile, totpEnabled: true };
      this.totpSetup = null;
      this.totpVerifyCode = '';
      if (res.backupCodes?.length) this.recoveryCodes = res.backupCodes;
      this.authNote = '✓ Authenticator 2FA enabled! Save your 8 backup codes below.';
      void this.mp.refresh();
    } catch (e) {
      this.authNote = (e as Error).message || 'Invalid 2FA code.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitDisable2fa() {
    if (this.authBusy || !this.cloud.available) return;
    const code = this.totpDisableCode.trim();
    if (!code) { this.authNote = 'Enter your 6-digit authenticator code or a backup code.'; this.render(); return; }
    this.authBusy = true;
    this.authNote = 'Disabling 2FA…';
    this.render();
    try {
      const res = await this.cloud.disable2fa(code);
      if (res.profile) this.mp.profile = res.profile;
      else if (this.mp.profile) this.mp.profile = { ...this.mp.profile, totpEnabled: false };
      this.totpDisableOpen = false;
      this.totpDisableCode = '';
      this.authNote = '✓ Authenticator 2FA disabled.';
      void this.mp.refresh();
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not disable 2FA.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitChangePassword() {
    if (this.authBusy || !this.cloud.available) return;
    const hasPw = Boolean(this.mp.profile?.hasPassword);
    if (hasPw && !this.pwCur) { this.authNote = 'Enter your current password.'; this.render(); return; }
    if (this.pwNew.length < 8) { this.authNote = 'New password must be at least 8 characters.'; this.render(); return; }
    this.authBusy = true;
    this.authNote = hasPw ? 'Updating password…' : 'Setting password…';
    this.render();
    try {
      await this.cloud.changePassword(hasPw ? this.pwCur : '', this.pwNew);
      if (this.mp.profile) this.mp.profile = { ...this.mp.profile, hasPassword: true };
      this.pwPanelOpen = false;
      this.pwCur = '';
      this.pwNew = '';
      this.authNote = '✓ Password updated! Your session token was securely rotated.';
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not update password.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitRegenerateRecoveryCodes() {
    if (this.authBusy || !this.cloud.available) return;
    this.authBusy = true;
    this.authNote = 'Generating fresh recovery codes…';
    this.render();
    try {
      const res = await this.cloud.regenerateRecoveryCodes();
      this.recoveryCodes = res.recoveryCodes ?? [];
      this.authNote = '✓ Generated 8 new one-time recovery codes (previous codes invalidated).';
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not regenerate recovery codes.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private async submitDeleteAccount() {
    if (this.authBusy || !this.cloud.available) return;
    if (this.delConfirm.trim() !== 'DELETE') {
      this.authNote = 'Type DELETE in all caps to confirm permanent account deletion.';
      this.render();
      return;
    }
    this.authBusy = true;
    this.authNote = 'Deleting account…';
    this.render();
    try {
      await this.cloud.deleteAccount(this.delConfirm.trim(), this.delPass || undefined);
      this.mp.profile = null;
      this.authEmail = '';
      this.authPass = '';
      this.recoveryCodes = [];
      this.resetSecurityPanels();
      this.authNote = '✓ Account permanently deleted on this service.';
    } catch (e) {
      this.authNote = (e as Error).message || 'Could not delete account.';
    } finally {
      this.authBusy = false;
      this.render();
    }
  }

  private copyRecoveryCodes() {
    if (!this.recoveryCodes.length) return;
    const text = this.recoveryCodes.join('\n');
    const done = (ok: boolean) => {
      this.authNote = ok ? '✓ Copied all 8 recovery codes to clipboard.' : 'Select and copy the codes manually.';
      this.render();
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
    else done(false);
  }

  private async submitLogout() {
    if (this.authBusy) return;
    this.authBusy = true;
    await this.cloud.logout();
    this.mp.profile = null;
    this.authPass = '';
    this.recoveryCodes = [];
    this.resetSecurityPanels();
    this.authNote = 'Signed out on this device.';
    this.authBusy = false;
    clearGate();            // signing out brings the welcome screen back (guest / log in / sign up)
    this.show('welcome');
  }

  /** Signed in or signed up from the welcome screen: on to the title. A brand-new account first has to see its one-time
   *  recovery codes, so then the gate stays up (its Continue button moves on). */
  private gatePassed() {
    if (this.screen !== 'welcome') return;
    markGate('account');
    if (this.recoveryCodes.length) return;
    this.authNote = '';
    this.show('title');
  }

  private async startOAuthLogin(provider: OAuthProvider) {
    if (this.authBusy) return;
    const inIframe = (() => { try { return window.self !== window.top; } catch { return true; } })();
    // Open popup synchronously inside the user gesture before any await so popup blockers never block it.
    const popup = inIframe
      ? window.open('about:blank', 'opengrid_oauth', 'width=540,height=680,menubar=no,toolbar=no,status=no')
      : null;

    this.authBusy = true;
    const label = BRAND_NAME[provider];
    this.authNote = inIframe ? `Complete ${label} sign-in in the popup window…` : `Connecting to ${label}…`;
    this.render();

    try {
      const { url: authUrl, ticket } = await this.cloud.startOAuthSession(provider, undefined, inIframe);
      if (!inIframe) {
        location.href = authUrl;
        return;
      }
      if (popup && !popup.closed) {
        popup.location.href = authUrl;
        try { popup.focus(); } catch { /* ignore */ }
      } else {
        // Fallback if browser blocked the popup: try opening directly in a new tab
        const tab = window.open(authUrl, '_blank', 'noopener');
        if (!tab) {
          this.authNote = `Popup blocked — allow popups for this page to sign in with ${label}, or use Email + Password below.`;
          this.authBusy = false;
          this.render();
          return;
        }
      }

      // Listen for BOTH instant postMessage (when window.opener survives) AND one-time ticket polling
      // (when itch.io SharedArrayBuffer / COOP severs window.opener cross-origin).
      const cloudOrigin = (() => { try { return new URL(this.cloud.base).origin; } catch { return ''; } })();
      const result = await new Promise<{ code: string; provider: OAuthProvider } | null>((resolve) => {
        let settled = false;
        let pollTimer = 0;
        const deadline = Date.now() + 180_000;
        const finish = (val: { code: string; provider: OAuthProvider } | null) => {
          if (settled) return;
          settled = true;
          window.removeEventListener('message', onMsg);
          clearInterval(pollTimer);
          resolve(val);
        };
        const onMsg = (ev: MessageEvent) => {
          if (cloudOrigin && ev.origin !== cloudOrigin) return;
          const d = ev.data as { type?: string; code?: string; provider?: string } | null;
          if (d?.type === 'og_auth' && typeof d.code === 'string' && d.code) {
            const p = (d.provider === 'google' || d.provider === 'github' || d.provider === 'discord') ? d.provider : provider;
            finish({ code: d.code, provider: p });
          }
        };
        window.addEventListener('message', onMsg);

        pollTimer = window.setInterval(() => {
          if (settled) return;
          if (Date.now() > deadline) { finish(null); return; }
          if (ticket) {
            void this.cloud.pollOAuthTicket(ticket).then((r) => {
              if (r.ready && r.code) {
                finish({ code: r.code, provider: r.provider ?? provider });
              }
            }).catch(() => { /* keep polling */ });
          } else if (popup && popup.closed) {
            finish(null);
          }
        }, 1500);
      });

      if (result && this.cloud.restore(result.code)) {
        this.cloud.oauthSignedInProvider = result.provider;
        await this.mp.refresh();
        this.authNote = `✓ Signed in with ${BRAND_NAME[result.provider]}.`;
        this.authBusy = false;
        this.gatePassed();
        this.render();
      } else {
        this.authNote = `${label} sign-in did not complete. Try again or sign in with Email + Password.`;
        this.authBusy = false;
        this.render();
      }
    } catch (e) {
      if (popup && !popup.closed) { try { popup.close(); } catch { /* ignore */ } }
      this.authNote = e instanceof Error ? e.message : `Could not start ${label} login.`;
      this.authBusy = false;
      this.render();
    }
  }

  private copyLink() {
    if (!this.party) return;
    const link = this.party.link;
    const done = (ok: boolean) => { this.partyNote = ok ? 'Copied the invite link. Send it to your friends.' : 'Select the link and copy it.'; this.render(); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(link).then(() => done(true), () => done(false));
    else { (document.getElementById('plink') as HTMLInputElement | null)?.select(); done(document.execCommand?.('copy') ?? false); }
  }
  private setView(v: Partial<CockpitView>) { this.cockpitView = cleanView({ ...this.cockpitView, ...v }); this.hooks.cockpit?.(this.cockpitView); }
  private input(e: Event) {
    const t = e.target as HTMLInputElement;
    if (t.dataset.ci) { (customOf(this.sel).cabin as unknown as Record<string, unknown>)[t.dataset.ci] = t.type === 'range' ? Number(t.value) : t.value; this.save(); this.hooks.look(); return; }
    if (t.dataset.cv) { this.setView({ [t.dataset.cv]: Number(t.value) }); return; }
    if (t.id === 'custom') { this.sel.paint[this.sel.car] = t.value; this.hooks.preview(); }   // live while dragging
    if (t.id === 'joincode') { const c = cleanCode(t.value); if (c !== t.value) t.value = c; this.joinCode = c; }
    if (t.id === 'uname') { this.unameDraft = t.value; void this.liveCheck(t.value); }
    if (t.id === 'fadd') this.friendDraft = t.value;
    if (t.id === 'auth-email') this.authEmail = t.value;
    if (t.id === 'auth-pass') this.authPass = t.value;
    if (t.id === 'auth-totp') this.authTotp = t.value;
    if (t.id === 'auth-reset-email') this.authResetEmail = t.value;
    if (t.id === 'auth-reset-code') this.authResetCode = t.value;
    if (t.id === 'auth-reset-pass') this.authResetPass = t.value;
    if (t.id === 'auth-2fa-verify') this.totpVerifyCode = t.value;
    if (t.id === 'auth-2fa-disable-code') this.totpDisableCode = t.value;
    if (t.id === 'auth-pw-cur') this.pwCur = t.value;
    if (t.id === 'auth-pw-new') this.pwNew = t.value;
    if (t.id === 'auth-del-pass') this.delPass = t.value;
    if (t.id === 'auth-del-confirm') this.delConfirm = t.value;
    if (t.id === 'team-name') this.teamNameDraft = t.value;
    if (t.id === 'team-tag') this.teamTagDraft = t.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (t.id === 'lg-name') this.leagueNameDraft = t.value;
    if (t.id === 'lg-desc') this.leagueDescDraft = t.value;
    if (t.id === 'lg-pass') this.leaguePassDraft = t.value;
    if (t.id === 'g-av-num') {
      const clean = t.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 2);
      if (clean !== t.value) t.value = clean;
      this.avatarProfile = { ...this.avatarProfile, driverNumber: clean || '07' };
      saveDriverAvatarProfile(this.avatarProfile);
      this.hooks.garageAvatarProfile?.(this.avatarProfile);
    }
    if (t.id === 'lg-jcode') this.leagueJoinCode = cleanCode(t.value);
    if (t.id === 'lg-jpass') this.leagueJoinPass = t.value;
    if (t.id === 'ai-diff-slider') {
      const pct = Math.max(60, Math.min(110, Math.round(Number(t.value) || 88)));
      this.sel.aiDiff = pct;
      this.sel.aiAdaptive = false;
      const valEl = document.getElementById('ai-diff-val');
      if (valEl) {
        valEl.textContent = `${pct} %`;
      }
      const descEl = document.getElementById('ai-diff-desc');
      if (descEl) {
        descEl.textContent = rivalFigures(difficultyProfile(pct));
      }
      this.hooks.onAiDifficulty?.(this.sel.aiDiff, this.sel.aiAdaptive);
      return;
    }
    if (t.type === 'range') this.ctl?.slide(t);
  }
  private change(e: Event) {
    { const t = e.target as HTMLInputElement; if (t.dataset.ci || t.dataset.cv) { this.render(); return; } }
    const t = e.target as HTMLInputElement;
    if (t.id === 'custom') { this.save(); this.render(); }
    if (t.id === 'ai-diff-slider') {
      const pct = Math.max(60, Math.min(110, Math.round(Number(t.value) || 88)));
      this.sel.aiDiff = pct;
      this.sel.aiAdaptive = false;
      this.save();
      this.hooks.onAiDifficulty?.(this.sel.aiDiff, this.sel.aiAdaptive);
      this.render();
    }
  }
}
