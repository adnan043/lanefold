import {useMemo} from 'react';

import {useI18n, useT, LOCALES, isLocale, NEEDS_REVIEW} from '../../i18n';
import {Icon, Notice, Select, useToast} from '../../portal/ui';
import {SettingsPage, SettingsSection, SettingsRow} from './parts';
import {useSavePreferences} from './sync';

/** A language's name in the language the app is shown in ("Bengali" in English); its own name when the browser has none. */
function displayNames(uiLocale: string): (code: string) => string | undefined {
  try {
    const names = new Intl.DisplayNames([uiLocale], {type: 'language'});
    return code => names.of(code);
  } catch {
    return () => undefined;
  }
}

/** `/app/settings/language`: every launch language, named in itself; applies at once, direction included. */
export function Language() {
  const t = useT();
  const {locale, setLocale} = useI18n();
  const toast = useToast();
  const save = useSavePreferences();
  const options = useMemo(() => {
    const nameOf = displayNames(locale);
    return LOCALES.map(item => {
      const known = nameOf(item.code);
      // Its name in the app's language, unless that is the same word (English in English), then how it reads.
      const name = known && known !== item.native ? known : null;
      const direction = item.dir === 'rtl' ? t('language.dirRtl') : t('language.dirLtr');
      return {
        value: item.code,
        label: item.native,
        lang: item.code,
        description: name ? `${name} · ${direction}` : direction,
        lead: (
          <span className="lf-lang-code" aria-hidden="true">
            {item.code.toUpperCase()}
          </span>
        ),
      };
    });
  }, [locale, t]);
  return (
    <SettingsPage title={t('nav.language')} description={t('language.description')}>
      <SettingsSection>
        <SettingsRow label={t('language.label')} description={t('language.hint')} labelId="f-locale-label">
          <Select
            id="f-locale"
            className="lf-lang-select"
            aria-labelledby="f-locale-label"
            value={locale}
            options={options}
            onChange={event => {
              const next = event.target.value;
              if (!isLocale(next)) return;
              setLocale(next);
              // Kept in the cookie at once; the profile (every device) follows when signed in.
              void save({locale: next}).then(ok => (ok ? toast.success(t('settings.saved')) : toast.info(t('appearance.savedLocal'))));
            }}
          />
        </SettingsRow>
        <p className="lf-set-foot">
          <Icon name="globe" size={16} />
          {t('language.formats')}
        </p>
      </SettingsSection>
      {NEEDS_REVIEW.has(locale) && <Notice tone="warning">{t('language.draft')}</Notice>}
    </SettingsPage>
  );
}
