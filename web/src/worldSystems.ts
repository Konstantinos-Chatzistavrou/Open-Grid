// Apache-2.0 — OpenGrid Web World Systems Bridge (Story Campaign, Physics Upgrade Shop,
// Setup Presets, Pit Strategy, Crew Chief Spotter & 19-City Districts backed by C++20 rs_core.wasm).
import {
  applyPitServiceWasm,
  applySetupPresetWasm,
  applyUpgradeToCarWasm,
  evaluateCrewChiefWasm,
  evaluateUpgradeWasm,
  getCampaignStateWasm,
  loadCampaignSaveWasm,
  loadCampaignWasm,
  recordCampaignResultWasm,
  selectCampaignSponsorWasm,
  type CrewCalloutEvent,
  type UpgradeBuildInput,
  type UpgradePiSummary,
} from './physics/core';

const SAVE_KEY = 'og.campaign.save.v1';

export interface WebWorldCatalog {
  campaign: Record<string, unknown>;
  partsShop: Record<string, unknown>;
  liveries: Record<string, unknown>;
  spotterLines: Record<string, unknown>;
  cityDistricts: Record<string, unknown>;
}

export class WebWorldSystems {
  catalog: WebWorldCatalog | null = null;
  loaded = false;

  async init(baseUrl = '/assets/world'): Promise<boolean> {
    try {
      const [campaign, partsShop, liveries, spotterLines, cityDistricts] = await Promise.all([
        fetch(`${baseUrl}/campaign_main.json`).then((r) => r.json()),
        fetch(`${baseUrl}/parts_shop.json`).then((r) => r.json()),
        fetch(`${baseUrl}/livery_presets.json`).then((r) => r.json()),
        fetch(`${baseUrl}/spotter_and_crew.json`).then((r) => r.json()),
        fetch(`${baseUrl}/city_districts.json`).then((r) => r.json()),
      ]);
      this.catalog = { campaign, partsShop, liveries, spotterLines, cityDistricts };
      this.loaded = loadCampaignWasm(JSON.stringify(campaign));
      const saved = localStorage.getItem(SAVE_KEY);
      if (this.loaded && saved) {
        loadCampaignSaveWasm(saved);
      }
      return this.loaded;
    } catch {
      return false;
    }
  }

  campaignState(): Record<string, unknown> {
    return getCampaignStateWasm();
  }

  selectSponsor(sponsorId: string): boolean {
    const ok = selectCampaignSponsorWasm(sponsorId);
    if (ok) this.persistSave();
    return ok;
  }

  finishChapter(chapterId: string, finishPos: number, incidents = 0, clean = true): Record<string, unknown> {
    const out = recordCampaignResultWasm(chapterId, finishPos, incidents, clean);
    this.persistSave();
    return out;
  }

  previewUpgrade(carJson: string, build: UpgradeBuildInput): UpgradePiSummary {
    return evaluateUpgradeWasm(carJson, build);
  }

  applyUpgrade(carId: number, build: UpgradeBuildInput): UpgradePiSummary {
    return applyUpgradeToCarWasm(carId, build);
  }

  applySetupPreset(carId: number, preset: 'safe' | 'aggressive' | 'wet'): boolean {
    const code = preset === 'safe' ? 0 : preset === 'aggressive' ? 1 : 2;
    return applySetupPresetWasm(carId, code);
  }

  pitStop(carId: number, compound: 0 | 1 | 2 | 3 | 4, targetFuelL: number, changeTyres = true, repairDamage01 = 0): number {
    return applyPitServiceWasm(carId, compound, targetFuelL, changeTyres, repairDamage01);
  }

  pollCrewChief(carId: number, simTimeS: number, roadWaterMm = 0, sectorYellow = false, heatLevel = 0, bossClose = false): CrewCalloutEvent | null {
    return evaluateCrewChiefWasm(carId, simTimeS, roadWaterMm, sectorYellow, heatLevel, bossClose);
  }

  private persistSave(): void {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(getCampaignStateWasm()));
    } catch { /* storage blocked */ }
  }
}
