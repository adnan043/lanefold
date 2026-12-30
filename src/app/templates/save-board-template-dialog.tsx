import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {rules} from '../../lib/rules';
import {Button, Checkbox, Field, Modal, Notice, Switch, useForm, useToast} from '../../portal/ui';
import {ApiError, call} from '../api';
import templatesCss from './templates.css?url';
import {loadStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(templatesCss);

/**
 * "Save as template" for a whole board (board admins): a name, a description and Include cards. The server reads the
 * board itself and keeps no people, comments, files or activity; flow parts that name people or other boards are left
 * out, and the toast says how many. Templates are seen by the whole workspace, so a private board (`privateBoard`, or the
 * server's 409 when it became private) needs a ticked confirmation first.
 */
export function SaveBoardTemplateDialog({open, boardId, workspaceId, defaultName, privateBoard = false, onClose}: {open: boolean; boardId: number; workspaceId: number; defaultName: string; privateBoard?: boolean; onClose: () => void}) {
  const t = useT();
  const {fieldErrors, errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const form = useForm(
    {name: defaultName.slice(0, 80), description: ''},
    {name: [rules.required(t('ctpl.nameRequired')), rules.maxLength(80, t('ctpl.nameTooLong'))], description: [rules.maxLength(300, t('btpl.descriptionTooLong'))]}
  );
  const [cards, setCards] = useState(true);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const [serverPrivate, setServerPrivate] = useState(false);
  const [shareOk, setShareOk] = useState(false);
  const [shareError, setShareError] = useState('');
  const warn = privateBoard || serverPrivate;
  useEffect(() => {
    if (!open) return;
    form.reset({name: defaultName.slice(0, 80), description: ''});
    setCards(true);
    setStatus('');
    setServerPrivate(false);
    setShareOk(false);
    setShareError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const submit = form.submit(async values => {
    if (warn && !shareOk) {
      setShareError(t('btpl.privateConfirmRequired'));
      document.querySelector<HTMLInputElement>('#btpl-share input')?.focus();
      return;
    }
    setPending(true);
    setStatus('');
    try {
      const res = await call<{dropped: {flows: number; actions: number}}>('POST', `/boards/${boardId}/save-template`, {
        name: values.name.trim(),
        description: values.description.trim(),
        cards,
        ...(warn && shareOk ? {sharePrivate: true} : {}),
      });
      await queryClient.invalidateQueries({queryKey: ['board-templates', workspaceId]});
      const left = (res.dropped?.flows ?? 0) + (res.dropped?.actions ?? 0);
      toast.success(left ? t('btpl.savedDropped', {count: left}) : t('btpl.saved'));
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'template_private_board') {
        setServerPrivate(true);
        setStatus(t('btpl.privateConfirmRequired'));
      } else {
        form.noteError(error);
        form.setServerErrors(fieldErrors(error) as never);
        setStatus(errorMessage(error));
      }
    } finally {
      setPending(false);
    }
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!pending}
      size="sm"
      title={t('btpl.saveTitle')}
      description={t('btpl.saveBody')}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="btpl-save-form" pending={pending} pendingLabel={t('ctpl.saving')} disabled={form.blocked}>
            {t('ctpl.saveButton')}
          </Button>
        </>
      }>
      <form id="btpl-save-form" noValidate onSubmit={submit} className="btpl-form">
        <Field label={t('ctpl.nameLabel')} id="btpl-save-name" error={form.error('name')}>
          <input className="input" {...form.field('name', 'btpl-save-name')} autoComplete="off" />
        </Field>
        <Field label={t('btpl.descriptionLabel')} id="btpl-save-description" error={form.error('description')} optional>
          <textarea className="input" rows={3} {...form.field('description', 'btpl-save-description')} />
        </Field>
        <Switch label={t('btpl.includeCards')} description={t('btpl.includeCardsHint')} checked={cards} disabled={pending} onChange={setCards} />
        {warn && (
          <div className="ctpl-private">
            <Notice tone="warning" title={t('btpl.privateTitle')}>
              {t('btpl.privateBody')}
            </Notice>
            <div id="btpl-share">
              <Checkbox
                label={t('ctpl.privateConfirm')}
                checked={shareOk}
                disabled={pending}
                onChange={checked => {
                  setShareOk(checked);
                  if (checked) setShareError('');
                }}
              />
            </div>
            {shareError && (
              <p id="btpl-share-error" className="field-error" role="alert">
                {shareError}
              </p>
            )}
          </div>
        )}
        <p role="status" className="form-status">
          {status}
        </p>
      </form>
    </Modal>
  );
}
