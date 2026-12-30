import {generateKeyBetween} from 'fractional-indexing';

import {Prisma} from '../generated/prisma/client';
import {dayFrom, flowFromTemplate, type BoardPayload} from './board-template';
import {startPeriod} from './flows/schedule';

type Tx = Prisma.TransactionClient;

/** `n` fresh position keys in order (a new list: no neighbours). */
function keys(n: number): string[] {
  const out: string[] = [];
  let prev: string | null = null;
  for (let i = 0; i < n; i++) out.push((prev = generateKeyBetween(prev, null)));
  return out;
}

/**
 * A new board from a PARSED payload (board-template.ts `parseBoardPayload`), inside the caller's transaction: the board,
 * its creator's admin seat, lists, labels, fields, options, cards, sub-card links, card labels, field values, picks,
 * checklists, items and flows, in a fixed number of statements whatever the payload holds (never one per card).
 *
 * New rows are matched back to their payload position by a key unique to this new board: lists by position key,
 * fields by `position`, cards by `number` (1…n), checklists by (card, position key). Labels and options keep the order
 * of their one multi-row INSERT, so ids ascend in payload order (the pattern of board-extras.ts copyContent).
 */
export async function createBoardFromPayload(
  tx: Tx,
  a: {workspaceId: number; userId: number; name: string; visibility: string; payload: BoardPayload; keepCards: boolean; withFlows: boolean; templateName: string; now?: Date}
): Promise<{id: number; name: string; visibility: string}> {
  const {workspaceId, userId, payload} = a;
  const now = a.now ?? new Date();
  const cards = a.keepCards ? payload.cards : [];
  const board = await tx.board.create({
    data: {workspaceId, name: a.name, visibility: a.visibility, rev: 1n, createdBy: userId, nextCardNumber: cards.length + 1},
    select: {id: true, name: true, visibility: true},
  });
  const boardId = board.id;
  // The creator is a board admin: without this row a member could not open their own private board.
  await tx.boardMember.create({data: {boardId, workspaceId, userId, role: 'admin'}});

  const perList = payload.lists.map(() => 0);
  for (const c of cards) perList[c.list] = (perList[c.list] ?? 0) + 1;
  const laneKeys = keys(payload.lists.length);
  const laneRows = payload.lists.length
    ? await tx.lane.createManyAndReturn({
        data: payload.lists.map((l, i) => ({boardId, workspaceId, name: l.name, position: laneKeys[i]!, colorHex: l.color, wipLimit: l.wipLimit, cardCount: perList[i] ?? 0, updatedRev: 1n})),
        select: {id: true, position: true},
      })
    : [];
  const laneByKey = new Map(laneRows.map(r => [r.position, r.id]));
  const laneIds = laneKeys.map(k => laneByKey.get(k)!);

  const labelIds = payload.labels.length
    ? (await tx.label.createManyAndReturn({data: payload.labels.map(l => ({boardId, workspaceId, name: l.name, colorHex: l.color})), select: {id: true}})).map(r => r.id).sort((x, y) => x - y)
    : [];

  const fieldRows = payload.fields.length
    ? await tx.customField.createManyAndReturn({data: payload.fields.map((f, i) => ({boardId, workspaceId, name: f.name, type: f.type, position: i})), select: {id: true, position: true}})
    : [];
  const fieldByPos = new Map(fieldRows.map(r => [r.position, r.id]));
  const fieldIds = payload.fields.map((_, i) => fieldByPos.get(i)!);
  const optionData = payload.fields.flatMap((f, i) => f.options.map(o => ({fieldId: fieldIds[i]!, workspaceId, name: o.name, colorHex: o.color})));
  const optionRows = optionData.length ? await tx.customFieldOption.createManyAndReturn({data: optionData, select: {id: true, fieldId: true}}) : [];
  const optionsByField = new Map<number, number[]>();
  for (const r of optionRows.sort((x, y) => x.id - y.id)) optionsByField.set(r.fieldId, [...(optionsByField.get(r.fieldId) ?? []), r.id]);
  const optionIds = fieldIds.map(id => optionsByField.get(id) ?? []);

  if (cards.length) {
    const perListKeys = payload.lists.map((_, i) => keys(perList[i] ?? 0));
    const used = payload.lists.map(() => 0);
    const created = await tx.card.createManyAndReturn({
      data: cards.map((c, i) => ({
        number: i + 1,
        boardId,
        laneId: laneIds[c.list]!,
        workspaceId,
        title: c.title,
        descriptionMd: c.description,
        position: perListKeys[c.list]![used[c.list]!++]!,
        priority: c.priority,
        startDate: dayFrom(c.startInDays, now),
        dueDate: dayFrom(c.dueInDays, now),
        completedAt: c.done ? now : null,
        coverColor: c.cover,
        checklistTotal: c.checklists.reduce((n, l) => n + l.items.length, 0),
        checklistDone: c.checklists.reduce((n, l) => n + l.items.filter(it => it.done).length, 0),
        updatedRev: 1n,
        createdBy: userId,
      })),
      select: {id: true, number: true},
    });
    const byNumber = new Map(created.map(r => [r.number!, r.id]));
    const cardIds = cards.map((_, i) => byNumber.get(i + 1)!);

    const links = cards.flatMap((c, i) => (c.parent === null ? [] : [{id: cardIds[i]!, parent: cardIds[c.parent]!}]));
    if (links.length) {
      await tx.$executeRaw`
        UPDATE cards SET parent_card_id = p.parent
        FROM unnest(${links.map(l => l.id)}::int[], ${links.map(l => l.parent)}::int[]) AS p(id, parent)
        WHERE cards.id = p.id AND cards.board_id = ${boardId}::int AND cards.workspace_id = ${workspaceId}::int`;
    }

    const cardLabels = cards.flatMap((c, i) => c.labels.map(l => ({cardId: cardIds[i]!, labelId: labelIds[l]!})));
    if (cardLabels.length) await tx.cardLabel.createMany({data: cardLabels, skipDuplicates: true});

    const values: Prisma.CardFieldValueCreateManyInput[] = cards.flatMap((c, i) =>
      c.fields.flatMap((v): Prisma.CardFieldValueCreateManyInput[] => {
        const type = payload.fields[v.field]!.type;
        if (type === 'multi') return [];
        const row = {cardId: cardIds[i]!, fieldId: fieldIds[v.field]!, workspaceId};
        if (type === 'text') return [{...row, textValue: v.value as string}];
        if (type === 'number') return [{...row, numberValue: v.value as number}];
        if (type === 'date') return [{...row, dateValue: dayFrom(v.value as number, now)}];
        if (type === 'checkbox') return [{...row, boolValue: v.value as boolean}];
        if (type === 'dropdown') return [{...row, optionId: optionIds[v.field]![v.value as number]!}];
        if (type === 'url') return [{...row, urlValue: v.value as string}];
        return [];
      })
    );
    if (values.length) await tx.cardFieldValue.createMany({data: values});
    const picks = cards.flatMap((c, i) =>
      c.fields.flatMap(v => (payload.fields[v.field]!.type === 'multi' ? (v.value as number[]).map(o => ({cardId: cardIds[i]!, fieldId: fieldIds[v.field]!, optionId: optionIds[v.field]![o]!, workspaceId})) : []))
    );
    if (picks.length) await tx.cardFieldOption.createMany({data: picks, skipDuplicates: true});

    const lists = cards.flatMap((c, i) => {
      const ks = keys(c.checklists.length);
      return c.checklists.map((l, j) => ({cardId: cardIds[i]!, position: ks[j]!, source: l}));
    });
    if (lists.length) {
      const rows = await tx.checklist.createManyAndReturn({data: lists.map(l => ({cardId: l.cardId, workspaceId, title: l.source.title, position: l.position})), select: {id: true, cardId: true, position: true}});
      const byKey = new Map(rows.map(r => [`${r.cardId}:${r.position}`, r.id]));
      const items = lists.flatMap(l => {
        const checklistId = byKey.get(`${l.cardId}:${l.position}`)!;
        const ks = keys(l.source.items.length);
        return l.source.items.map((it, j) => ({checklistId, workspaceId, text: it.text, position: ks[j]!, doneAt: it.done ? now : null}));
      });
      if (items.length) await tx.checklistItem.createMany({data: items});
    }
  }

  if (a.withFlows && payload.flows.length) {
    const ids = {lanes: laneIds, labels: labelIds, fields: fieldIds, options: optionIds};
    await tx.flow.createMany({
      data: payload.flows.map(f => {
        const config = flowFromTemplate(f.config, ids);
        return {
          boardId,
          workspaceId,
          name: f.name,
          triggerKind: config.trigger.kind,
          enabled: f.enabled,
          config: config as unknown as Prisma.InputJsonValue,
          createdBy: userId,
          // A schedule starts at its current period, like a flow made by hand (routes/flows.ts firstPeriod).
          lastRunOn: config.trigger.kind === 'schedule' ? startPeriod(config.trigger, now) : null,
        };
      }),
    });
  }

  await tx.activity.create({data: {workspaceId, boardId, actorId: userId, kind: 'board.from_template', meta: {name: a.templateName.slice(0, 80), board: a.name}}});
  return board;
}
