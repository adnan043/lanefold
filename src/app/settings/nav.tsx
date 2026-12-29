import {type ReactNode, useEffect, useRef} from 'react';

import {type MessageKey, useT} from '../../i18n';
import {Icon, type IconName} from '../../portal/ui';
import {Link} from '../nav';
import {useWorkspace} from '../workspace';

type Section = {
  to: string;
  /** The name in the sidebar menu, under its group's heading. */
  label: MessageKey;
  /** The name in the phone strip, where there is no group heading ("General" alone would not say whose). */
  short?: MessageKey;
  icon: IconName;
  group: 'you' | 'workspace';
  /** Owners and admins only (the server checks again). */
  admin?: boolean;
};

/** Every settings section, in menu order: the person's own first, then the current workspace's. */
export const SETTINGS_SECTIONS: readonly Section[] = [
  {to: '/settings/account', label: 'nav.account', icon: 'user', group: 'you'},
  {to: '/settings/appearance', label: 'nav.appearance', icon: 'palette', group: 'you'},
  {to: '/settings/language', label: 'nav.language', icon: 'globe', group: 'you'},
  {to: '/settings/notifications', label: 'notif.title', icon: 'bell', group: 'you'},
  {to: '/settings/workspace', label: 'settings.general', short: 'nav.workspaceSettings', icon: 'briefcase', group: 'workspace'},
  {to: '/settings/billing', label: 'nav.billing', icon: 'credit-card', group: 'workspace'},
  {to: '/settings/audit', label: 'audit.title', icon: 'activity', group: 'workspace', admin: true},
  {to: '/settings/webhooks', label: 'webhooks.title', icon: 'zap', group: 'workspace', admin: true},
  {to: '/settings/import-export', label: 'nav.importExport', icon: 'download', group: 'workspace'},
];

function useSections() {
  const {current} = useWorkspace();
  const admin = current?.role === 'owner' || current?.role === 'admin';
  return SETTINGS_SECTIONS.filter(section => !section.admin || admin);
}

/**
 * The settings menu in the sidebar (shell.tsx shows it in place of the board list on every settings screen): back to
 * the boards, then the person's own sections and the workspace's, with the workspace switcher above those.
 */
export function SettingsMenu({switcher}: {switcher: ReactNode}) {
  const t = useT();
  const sections = useSections();
  const link = (section: Section) => (
    <Link key={section.to} to={section.to} className="app-nav-link" title={t(section.label)}>
      <Icon name={section.icon} size={18} />
      <span className="app-nav-text">{t(section.label)}</span>
    </Link>
  );
  return (
    <nav className="app-nav lf-panel-nav lf-set-menu" aria-label={t('nav.settingsSections')}>
      <div className="app-nav-group">
        <Link to="/boards" className="app-nav-link lf-set-back" activeOptions={{exact: true}}>
          <Icon name="arrow-left" size={18} />
          <span className="app-nav-text">{t('boards.backToBoards')}</span>
        </Link>
      </div>
      <div className="app-nav-group">
        <p className="app-nav-label">{t('settings.groupYou')}</p>
        {sections.filter(section => section.group === 'you').map(link)}
      </div>
      <div className="app-nav-group">
        <p className="app-nav-label">{t('nav.workspace')}</p>
        {switcher && <div className="lf-panel-switch lf-set-switch">{switcher}</div>}
        {sections.filter(section => section.group === 'workspace').map(link)}
      </div>
    </nav>
  );
}

/**
 * Sections of Settings on PHONES only (settings.css hides it where the sidebar shows `SettingsMenu`): one row of links
 * that scrolls sideways, so the current section is scrolled into view when the screen opens (each screen mounts its own).
 */
export function SettingsNav() {
  const t = useT();
  const sections = useSections();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = nav.current;
    const active = row?.querySelector<HTMLElement>('a.active');
    if (!row || !active || row.scrollWidth <= row.clientWidth) return;
    // Only the row scrolls (never the page): centre the active link inside it.
    const rowBox = row.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    row.scrollLeft += box.left - rowBox.left - (rowBox.width - box.width) / 2;
  }, []);
  return (
    <nav className="lf-settings-nav" aria-label={t('nav.settingsSections')} ref={nav}>
      {sections.map(section => (
        <Link key={section.to} to={section.to}>
          {t(section.short ?? section.label)}
        </Link>
      ))}
    </nav>
  );
}
