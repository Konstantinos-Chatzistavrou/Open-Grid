// Photorealistic Human Racing Driver Avatar Customization Profile & Persistence (Open Grid).
// Shared across the Walkable Garage Avatar, Avatar Customizer Drawer, and Co-Op Garage Visitors.
import type { AvatarGear } from '../../carMeet';

export type HelmetMode = 'closed' | 'visor_up' | 'off';
export type HelmetFinish = 'gloss' | 'carbon' | 'matte';
export type HairStyle = 'fade' | 'slick' | 'crew' | 'wavy' | 'ponytail' | 'bald';
export type BodyBuild = 'lean' | 'athletic' | 'broad';

export interface DriverAvatarProfile {
  presetId: string;
  helmetMode: HelmetMode;
  helmetFinish: HelmetFinish;
  helmetColor: string;
  visorTint: string;
  suitColor: string;
  accentColor: string;
  glovesColor: string;
  bootsColor: string;
  skinTone: string;
  hairStyle: HairStyle;
  hairColor: string;
  eyeColor: string;
  driverNumber: string;
  build: BodyBuild;
  hansDevice: boolean;
}

export const SKIN_TONES: Array<{ name: string; hex: string }> = [
  { name: 'Porcelain', hex: '#f4d3bc' },
  { name: 'Light', hex: '#e5b899' },
  { name: 'Warm Tan', hex: '#cf9872' },
  { name: 'Olive', hex: '#b6805a' },
  { name: 'Brown', hex: '#8b5a3c' },
  { name: 'Deep', hex: '#543322' },
];

export const HAIR_COLORS: Array<{ name: string; hex: string }> = [
  { name: 'Jet Black', hex: '#14151a' },
  { name: 'Espresso', hex: '#342218' },
  { name: 'Chestnut', hex: '#683f25' },
  { name: 'Blonde', hex: '#c8a364' },
  { name: 'Auburn', hex: '#8c3522' },
  { name: 'Silver', hex: '#aeb6c4' },
];

export const EYE_COLORS: Array<{ name: string; hex: string }> = [
  { name: 'Hazel Brown', hex: '#5c3c22' },
  { name: 'Ocean Blue', hex: '#2e6fa8' },
  { name: 'Emerald', hex: '#2f7a55' },
  { name: 'Steel Grey', hex: '#64748b' },
  { name: 'Amber', hex: '#9a6522' },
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
  '#1a1f2b', '#e8ecf2', '#b91c1c', '#1d4ed8', '#047857',
  '#d97706', '#6d28d9', '#111318', '#0f766e', '#be185d',
];

export const ACCENT_SWATCHES: string[] = [
  '#ff1f4b', '#00e5ff', '#facc15', '#22c55e', '#f97316',
  '#ffffff', '#a855f7', '#38bdf8', '#fb7185', '#10b981',
];

export const AVATAR_PRESETS: Array<{ id: string; name: string; profile: DriverAvatarProfile }> = [
  {
    id: 'gt3_pro',
    name: 'GT3 Factory Pro',
    profile: {
      presetId: 'gt3_pro',
      helmetMode: 'visor_up',
      helmetFinish: 'gloss',
      helmetColor: '#f2f5f9',
      visorTint: '#1e64c8',
      suitColor: '#1a1f2b',
      accentColor: '#ff1f4b',
      glovesColor: '#ff1f4b',
      bootsColor: '#111318',
      skinTone: '#cf9872',
      hairStyle: 'fade',
      hairColor: '#342218',
      eyeColor: '#5c3c22',
      driverNumber: '07',
      build: 'athletic',
      hansDevice: true,
    },
  },
  {
    id: 'street_unmasked',
    name: 'Paddock Unmasked',
    profile: {
      presetId: 'street_unmasked',
      helmetMode: 'off',
      helmetFinish: 'carbon',
      helmetColor: '#181c24',
      visorTint: '#d4a024',
      suitColor: '#111318',
      accentColor: '#00e5ff',
      glovesColor: '#181b22',
      bootsColor: '#181b22',
      skinTone: '#e5b899',
      hairStyle: 'slick',
      hairColor: '#14151a',
      eyeColor: '#2e6fa8',
      driverNumber: '23',
      build: 'athletic',
      hansDevice: false,
    },
  },
  {
    id: 'carbon_stealth',
    name: 'Carbon Hypercar',
    profile: {
      presetId: 'carbon_stealth',
      helmetMode: 'closed',
      helmetFinish: 'carbon',
      helmetColor: '#161a22',
      visorTint: '#d4a024',
      suitColor: '#14171f',
      accentColor: '#facc15',
      glovesColor: '#161a22',
      bootsColor: '#111318',
      skinTone: '#b6805a',
      hairStyle: 'crew',
      hairColor: '#14151a',
      eyeColor: '#5c3c22',
      driverNumber: '01',
      build: 'broad',
      hansDevice: true,
    },
  },
  {
    id: 'classic_gp',
    name: 'Classic Scuderia',
    profile: {
      presetId: 'classic_gp',
      helmetMode: 'visor_up',
      helmetFinish: 'gloss',
      helmetColor: '#e8ecf2',
      visorTint: '#0b1018',
      suitColor: '#b91c1c',
      accentColor: '#ffffff',
      glovesColor: '#e8ecf2',
      bootsColor: '#b91c1c',
      skinTone: '#e5b899',
      hairStyle: 'wavy',
      hairColor: '#683f25',
      eyeColor: '#2f7a55',
      driverNumber: '16',
      build: 'lean',
      hansDevice: true,
    },
  },
  {
    id: 'midnight_touge',
    name: 'Midnight Touge',
    profile: {
      presetId: 'midnight_touge',
      helmetMode: 'off',
      helmetFinish: 'matte',
      helmetColor: '#181c24',
      visorTint: '#b81d38',
      suitColor: '#1d4ed8',
      accentColor: '#f97316',
      glovesColor: '#111318',
      bootsColor: '#111318',
      skinTone: '#f4d3bc',
      hairStyle: 'ponytail',
      hairColor: '#14151a',
      eyeColor: '#64748b',
      driverNumber: '86',
      build: 'lean',
      hansDevice: false,
    },
  },
];

export const DEFAULT_AVATAR_PROFILE: DriverAvatarProfile = { ...AVATAR_PRESETS[0].profile };

const STORAGE_KEY = 'og.avatar.v2';

export function loadDriverAvatarProfile(): DriverAvatarProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AVATAR_PROFILE };
    const parsed = JSON.parse(raw) as Partial<DriverAvatarProfile>;
    return {
      ...DEFAULT_AVATAR_PROFILE,
      ...parsed,
      driverNumber: String(parsed.driverNumber ?? DEFAULT_AVATAR_PROFILE.driverNumber).replace(/[^0-9A-Za-z]/g, '').slice(0, 2) || '07',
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
