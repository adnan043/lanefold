import {keepPreviousData, useInfiniteQuery} from '@tanstack/react-query';
import {useSearch} from '@tanstack/react-router';
import {type FormEvent, useEffect, useMemo, useRef, useState} from 'react';

import {useI18n, useT, type MessageKey} from '../../i18n';
import {
  MAX_OPERATORS,
  MAX_QUERY_LENGTH,
  MAX_TERMS,
  OPERATOR_KEYS,
  type OperatorKey,
  type ParsedQuery,
  type QueryProblem,
  isBlankQuery,
  normalizeQuery,
  operatorText,
  parseSearchQuery,
  removeOperator,
  valuesOf,
} from '../../lib/search-query';
import {Badge, Button, Card, EmptyState, ErrorNote, Field, Icon, type IconName, LoadingBlock, LoadMore, PageHeader, SegmentedControl} from '../../portal/ui';
import {Chip} from '../../portal/ui/chips';
import {todayISO} from '../../portal/ui/date';
import {Popover} from '../../portal/ui/popover';
import {dueLabel} from '../due';
import {Link, useNavigate} from '../nav';
import {type SearchCard, type SearchMatchedIn, type SearchOrder, searchPagesQuery} from '../palette/queries';
import {uniqueCards} from '../palette/search-state';
import {searchParamsOf} from './params';
import {loadStyles} from '../styles';
import {useWorkspace} from '../workspace';
import searchCss from './search.css?url';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(searchCss);

const MATCHED_ICON: Record<SearchMatchedIn, IconName> = {
  title: 'type',
  description: 'list',
  comment: 'reply',
  checklist: 'check-square',
  attachment: 'file',
};

/** One example per operator, for the help list. */
const EXAMPLES: Record<OperatorKey, string> = {
  board: 'board:roadmap',
  list: 'list:"in progress"',
  label: 'label:bug',
  member: 'member:me',
  priority: 'priority:high',
  due: 'due:week',
  is: 'is:done',
  has: 'has:attachments',
};

/** The help list: what each operator does, with an example that can be added to the box. */
const HELP: {example: string; text: MessageKey}[] = [
  {example: 'launch plan', text: 'search.op.words'},
  {example: '"release notes"', text: 'search.op.phrase'},
  {example: '-draft', text: 'search.op.exclude'},
  ...OPERATOR_KEYS.map(key => ({example: EXAMPLES[key], text: `search.op.${key}` as MessageKey})),
];

/** The problem in the visitor's language. */
function useProblemText() {
  const t = useT();
  return (problem: QueryProblem) => {
    switch (problem.code) {
      case 'too_long':
        return t('search.problem.too_long', {max: MAX_QUERY_LENGTH});
      case 'too_many_operators':
        return t('search.problem.too_many_operators', {max: MAX_OPERATORS});
      case 'too_many_words':
        return t('search.problem.too_many_words', {max: MAX_TERMS});
      case 'bad_value':
        return t('search.problem.bad_value', {key: problem.key, values: valuesOf(problem.key).join(', ')});
    }
  };
}

/**
 * Advanced search (docs/product/features/advanced-search.md): the current workspace's cards by words and operators.
 * The query and order live in the URL (a result can be shared or reopened with Back); it searches on submit, not per
 * keystroke. The server answers only what the visitor may read.
 */
export function SearchScreen() {
  const t = useT();
  const {errorMessage, formatDay, formatDate} = useI18n();
  const navigate = useNavigate();
  const problemText = useProblemText();
  const params = searchParamsOf(useSearch({strict: false}) as Record<string, unknown>);
  const q = params.q ?? '';
  const order: SearchOrder = params.order ?? 'updated';
  const {current, pending: workspacePending} = useWorkspace();
  const workspaceId = current?.id ?? 0;

  const parsed = useMemo(() => parseSearchQuery(q), [q]);
  const searchable = workspaceId > 0 && parsed.problem === null && !isBlankQuery(parsed);
  const results = useInfiniteQuery({...searchPagesQuery(workspaceId, parsed.text, order), enabled: searchable, placeholderData: keepPreviousData});

  // The box: what is typed; it follows the URL when the URL changes (Back, a removed chip, the palette).
  const [draft, setDraft] = useState(q);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setDraft(q);
    setFieldError(undefined);
  }, [q]);

  const go = (next: {q?: string; order?: SearchOrder}) => {
    const nextQ = next.q ?? q;
    const nextOrder = next.order ?? order;
    void navigate({to: '/search', search: {...(nextQ ? {q: nextQ} : {}), ...(nextOrder === 'due' ? {order: 'due'} : {})}});
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = normalizeQuery(draft);
    const check = parseSearchQuery(text);
    if (check.problem) {
      setFieldError(problemText(check.problem));
      input.current?.focus();
      return;
    }
    setFieldError(undefined);
    if (text === q) void results.refetch();
    else go({q: text});
  };

  const [helpOpen, setHelpOpen] = useState(false);
  const helpButton = useRef<HTMLButtonElement>(null);
  const addExample = (example: string) => {
    setDraft(value => normalizeQuery(`${value} ${example}`));
    setHelpOpen(false);
    window.requestAnimationFrame(() => input.current?.focus());
  };

  const cards = uniqueCards(results.data?.pages);
  const busy = searchable && results.isFetching && !results.isFetchingNextPage;
  // The URL's own problem (a link or the palette brought it) shows until the box is edited.
  const shownError = fieldError ?? (parsed.problem && normalizeQuery(draft) === parsed.text ? problemText(parsed.problem) : undefined);

  const header = <PageHeader title={t('search.title')} description={current ? t('search.subtitle', {workspace: current.name}) : undefined} />;
  if (workspacePending) {
    return (
      <div className="app-page lf-search">
        {header}
        <LoadingBlock rows={4} />
      </div>
    );
  }
  if (!current) {
    return (
      <div className="app-page lf-search">
        {header}
        <EmptyState icon="search" title={t('search.noWorkspace')} />
      </div>
    );
  }

  return (
    <div className="app-page lf-search">
      {header}
      <form className="lf-search-form" role="search" noValidate onSubmit={submit}>
        <Field id="lf-search-q" label={t('search.label')} error={shownError}>
          <input
            ref={input}
            className="input"
            type="search"
            value={draft}
            maxLength={1000}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('search.placeholder')}
            onChange={e => {
              setDraft(e.target.value);
              if (fieldError) setFieldError(undefined);
            }}
          />
        </Field>
        <div className="lf-search-actions">
          <Button type="submit" icon="search" pending={busy} pendingLabel={t('search.submitting')}>
            {t('search.submit')}
          </Button>
          <Button ref={helpButton} variant="secondary" icon="help-circle" aria-expanded={helpOpen} aria-haspopup="dialog" onClick={() => setHelpOpen(open => !open)}>
            {t('search.help')}
          </Button>
        </div>
      </form>
      <Popover open={helpOpen} onClose={() => setHelpOpen(false)} anchor={helpButton} label={t('search.helpTitle')} className="lf-search-help" align="end">
        <h3 className="lf-search-help-title">{t('search.helpTitle')}</h3>
        <p className="muted">{t('search.helpIntro')}</p>
        <ul className="lf-search-help-list">
          {HELP.map(item => (
            <li key={item.example}>
              <button type="button" className="lf-search-example" aria-label={t('search.helpAdd', {example: item.example})} onClick={() => addExample(item.example)}>
                <code dir="ltr">{item.example}</code>
              </button>
              <span>{t(item.text)}</span>
            </li>
          ))}
        </ul>
      </Popover>

      {(parsed.operators.length > 0 || searchable) && (
        <div className="lf-search-bar">
          {parsed.operators.length > 0 && (
            <ul className="lf-search-chips" aria-label={t('search.filters')}>
              {parsed.operators.map(op => (
                <li key={`${op.start}-${op.end}`}>
                  <Chip size="sm" onRemove={() => go({q: removeOperator(parsed.text, op)})} removeLabel={t('search.removeFilter', {filter: operatorText(op)})}>
                    <span dir="ltr">{operatorText(op)}</span>
                  </Chip>
                </li>
              ))}
            </ul>
          )}
          <SegmentedControl
            label={t('search.order')}
            value={order}
            onChange={value => go({order: value})}
            options={[
              {value: 'updated', label: t('search.orderUpdated')},
              {value: 'due', label: t('search.orderDue')},
            ]}
          />
        </div>
      )}

      <Results
        parsed={parsed}
        searchable={searchable}
        cards={cards}
        pending={searchable && results.isPending}
        error={searchable && results.isError && !results.data ? new Error(errorMessage(results.error)) : null}
        retry={() => void results.refetch()}
        dueText={card => dueLabel(card, {formatDay, formatDate})}
      />
      {searchable && <LoadMore query={results} />}
      {searchable && results.isError && results.data && <ErrorNote error={new Error(errorMessage(results.error))} />}
    </div>
  );
}

function Results({
  parsed,
  searchable,
  cards,
  pending,
  error,
  retry,
  dueText,
}: {
  parsed: ParsedQuery;
  searchable: boolean;
  cards: SearchCard[];
  pending: boolean;
  error: Error | null;
  retry: () => void;
  dueText: (card: SearchCard) => string;
}) {
  const t = useT();
  if (!searchable) {
    if (parsed.problem) return null;
    return (
      <EmptyState icon="search" title={t('search.startTitle')}>
        {t('search.startBody')}
      </EmptyState>
    );
  }
  if (pending) return <LoadingBlock rows={4} />;
  if (error) {
    return (
      <div className="lf-search-error">
        <ErrorNote error={error} />
        <Button variant="secondary" icon="refresh" onClick={retry}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (cards.length === 0) {
    return (
      <EmptyState icon="search" title={t('search.emptyTitle')}>
        {t('search.emptyBody')}
      </EmptyState>
    );
  }
  const today = todayISO();
  return (
    <Card flush>
      <ul className="lf-search-results" aria-label={t('search.results')}>
        {cards.map(card => (
          <li key={card.id} className="lf-search-row" data-done={card.completed ? '' : undefined}>
            <Link to="/b/$boardId/c/$cardId" params={{boardId: String(card.boardId), cardId: String(card.id)}} className="lf-search-main">
              <span className="lf-search-title">{card.title}</span>
              <span className="lf-search-where">
                {card.number != null ? `#${card.number} · ` : ''}
                {t('search.where', {board: card.boardName, list: card.laneName})}
              </span>
              {card.matchedIn && card.matchedIn !== 'title' && (
                <span className="lf-search-match">
                  <span className="lf-search-in">
                    <Icon name={MATCHED_ICON[card.matchedIn]} size={14} />
                    {t(`search.in.${card.matchedIn}` as MessageKey)}
                  </span>
                  {card.snippet && <span className="lf-search-snippet">{card.snippet}</span>}
                </span>
              )}
            </Link>
            <span className="lf-search-meta">
              {(card.labels ?? []).map(label => (
                <Chip key={label.id} size="sm" color={label.colorHex}>
                  {label.name || <span className="sr-only">{label.colorHex}</span>}
                </Chip>
              ))}
              {card.priority !== 'none' && (
                <Badge tone={card.priority === 'urgent' ? 'danger' : card.priority === 'high' ? 'warning' : 'neutral'}>
                  {t(`card.priority.${card.priority}` as 'card.priority.low')}
                </Badge>
              )}
              {card.dueDate && (
                <Badge tone={!card.completed && card.dueDate < today ? 'danger' : 'neutral'} icon="clock">
                  {dueText(card)}
                </Badge>
              )}
              {card.completed && <Badge tone="success">{t('search.done')}</Badge>}
              {card.archived && (
                <Badge tone="neutral" icon="archive">
                  {t('search.archived')}
                </Badge>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

