// npm entry point:  import { loadSaathi } from '@au-bank/saathi-widget'
// Injects the same versioned script the snippet uses, so there is one code path.
export function loadSaathi({ api, lang = 'auto', position = 'bottom-right', primary, accent, launcher, open } = {}) {
  if (typeof window === 'undefined') return Promise.resolve(null); // SSR-safe
  if (window.AUSaathi) return Promise.resolve(window.AUSaathi);
  if (!api) throw new Error('loadSaathi: "api" (the AU Saathi service origin) is required');
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${String(api).replace(/\/$/, '')}/widget/v1/saathi.js`;
    s.defer = true;
    Object.entries({ api, lang, position, primary, accent, launcher, open }).forEach(([k, v]) => { if (v != null) s.dataset[k] = String(v); });
    s.onload = () => resolve(window.AUSaathi);
    s.onerror = () => reject(new Error('AU Saathi widget failed to load'));
    document.head.appendChild(s);
  });
}
export default loadSaathi;
