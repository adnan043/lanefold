import {useI18n, useT} from '../../i18n';
import {Avatar, Button} from '../../portal/ui';
import {loadStyles} from '../styles';
import {Section, useAction} from './parts';
import type {CardActions, DetailT} from './use-card';
import votesCss from './votes.css?url';

// This module's CSS loads with the card panel's chunk (styles.ts).
void loadStyles(votesCss);

/**
 * Votes in the card panel (docs/product/features/card-voting.md), only while the board's Voting is on. People who can
 * write to the board get a Vote toggle: its name stays "Vote", `aria-pressed` says whether it is mine, and it shows the
 * count. Everyone who can open the card sees the voters: avatar and name (never an email), the first 50 oldest first,
 * then "and N more" from the count.
 */
export function Votes({detail, actions}: {detail: DetailT; actions: CardActions}) {
  const t = useT();
  const {formatNumber} = useI18n();
  const {busy, run} = useAction();
  if (!detail.voting) return null;
  const count = detail.card.voteCount ?? 0;
  const more = Math.max(0, count - detail.voters.length);
  return (
    <Section
      id="cd-votes"
      icon="thumbs-up"
      title={t('cd.votes')}
      actions={
        detail.canWrite ? (
          <Button
            size="sm"
            variant={detail.voted ? 'primary' : 'secondary'}
            icon="thumbs-up"
            className="cd-vote"
            aria-pressed={detail.voted}
            pending={busy === 'vote'}
            pendingLabel={t('common.saving')}
            onClick={() => void run('vote', () => actions.setVote(!detail.voted))}>
            {t('cd.vote')}
            <span className="cd-vote-count" aria-hidden="true">
              {formatNumber(count)}
            </span>
            <span className="sr-only">{t('cd.voteCount', {count})}</span>
          </Button>
        ) : undefined
      }>
      {count === 0 ? (
        <p className="cd-none">{t('cd.noVotes')}</p>
      ) : (
        <>
          {!detail.canWrite && <p className="cd-votes-total">{t('cd.voteCount', {count})}</p>}
          <ul className="cd-voters" aria-label={t('cd.voters')}>
            {detail.voters.map(person => (
              <li key={person.id} className="cd-voter">
                <Avatar name={person.name || '?'} size="sm" />
                <span dir="auto">{person.name}</span>
              </li>
            ))}
            {more > 0 && <li className="cd-voters-more">{t('cd.votersMore', {count: more})}</li>}
          </ul>
        </>
      )}
    </Section>
  );
}
