import { getLang } from '../i18n';
import { ROWS } from './texts';
const AT = { de: 0, es: 1, fr: 2, ja: 3 } as const;

/** A text of the menus: the English sentence is its own key, {name} is filled in. ui/texts.ts has the other languages
 *  (web/tools/test_ui_text.mjs fails on a sentence that is missing there). */
export function L(en: string, vars?: Record<string, string | number>): string {
  const lang = getLang(), s = lang === 'en' ? en : ROWS[en]?.[AT[lang]] ?? en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
