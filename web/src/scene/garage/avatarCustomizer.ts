// Real Photorealistic Human Driver Avatar Profile, Catalog & Persistence (Open Grid).
// Powered by MIT-licensed Google/UCF VALID 114-bone rigged real human GLB models
// (4 bundled offline local models in web/public/assets/avatars/ + 10 additional diverse
// real humans streamed on-demand via jsDelivr CDN with automatic offline fallback).
import type { AvatarGear } from '../../carMeet';

export type HelmetMode = 'off' | 'visor_up' | 'closed';
export type HelmetFinish = 'gloss' | 'carbon' | 'matte';
export type BodyBuild = 'lean' | 'athletic' | 'broad';

export interface RealHumanModelOption {
  id: string;
  name: string;
  tag: string;
  gender: 'M' | 'F';
  outfit: 'Racing Coveralls' | 'Street';
  /** Bundled local asset path (works 100% offline) OR remote CDN relative path */
  localPath?: string;
  cdnPath?: string;
}

const VALID_CDN_BASE = 'https://cdn.jsdelivr.net/gh/c-frame/valid-avatars-glb@c539a28/';

export const REAL_HUMAN_MODELS: RealHumanModelOption[] = [
  // 4 bundled instant-offline real humans (MIT, web/public/assets/avatars/)
  { id: 'driver_m_util', name: 'Alex', tag: 'Pro Coveralls', gender: 'M', outfit: 'Racing Coveralls', localPath: 'assets/avatars/driver_m_util.glb' },
  { id: 'driver_f_util', name: 'Mei', tag: 'Pro Coveralls', gender: 'F', outfit: 'Racing Coveralls', localPath: 'assets/avatars/driver_f_util.glb' },
  { id: 'driver_m_street', name: 'Marcus', tag: 'Street Racer', gender: 'M', outfit: 'Street', localPath: 'assets/avatars/driver_m_street.glb' },
  { id: 'driver_f_street', name: 'Elena', tag: 'Street Racer', gender: 'F', outfit: 'Street', localPath: 'assets/avatars/driver_f_street.glb' },
  // 10 additional diverse MIT VALID real humans (loaded on-demand from jsDelivr CDN)
  { id: 'valid_black_m_util', name: 'Darius', tag: 'Pro Coveralls', gender: 'M', outfit: 'Racing Coveralls', cdnPath: 'avatars/Black/Black_M_1_Util.glb' },
  { id: 'valid_hisp_m_util', name: 'Mateo', tag: 'Pro Coveralls', gender: 'M', outfit: 'Racing Coveralls', cdnPath: 'avatars/Hispanic/Hispanic_M_1_Util.glb' },
  { id: 'valid_asian_m_util', name: 'Kenji', tag: 'Pro Coveralls', gender: 'M', outfit: 'Racing Coveralls', cdnPath: 'avatars/Asian/Asian_M_1_Util.glb' },
  { id: 'valid_mena_m_util', name: 'Tariq', tag: 'Pro Coveralls', gender: 'M', outfit: 'Racing Coveralls', cdnPath: 'avatars/MENA/MENA_M_1_Util.glb' },
  { id: 'valid_white_f_util', name: 'Clara', tag: 'Pro Coveralls', gender: 'F', outfit: 'Racing Coveralls', cdnPath: 'avatars/White/White_F_1_Util.glb' },
  { id: 'valid_black_f_util', name: 'Zara', tag: 'Pro Coveralls', gender: 'F', outfit: 'Racing Coveralls', cdnPath: 'avatars/Black/Black_F_1_Util.glb' },
  { id: 'valid_hisp_f_util', name: 'Sofia', tag: 'Pro Coveralls', gender: 'F', outfit: 'Racing Coveralls', cdnPath: 'avatars/Hispanic/Hispanic_F_1_Util.glb' },
  { id: 'valid_mena_f_casual', name: 'Layla', tag: 'Street Racer', gender: 'F', outfit: 'Street', cdnPath: 'avatars/MENA/MENA_F_1_Casual.glb' },
  { id: 'valid_white_m_casual', name: 'Lucas', tag: 'Street Racer', gender: 'M', outfit: 'Street', cdnPath: 'avatars/White/White_M_1_Casual.glb' },
  { id: 'valid_asian_m_casual', name: 'Ren', tag: 'Street Racer', gender: 'M', outfit: 'Street', cdnPath: 'avatars/Asian/Asian_M_1_Casual.glb' },
];

export function getHumanModelUrl(modelId: string, pubUrl: (p: string) => string): string {
  const entry = REAL_HUMAN_MODELS.find((m) => m.id === modelId) ?? REAL_HUMAN_MODELS[0];
  if (entry.localPath) return pubUrl(entry.localPath);
  if (entry.cdnPath) return VALID_CDN_BASE + entry.cdnPath;
  return pubUrl('assets/avatars/driver_m_util.glb');
}

export interface DriverAvatarProfile {
  presetId: string;
  humanModelId: string;
  helmetMode: HelmetMode;
  helmetFinish: HelmetFinish;
  helmetColor: string;
  visorTint: string;
  accentColor: string;
  outfitTint: string;
  hairTint: string;
  build: BodyBuild;
  heightScale: number;
  hansDevice: boolean;
  // Legacy fields kept for backwards compatibility with CarMeetHub / AvatarGear
  suitColor: string;
  glovesColor: string;
  bootsColor: string;
  skinTone: string;
  hairStyle: string;
  hairColor: string;
  eyeColor: string;
  driverNumber: string;
}

export const OUTFIT_TINTS: Array<{ name: string; hex: string }> = [
  { name: 'Natural Original', hex: '#ffffff' },
  { name: 'Stealth Slate', hex: '#a8b2c4' },
  { name: 'Warm Sand', hex: '#f2dec6' },
  { name: 'Crimson Tint', hex: '#f0b8be' },
  { name: 'Cobalt Tint', hex: '#b8d0f2' },
  { name: 'Emerald Tint', hex: '#bce8d4' },
];

export const HAIR_TINTS: Array<{ name: string; hex: string }> = [
  { name: 'Natural Original', hex: '#ffffff' },
  { name: 'Jet Dark', hex: '#404046' },
  { name: 'Warm Chestnut', hex: '#c89b78' },
  { name: 'Golden Blonde', hex: '#f5d9a8' },
  { name: 'Silver Ash', hex: '#cbd5e1' },
  { name: 'Copper Red', hex: '#d87c5a' },
];

export const VISOR_TINTS: Array<{ name: string; hex: string }> = [
  { name: 'Dark Smoke', hex: '#0b1018' },
  { name: 'Gold Iridium', hex: '#d4a024' },
  { name: 'Blue Mirror', hex: '#1e64c8' },
  { name: 'Crimson Chrome', hex: '#b81d38' },
  { name: 'Emerald Mirror', hex: '#188868' },
  { name: 'Clear Anti-Fog', hex: '#9eb6cc' },
];

export const SUIT_SWATCHES: string[] = [
  '#f2f5f9', '#1a1f2b', '#b91c1c', '#1d4ed8', '#047857',
  '#d97706', '#6d28d9', '#111318', '#0f766e', '#be185d',
];

export const ACCENT_SWATCHES: string[] = [
  '#ff1f4b', '#00e5ff', '#facc15', '#22c55e', '#f97316',
  '#ffffff', '#a855f7', '#38bdf8', '#fb7185', '#10b981',
];

export const AVATAR_PRESETS: Array<{ id: string; name: string; profile: DriverAvatarProfile }> = [
  {
    id: 'paddock_pro',
    name: 'Alex · Paddock',
    profile: {
      presetId: 'paddock_pro',
      humanModelId: 'driver_m_util',
      helmetMode: 'off',
      helmetFinish: 'gloss',
      helmetColor: '#f2f5f9',
      visorTint: '#1e64c8',
      accentColor: '#ff1f4b',
      outfitTint: '#ffffff',
      hairTint: '#ffffff',
      build: 'athletic',
      heightScale: 1.0,
      hansDevice: false,
      suitColor: '#1a1f2b',
      glovesColor: '#ff1f4b',
      bootsColor: '#111318',
      skinTone: '#cf9872',
      hairStyle: 'fade',
      hairColor: '#342218',
      eyeColor: '#5c3c22',
      driverNumber: '07',
    },
  },
  {
    id: 'mei_factory',
    name: 'Mei · Factory GT',
    profile: {
      presetId: 'mei_factory',
      humanModelId: 'driver_f_util',
      helmetMode: 'off',
      helmetFinish: 'carbon',
      helmetColor: '#1a1f2b',
      visorTint: '#d4a024',
      accentColor: '#00e5ff',
      outfitTint: '#ffffff',
      hairTint: '#ffffff',
      build: 'athletic',
      heightScale: 0.96,
      hansDevice: false,
      suitColor: '#1a1f2b',
      glovesColor: '#00e5ff',
      bootsColor: '#111318',
      skinTone: '#e5b899',
      hairStyle: 'ponytail',
      hairColor: '#14151a',
      eyeColor: '#5c3c22',
      driverNumber: '23',
    },
  },
  {
    id: 'marcus_street',
    name: 'Marcus · Street',
    profile: {
      presetId: 'marcus_street',
      humanModelId: 'driver_m_street',
      helmetMode: 'off',
      helmetFinish: 'matte',
      helmetColor: '#111318',
      visorTint: '#0b1018',
      accentColor: '#facc15',
      outfitTint: '#ffffff',
      hairTint: '#ffffff',
      build: 'broad',
      heightScale: 1.03,
      hansDevice: false,
      suitColor: '#111318',
      glovesColor: '#111318',
      bootsColor: '#111318',
      skinTone: '#8b5a3c',
      hairStyle: 'crew',
      hairColor: '#14151a',
      eyeColor: '#5c3c22',
      driverNumber: '01',
    },
  },
  {
    id: 'elena_touge',
    name: 'Elena · Midnight',
    profile: {
      presetId: 'elena_touge',
      humanModelId: 'driver_f_street',
      helmetMode: 'off',
      helmetFinish: 'gloss',
      helmetColor: '#b91c1c',
      visorTint: '#b81d38',
      accentColor: '#ffffff',
      outfitTint: '#ffffff',
      hairTint: '#ffffff',
      build: 'lean',
      heightScale: 0.96,
      hansDevice: false,
      suitColor: '#b91c1c',
      glovesColor: '#ffffff',
      bootsColor: '#111318',
      skinTone: '#cf9872',
      hairStyle: 'wavy',
      hairColor: '#342218',
      eyeColor: '#5c3c22',
      driverNumber: '86',
    },
  },
  {
    id: 'race_ready_helmet',
    name: 'Grid Ready (Helmet)',
    profile: {
      presetId: 'race_ready_helmet',
      humanModelId: 'driver_m_util',
      helmetMode: 'visor_up',
      helmetFinish: 'carbon',
      helmetColor: '#1a1f2b',
      visorTint: '#d4a024',
      accentColor: '#ff1f4b',
      outfitTint: '#ffffff',
      hairTint: '#ffffff',
      build: 'athletic',
      heightScale: 1.0,
      hansDevice: true,
      suitColor: '#1a1f2b',
      glovesColor: '#ff1f4b',
      bootsColor: '#111318',
      skinTone: '#cf9872',
      hairStyle: 'fade',
      hairColor: '#342218',
      eyeColor: '#5c3c22',
      driverNumber: '07',
    },
  },
];

export const DEFAULT_AVATAR_PROFILE: DriverAvatarProfile = { ...AVATAR_PRESETS[0].profile };

const STORAGE_KEY = 'og.avatar.v3';

export function loadDriverAvatarProfile(): DriverAvatarProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AVATAR_PROFILE };
    const parsed = JSON.parse(raw) as Partial<DriverAvatarProfile>;
    return {
      ...DEFAULT_AVATAR_PROFILE,
      ...parsed,
      humanModelId: REAL_HUMAN_MODELS.some((m) => m.id === parsed.humanModelId)
        ? parsed.humanModelId!
        : DEFAULT_AVATAR_PROFILE.humanModelId,
      heightScale: Number.isFinite(parsed.heightScale) ? Math.max(0.90, Math.min(1.10, parsed.heightScale!)) : 1.0,
    };
  } catch {
    return { ...DEFAULT_AVATAR_PROFILE };
  }
}

export function saveDriverAvatarProfile(profile: DriverAvatarProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
}

export function toAvatarGear(profile: DriverAvatarProfile): AvatarGear {
  return {
    helmet: profile.helmetColor,
    accent: profile.accentColor,
    visor: profile.visorTint,
    suit: profile.suitColor,
    gloves: profile.glovesColor,
    shoes: profile.bootsColor,
  };
}
