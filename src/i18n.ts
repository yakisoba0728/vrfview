/** Shared UI language. Replay contents and API URLs are independent of browser locale. */
export type Language = 'en' | 'ko'
export const locales = { en: 'en-US', ko: 'ko-KR' } as const
export const preference = 'vrfview:lang'

export function chooseLanguage(query?: string | null, saved?: string | null, browser?: string): Language {
  if (query === 'ko' || query === 'en') return query
  if (saved === 'ko' || saved === 'en') return saved
  return browser?.toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

export function initialLanguage(query: URLSearchParams) {
  let saved: string | null = null
  try { saved = localStorage.getItem(preference) } catch { /* Storage is optional. */ }
  return chooseLanguage(query.get('lang'), saved, navigator.language)
}

export let language: Language = 'en'
export function setLanguage(lang: Language, remember = false) {
  language = lang
  if (remember) {
    try { localStorage.setItem(preference, lang) } catch { /* Session only. */ }
  }
}
