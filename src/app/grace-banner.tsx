import {useRouterState} from '@tanstack/react-router';

import {useI18n, useT} from '../i18n';
import {buttonClass, Notice} from '../portal/ui';
import {Link} from './nav';
import {useWorkspace} from './workspace';

/**
 * REQ-3: the workspace says, on every screen, that it is over its plan's member limit and when it becomes read-only
 * (`graceUntil` from `/workspaces`), and what to do: owners and admins get "Open billing", everyone else is told to ask
 * one. Not on the billing page itself (it shows the same notice with the plan). Nothing when no clock runs.
 */
export function GraceBanner() {
  const t = useT();
  const {formatDate} = useI18n();
  const {current} = useWorkspace();
  const onBilling = useRouterState({select: state => state.location.pathname.endsWith('/settings/billing')});
  const until = current?.graceUntil;
  if (!current || !until || onBilling) return null;
  const at = Date.parse(until);
  if (Number.isNaN(at)) return null;
  const manager = current.role === 'owner' || current.role === 'admin';
  const over = at <= Date.now();
  const text = over
    ? t('billing.readOnly')
    : t(manager ? 'grace.bannerManager' : 'grace.bannerMember', {date: formatDate(until)});
  return (
    <div className="lf-grace-banner">
      <Notice
        tone={over ? 'danger' : 'warning'}
        action={
          manager ? (
            <Link to="/settings/billing" className={buttonClass({variant: 'secondary', size: 'sm'})}>
              {t('grace.openBilling')}
            </Link>
          ) : undefined
        }>
        {text}
      </Notice>
    </div>
  );
}
