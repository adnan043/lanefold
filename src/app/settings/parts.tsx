import {type ReactNode, useId} from 'react';

import {PageHeader} from '../../portal/ui';
import {SettingsNav} from './nav';

/**
 * One settings screen: the phone strip of sections (the sidebar holds them elsewhere), the page's title and line, then
 * its sections. `wide` gives the screen room for a column beside the settings (Appearance's preview).
 */
export function SettingsPage({title, description, actions, wide, children}: {title: ReactNode; description?: ReactNode; actions?: ReactNode; wide?: boolean; children: ReactNode}) {
  return (
    <div className="app-page lf-set" data-wide={wide ? '' : undefined}>
      <SettingsNav />
      <PageHeader title={title} description={description} actions={actions} />
      {children}
    </div>
  );
}

/**
 * A group of settings: a heading and a line above one bordered box of rows. `tone="danger"` is the danger zone (actions
 * that are hard to undo), always last on its screen.
 */
export function SettingsSection({
  title,
  description,
  actions,
  tone,
  plain,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  tone?: 'danger';
  /** No box around the children (they draw their own: tiles, meters). */
  plain?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="lf-set-sec" data-tone={tone} aria-labelledby={title ? id : undefined}>
      {(title || description || actions) && (
        <div className="lf-set-sec-head">
          <div className="lf-set-sec-text">
            {title && <h3 id={id}>{title}</h3>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="lf-set-sec-actions">{actions}</div>}
        </div>
      )}
      {plain ? children : <div className="lf-set-card">{children}</div>}
    </section>
  );
}

/**
 * One setting: its name and a short line at the start, its control at the end (under the text on phones). Give the
 * control `aria-labelledby={labelId}` when it has no label of its own.
 */
export function SettingsRow({
  label,
  description,
  labelId,
  align,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  labelId?: string;
  /** `start`: the control at the top; `stack`: the control on its own line under the text (a wide one: swatches). */
  align?: 'start' | 'stack';
  children?: ReactNode;
}) {
  return (
    <div className="lf-set-row" data-align={align}>
      <div className="lf-set-row-text">
        <span className="lf-set-row-label" id={labelId}>
          {label}
        </span>
        {description && <span className="lf-set-row-desc">{description}</span>}
      </div>
      {children && <div className="lf-set-row-control">{children}</div>}
    </div>
  );
}
