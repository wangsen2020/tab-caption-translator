import en from '../../_locales/en/messages.json' with { type: 'json' };
import zh from '../../_locales/zh_CN/messages.json' with { type: 'json' };
import es from '../../_locales/es/messages.json' with { type: 'json' };

// Bundle the same catalogs for manual overrides and for the isolated content script.
const catalogs = { en, zh, es };
export function resolveLocale(preference, browser = globalThis.chrome?.i18n?.getUILanguage?.() || globalThis.navigator?.language) {
  const code = String(preference && preference !== 'auto' ? preference : browser).toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(catalogs, code) ? code : 'en';
}

let locale = resolveLocale();
export function setLocale(preference) {
  locale = resolveLocale(preference);
  return locale;
}

export function t(key, ...args) {
  const entry = catalogs[locale][key] || en[key];
  if (!entry) return '';
  return entry.message.replace(/\$ARG(\d+)\$/g, (_, n) => args[Number(n) - 1] ?? '');
}

export function statusMessage(st) {
  if (st.state === 'loading_model') {
    if (!st.progress) return t('modelLoading');
    const { device, percent, file } = st.progress;
    return t('progress', (device || 'webgpu').toUpperCase(), percent || 0, file ? ' (' + file.split('/').pop() + ')' : '');
  }
  if (st.state === 'listening') return st.deviceUsed === 'native' ? t('nativeLive') :
    st.deviceUsed ? t('live', st.deviceUsed.toUpperCase()) : t('listening');
  if (st.state === 'error') return t('failed', st.message || t('unknown'));
  return t('inactive');
}
