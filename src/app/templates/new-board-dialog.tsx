import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {starterById} from '../../content/templates';
import {useI18n, useT} from '../../i18n';
import {rules} from '../../lib/rules';
import {Button, Checkbox, ErrorNote, Field, LoadingBlock, Modal, useConfirm, useForm, useToast} from '../../portal/ui';
import {call} from '../api';
import {useNavigate} from '../nav';
import {TEMPLATES, type TemplateId} from '../templates';
import {newAttemptKey, boardTemplatePreviewQuery, type BoardTemplatePreview, createFromTemplate} from './board-templates';
import templatesCss from './templates.css?url';
import {loadStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(templatesCss);

export type TemplateChoice = {kind: 'builtin'; id: TemplateId} | {kind: 'workspace'; id: number; name: string; canDelete: boolean};

/** A starter's preview from repo content, its lists in the person's language. */
function starterPreview(id: TemplateId, t: ReturnType<typeof useT>): BoardTemplatePreview {
  const s = starterById(id);
  const starter = TEMPLATES.find(x => x.id === id);
  const lanes = starter?.lanes ?? [];
  const perList = (s?.lists ?? []).map((_, i) => s!.cards.filter(c => c.list === i).length);
  return {
    description: starter ? t(starter.description) : '',
    lists: lanes.map((key, i) => ({name: t(key), cards: perList[i] ?? 0})),
    cards: s?.cards.length ?? 0,
    labels: s?.labels.length ?? 0,
    fields: s?.fields.length ?? 0,
    flows: s?.flows.length ?? 0,
  };
}

/**
 * "New board from a template": the board's name, a preview (each list with its card count, then labels, fields and
 * flows), and Keep cards. Create makes the whole board in one request (its attempt key is kept while the dialog is
 * open, so a retry after a lost answer never makes a second board), then opens it. A workspace template can be
 * deleted here by its author or a workspace admin (the server decides).
 */
export function NewBoardFromTemplateDialog({workspaceId, choice, onClose}: {workspaceId: number; choice: TemplateChoice | null; onClose: () => void}) {
  const t = useT();
  const {fieldErrors, errorMessage} = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const open = choice !== null;
  const defaultName = !choice ? '' : choice.kind === 'builtin' ? t(TEMPLATES.find(x => x.id === choice.id)?.title ?? 'tpl.blank') : choice.name;
  const form = useForm({name: defaultName.slice(0, 80)}, {name: [rules.required(t('ctpl.nameRequired')), rules.maxLength(80, t('ctpl.nameTooLong'))]});
  const [keepCards, setKeepCards] = useState(true);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const key = useRef(newAttemptKey());
  const remote = useQuery({...boardTemplatePreviewQuery(choice?.kind === 'workspace' ? choice.id : 0), enabled: choice?.kind === 'workspace'});
  const preview = !choice ? null : choice.kind === 'builtin' ? starterPreview(choice.id, t) : (remote.data ?? null);

  useEffect(() => {
    if (!open) return;
    form.reset({name: defaultName.slice(0, 80)});
    setKeepCards(true);
    setStatus('');
    key.current = newAttemptKey();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, choice?.kind, choice?.id]);

  const submit = form.submit(async values => {
    if (!choice || pending) return;
    setPending(true);
    setStatus('');
    try {
      const name = values.name.trim();
      const body =
        choice.kind === 'builtin'
          ? (() => {
              const lanes = (TEMPLATES.find(x => x.id === choice.id)?.lanes ?? []).map(k => t(k).slice(0, 80));
              return {name, key: key.current, cards: keepCards, builtin: choice.id, ...(lanes.length ? {listNames: lanes} : {})};
            })()
          : {name, key: key.current, cards: keepCards, templateId: choice.id};
      const made = await createFromTemplate(workspaceId, body);
      await queryClient.invalidateQueries({queryKey: ['boards', workspaceId]});
      toast.success(made.skippedFlows ? t('btpl.flowsSkipped') : t('boards.created'));
      onClose();
      void navigate({to: '/b/$boardId', params: {boardId: String(made.id)}});
    } catch (error) {
      form.noteError(error);
      form.setServerErrors(fieldErrors(error) as never);
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  });

  const remove = () => {
    if (choice?.kind !== 'workspace') return;
    void confirm({
      title: t('btpl.deleteTitle', {name: choice.name}),
      body: t('btpl.deleteBody'),
      confirmLabel: t('btpl.delete'),
      action: async () => {
        await call('DELETE', `/board-templates/${choice.id}`);
        await queryClient.invalidateQueries({queryKey: ['board-templates', workspaceId]});
        toast.success(t('btpl.deleted'));
        onClose();
      },
    });
  };

  const hasCards = (preview?.cards ?? 0) > 0;
  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!pending}
      size="md"
      title={t('btpl.newTitle', {name: defaultName})}
      description={preview?.description || undefined}
      footer={
        <>
          {choice?.kind === 'workspace' && choice.canDelete && (
            <Button variant="ghost" icon="trash" disabled={pending} onClick={remove} className="btpl-delete">
              {t('btpl.delete')}
            </Button>
          )}
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="btpl-new-form" pending={pending} pendingLabel={t('bx.tpl.creating')} disabled={form.blocked || (choice?.kind === 'workspace' && !remote.data)}>
            {t('btpl.create')}
          </Button>
        </>
      }>
      <form id="btpl-new-form" noValidate onSubmit={submit} className="btpl-form">
        <Field label={t('btpl.boardName')} id="btpl-name" error={form.error('name')}>
          <input className="input" {...form.field('name', 'btpl-name')} autoComplete="off" />
        </Field>
        <section className="btpl-preview" aria-labelledby="btpl-preview-title">
          <h3 id="btpl-preview-title">{t('btpl.previewHeading')}</h3>
          {choice?.kind === 'workspace' && remote.isPending ? (
            <LoadingBlock rows={2} />
          ) : choice?.kind === 'workspace' && remote.error ? (
            <ErrorNote error={remote.error} title={t('btpl.previewError')} />
          ) : preview && preview.lists.length ? (
            <>
              <ul className="btpl-lists">
                {preview.lists.map((list, i) => (
                  <li key={`${i}-${list.name}`}>
                    <span className="btpl-list-name" dir="auto">
                      {list.name}
                    </span>
                    <span className="btpl-list-count">{t('btpl.cardsCount', {count: keepCards ? list.cards : 0})}</span>
                  </li>
                ))}
              </ul>
              <p className="lf-settings-sub">{t('btpl.extras', {labels: preview.labels, fields: preview.fields, flows: preview.flows})}</p>
            </>
          ) : (
            <p className="lf-settings-sub">{t('btpl.noLists')}</p>
          )}
        </section>
        {hasCards && <Checkbox label={t('btpl.keepCards')} description={t('btpl.keepCardsHint')} checked={keepCards} disabled={pending} onChange={setKeepCards} />}
        <p role="status" className="form-status">
          {status}
        </p>
      </form>
    </Modal>
  );
}
