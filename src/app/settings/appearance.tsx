import {useCallback, useEffect, useRef, useState, type KeyboardEvent} from 'react';

import {useT, type MessageKey} from '../../i18n';
import {Button, Icon, SegmentedControl, Switch, useConfirm, useToast} from '../../portal/ui';
import {SettingsPage, SettingsRow, SettingsSection} from './parts';
import {applyLabelMode, type LabelMode, storedLabelMode} from '../boards/label-mode';
import {
  ACCENTS,
  type Accent,
  applyAccent,
  applyCustomAccent,
  applyDensity,
  applyFontScale,
  applyRadius,
  applyReduceMotion,
  applyShortcuts,
  applyTheme,
  type Density,
  DENSITIES,
  FONT_SCALES,
  RADII,
  type Radius,
  storedRadius,
  type FontScale,
  storedAccent,
  storedCustomAccent,
  storedDensity,
  storedFontScale,
  storedReduceMotion,
  storedShortcuts,
  storedTheme,
  THEMES,
  type ThemeMode,
  CUSTOM_ACCENT_START,
} from './prefs';
import {useSavePreferences, type PreferencesPatch} from './sync';

const FONT_LABEL: Record<FontScale, MessageKey> = {
  '100': 'appearance.fontScale.default',
  '112': 'appearance.fontScale.large',
  '125': 'appearance.fontScale.larger',
  '150': 'appearance.fontScale.largest',
};

/**
 * The last pill of the swatch row: the person's own colour, picked on the browser's colour plate (a native
 * `<input type="color">` covering the pill). Applied live while dragging; `onDone` once the plate closes.
 */
function CustomSwatch({value, checked, onPick, onDone}: {value: string; checked: boolean; onPick: (hex: string) => void; onDone: () => void}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  // React's onChange is the native `input` event (every drag step); the native `change` fires once, when committed.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.addEventListener('change', onDone);
    return () => el.removeEventListener('change', onDone);
  }, [onDone]);
  return (
    <label className="lf-swatch lf-swatch-custom" data-accent="custom" data-checked={checked || undefined}>
      <span className="lf-swatch-dot" aria-hidden="true">
        {checked && <Icon name="check" size={14} />}
      </span>
      {t('appearance.accent.custom')}
      <input
        ref={input}
        type="color"
        className="lf-swatch-input"
        value={value || CUSTOM_ACCENT_START}
        aria-label={t('appearance.accent.custom')}
        onChange={event => onPick(event.target.value)}
      />
    </label>
  );
}

/** One row of colour swatches: a radio group (arrow keys move and pick, one tab stop), then the custom colour. */
function AccentPicker({
  value,
  onChange,
  custom,
  onCustom,
  onCustomDone,
}: {
  value: Accent;
  onChange: (accent: Accent) => void;
  custom: string;
  onCustom: (hex: string) => void;
  onCustomDone: () => void;
}) {
  const t = useT();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (event: KeyboardEvent, index: number) => {
    const rtl = document.documentElement.dir === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const step = event.key === forward || event.key === 'ArrowDown' ? 1 : event.key === back || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + ACCENTS.length) % ACCENTS.length;
    onChange(ACCENTS[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div className="lf-swatches">
      <div className="lf-swatches-group" role="radiogroup" aria-label={t('appearance.accent.presets')}>
      {ACCENTS.map((accent, index) => (
        <button
          key={accent}
          ref={node => {
            refs.current[index] = node;
          }}
          type="button"
          role="radio"
          className="lf-swatch"
          data-accent={accent}
          title={t(`appearance.accent.${accent}` as MessageKey)}
          aria-checked={value === accent}
          tabIndex={value === accent || (value === 'custom' && index === 0) ? 0 : -1}
          onClick={() => onChange(accent)}
          onKeyDown={event => move(event, index)}>
          <span className="lf-swatch-dot" aria-hidden="true">
            {value === accent && <Icon name="check" size={14} />}
          </span>
          <span className="visually-hidden">{t(`appearance.accent.${accent}` as MessageKey)}</span>
        </button>
      ))}
      </div>
      <CustomSwatch value={custom} checked={value === 'custom'} onPick={onCustom} onDone={onCustomDone} />
    </div>
  );
}

/** The four modes as tiles, each with a small drawing of the app in that mode (native radios: arrow keys move). */
function ThemeTiles({value, onChange}: {value: ThemeMode; onChange: (mode: ThemeMode) => void}) {
  const t = useT();
  const pane = (look: string) => (
    <span className="lf-theme-pane" data-look={look}>
      <span className="lf-theme-side" />
      <span className="lf-theme-lines">
        <i />
        <i />
        <i />
      </span>
    </span>
  );
  return (
    <fieldset className="lf-themes">
      <legend className="visually-hidden">{t('appearance.mode.title')}</legend>
      {THEMES.map(mode => (
        <label key={mode} className="lf-theme">
          <input type="radio" name="theme" value={mode} checked={value === mode} onChange={() => onChange(mode)} />
          <span className="lf-theme-art" aria-hidden="true">
            {mode === 'system' ? (
              <>
                {pane('light')}
                {pane('dark')}
              </>
            ) : (
              pane(mode)
            )}
          </span>
          <span className="lf-theme-foot">
            <span className="lf-theme-text">
              <span className="lf-theme-name">{t(`appearance.mode.${mode}`)}</span>
              <span className="lf-theme-desc">{t(`appearance.mode.${mode}Description`)}</span>
            </span>
            <span className="lf-theme-tick" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * `/app/settings/appearance`: mode, density, accent, text size and motion, applied at once. Mode and density
 * are saved to the profile (so they follow the person to every device) and always to this browser.
 */
export function Appearance() {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const save = useSavePreferences();
  const [theme, setTheme] = useState<ThemeMode>(storedTheme);
  const [density, setDensity] = useState<Density>(storedDensity);
  const [accent, setAccent] = useState<Accent>(storedAccent);
  const [customAccent, setCustomAccent] = useState<string>(() => storedCustomAccent() ?? '');
  const [font, setFont] = useState<FontScale>(storedFontScale);
  const [radius, setRadius] = useState<Radius>(storedRadius);
  // Labels on cards: names or colour bars (also switched by a click on any label on a board). This browser only.
  const [labels, setLabels] = useState<LabelMode>(storedLabelMode);
  const pickLabels = (next: LabelMode) => {
    setLabels(next);
    applyLabelMode(next);
    toast.success(t('appearance.saved'));
  };
  const [reduce, setReduce] = useState(storedReduceMotion);
  const [shortcuts, setShortcuts] = useState(storedShortcuts);

  const saved = async (patch: PreferencesPatch) => {
    const ok = await save(patch);
    if (ok) toast.success(t('appearance.saved'));
    else toast.info(t('appearance.savedLocal'));
  };
  const pickTheme = (next: ThemeMode) => {
    setTheme(next);
    applyTheme(next);
    void saved({themeMode: next});
  };
  const pickDensity = (next: Density) => {
    setDensity(next);
    applyDensity(next);
    void saved({density: next});
  };
  const pickAccent = (next: Accent) => {
    setAccent(next);
    applyAccent(next);
    toast.success(t('appearance.saved'));
  };
  const pickCustomAccent = (hex: string) => {
    setCustomAccent(hex);
    setAccent('custom');
    applyCustomAccent(hex);
  };
  const customAccentDone = useCallback(() => toast.success(t('appearance.saved')), [toast, t]);
  const pickFont = (next: FontScale) => {
    setFont(next);
    applyFontScale(next);
    void saved({fontScale: Number(next)});
  };
  const pickMotion = (next: boolean) => {
    setReduce(next);
    applyReduceMotion(next);
    void saved({reduceMotion: next});
  };
  const pickRadius = (next: Radius) => {
    setRadius(next);
    applyRadius(next);
    void saved({radius: next});
  };
  const pickShortcuts = (next: boolean) => {
    setShortcuts(next);
    applyShortcuts(next);
    toast.success(t('appearance.saved'));
  };
  const reset = async () => {
    const ok = await confirm({
      title: t('appearance.resetTitle'),
      body: t('appearance.resetBody'),
      confirmLabel: t('appearance.resetConfirm'),
      pendingLabel: t('appearance.resetPending'),
      tone: 'primary',
      action: async () => {
        setAccent('brand');
        applyAccent('brand');
        setFont('100');
        applyFontScale('100');
        setRadius('soft');
        applyRadius('soft');
        setReduce(false);
        applyReduceMotion(false);
        setShortcuts(true);
        applyShortcuts(true);
        // Light is everyone's default (docs/product/features/trello-board-ui.md, decision 1).
        setTheme('light');
        applyTheme('light');
        setDensity('comfortable');
        applyDensity('comfortable');
        setLabels('text');
        applyLabelMode('text');
        await save({themeMode: 'light', density: 'comfortable', fontScale: 100, radius: 'soft', reduceMotion: false});
      },
    });
    if (ok) toast.success(t('appearance.saved'));
  };

  return (
    <SettingsPage title={t('appearance.title')} description={t('appearance.description')} wide>
      <div className="lf-appearance">
        <div className="lf-appearance-main">
          <SettingsSection title={t('appearance.theme')} plain>
            <ThemeTiles value={theme} onChange={pickTheme} />
            <div className="lf-set-card">
              <SettingsRow label={t('appearance.accent.title')} description={t('appearance.accent.description')} align="stack">
                <AccentPicker value={accent} onChange={pickAccent} custom={customAccent} onCustom={pickCustomAccent} onCustomDone={customAccentDone} />
              </SettingsRow>
            </div>
          </SettingsSection>
          <SettingsSection title={t('appearance.layout')}>
            <SettingsRow label={t('appearance.fontScale.title')} description={t('appearance.fontScale.description')}>
              <SegmentedControl label={t('appearance.fontScale.title')} value={font} onChange={pickFont} options={FONT_SCALES.map(value => ({value, label: t(FONT_LABEL[value])}))} />
            </SettingsRow>
            <SettingsRow label={t('appearance.radius.title')} description={t('appearance.radius.description')}>
              <SegmentedControl label={t('appearance.radius.title')} value={radius} onChange={pickRadius} options={RADII.map(value => ({value, label: t(`appearance.radius.${value}` as MessageKey)}))} />
            </SettingsRow>
            <SettingsRow label={t('appearance.density.title')} description={t('appearance.density.description')}>
              <SegmentedControl label={t('appearance.density.title')} value={density} onChange={pickDensity} options={DENSITIES.map(value => ({value, label: t(`appearance.density.${value}`)}))} />
            </SettingsRow>
            <SettingsRow label={t('appearance.labels.title')} description={t('appearance.labels.description')}>
              <SegmentedControl<LabelMode>
                label={t('appearance.labels.title')}
                value={labels}
                onChange={pickLabels}
                options={[
                  {value: 'text', label: t('appearance.labels.text')},
                  {value: 'bars', label: t('appearance.labels.bars')},
                ]}
              />
            </SettingsRow>
          </SettingsSection>
          <SettingsSection title={t('appearance.behavior')}>
            <Switch label={t('appearance.motion.title')} description={t('appearance.motion.description')} checked={reduce} onChange={pickMotion} />
            <Switch label={t('appearance.shortcuts.title')} description={t('appearance.shortcuts.description')} checked={shortcuts} onChange={pickShortcuts} />
          </SettingsSection>
        </div>
        <aside className="lf-appearance-side" aria-labelledby="lf-preview-title">
          <p className="lf-set-eyebrow" id="lf-preview-title">
            {t('appearance.preview.title')}
          </p>
          <div className="lf-set-card lf-preview">
            <div className="lf-preview-lane">
              <ul className="lf-cards lf-density-preview">
                {[0, 1].map(i => (
                  <li key={i} className="lf-card">
                    <span className="lf-card-title">{t('appearance.preview.card')}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="lf-preview-actions">
              <Button size="sm">{t('appearance.preview.primary')}</Button>
              <Button size="sm" variant="secondary">
                {t('appearance.preview.secondary')}
              </Button>
            </div>
          </div>
          <Button variant="ghost" size="sm" icon="refresh" onClick={() => void reset()}>
            {t('appearance.reset')}
          </Button>
        </aside>
      </div>
    </SettingsPage>
  );
}
