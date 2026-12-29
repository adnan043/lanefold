import type {Prisma} from '../generated/prisma/client';

type PickTx = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * A copy's multi-select picks, ONE statement: only options still on that field are written (an option or field deleted
 * since the source was read is skipped, never a foreign-key error). Same board only: same field and option ids.
 */
export async function copyPicks(tx: PickTx, workspaceId: number, cardId: number, picks: {fieldId: number; optionId: number}[]): Promise<void> {
  if (!picks.length) return;
  await tx.$executeRaw`
    INSERT INTO card_field_options (card_id, field_id, option_id, workspace_id)
    SELECT ${cardId}::int, o.field_id, o.id, ${workspaceId}::int
    FROM unnest(${picks.map(p => p.fieldId)}::int[], ${picks.map(p => p.optionId)}::int[]) AS p(field_id, option_id)
    JOIN custom_field_options o ON o.id = p.option_id AND o.field_id = p.field_id AND o.workspace_id = ${workspaceId}::int
    ON CONFLICT DO NOTHING`;
}

/**
 * A copy's labels, assignees, field values and checklists with their items: ONE statement per table (createMany),
 * never one INSERT per row as a nested `create` does, so the board lock is held for a few statements whatever the
 * card holds (the pattern of card-templates.ts apply-template). Checklists come back in the order they were given.
 * `members` is written as given: the CALLER passes only people who can see the target board (`eligible` in
 * card-detail.ts for a same-board copy, the target board's seats for a cross-board one; MAP-10), never the source list as is.
 */
export async function copyCardParts(
  tx: Pick<Prisma.TransactionClient, 'cardLabel' | 'cardMember' | 'cardFieldValue' | 'checklist' | 'checklistItem' | '$executeRaw'>,
  workspaceId: number,
  cardId: number,
  src: {
    labels: {labelId: number}[];
    members: {userId: number}[];
    fieldValues: {fieldId: number; textValue: string | null; numberValue: number | null; dateValue: Date | null; boolValue: boolean | null; optionId: number | null; urlValue: string | null; personId: number | null}[];
    /** Multi-select picks (same board: the same field and option ids). A person value is passed only if they can see the board. */
    fieldOptions?: {fieldId: number; optionId: number}[];
    checklists: {title: string; position: string; items: {text: string; position: string}[]}[];
  }
): Promise<void> {
  if (src.labels.length) await tx.cardLabel.createMany({data: src.labels.map(l => ({cardId, labelId: l.labelId}))});
  if (src.members.length) await tx.cardMember.createMany({data: src.members.map(m => ({cardId, userId: m.userId, workspaceId}))});
  if (src.fieldValues.length) await tx.cardFieldValue.createMany({data: src.fieldValues.map(v => ({...v, cardId, workspaceId}))});
  if (src.fieldOptions?.length) await copyPicks(tx, workspaceId, cardId, src.fieldOptions);
  if (!src.checklists.length) return;
  const lists = await tx.checklist.createManyAndReturn({
    data: src.checklists.map(l => ({cardId, workspaceId, title: l.title, position: l.position})),
    select: {id: true},
  });
  const items = src.checklists.flatMap((l, i) => l.items.map(it => ({workspaceId, checklistId: lists[i]!.id, text: it.text, position: it.position})));
  if (items.length) await tx.checklistItem.createMany({data: items});
}
