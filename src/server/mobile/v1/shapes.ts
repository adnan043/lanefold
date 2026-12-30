/**
 * v1's own answer shapes, built from the website services' answers. Compact (an AI reads them), ids with names, never
 * an email. Fields are only ever added here, never renamed or removed (docs/api-contract-mobile-v1.md).
 */

type Named = {id: number; name: string};

/** A card as the board, a list page and the website's card summary carry it (faces optional). */
export type WebCard = {
  id: number;
  number: number | null;
  laneId: number;
  title: string;
  priority: string;
  dueDate: string | null;
  dueAt: string | null;
  completed: boolean;
  archived?: boolean;
  checklistTotal: number;
  checklistDone: number;
  commentCount: number;
  attachmentCount: number;
  labels?: {id: number; name: string}[];
  labelCount?: number;
  members?: Named[];
  memberCount?: number;
  parentId?: number | null;
  subTotal?: number;
  subDone?: number;
};

export const cardSummary = (r: WebCard) => ({
  id: r.id,
  number: r.number,
  title: r.title,
  listId: r.laneId,
  dueDate: r.dueDate,
  dueAt: r.dueAt,
  priority: r.priority,
  done: r.completed,
  archived: r.archived === true,
  ...(r.labels ? {labels: r.labels.map(l => ({id: l.id, name: l.name})), labelCount: r.labelCount ?? r.labels.length} : {}),
  ...(r.members ? {members: r.members.map(m => ({id: m.id, name: m.name})), memberCount: r.memberCount ?? r.members.length} : {}),
  checklist: {done: r.checklistDone, total: r.checklistTotal},
  commentCount: r.commentCount,
  attachmentCount: r.attachmentCount,
  ...(r.subTotal ? {subCards: {done: r.subDone ?? 0, total: r.subTotal}} : {}),
  ...(r.parentId ? {parentId: r.parentId} : {}),
});

/** The website's whole-card answer (`cardDetail`), the parts v1 shows. */
export type WebDetail = {
  card: WebCard & {boardId: number; descriptionMd: string; startDate: string | null; createdAt: string};
  canWrite: boolean;
  labelIds: number[];
  labels: {id: number; name: string; colorHex: string}[];
  members: Named[];
  checklists: {id: number; title: string; items: {id: number; text: string; done: boolean; assignee: Named | null; dueDate: string | null}[]}[];
  attachments: {id: number; name: string; contentType: string; size: number; url: string | null; isFile: boolean; uploadedBy: string | null; createdAt: string}[];
  comments: {items: {id: number; authorName: string | null; body: string; edited: boolean; createdAt: string}[]; next: number | null};
};

export type WebSubCards = {
  parent: {id: number; number: number | null; title: string; completed: boolean; archived: boolean} | null;
  subCards: {id: number; number: number | null; title: string; laneId: number; laneName: string; completed: boolean; archived: boolean}[];
  done: number;
  total: number;
};

export type WebLinks = {
  links: {id: number; kind: string; card: {id: number; number: number | null; title: string; boardId: number; boardName: string; laneName: string; completed: boolean; archived: boolean} | null}[];
  mirrors: {id: number; boardId: number; boardName: string; laneName: string}[];
};

/** The card as `get_card` shows it (the extras only when they were read). */
export function cardOut(d: WebDetail, place: {listName: string | null; boardName: string | null}, extras?: {subs: WebSubCards; links: WebLinks}) {
  const {card} = d;
  const labelIds = new Set(d.labelIds);
  return {
    id: card.id,
    number: card.number,
    title: card.title,
    description: card.descriptionMd,
    board: {id: card.boardId, name: place.boardName},
    list: {id: card.laneId, name: place.listName},
    startDate: card.startDate,
    dueDate: card.dueDate,
    dueAt: card.dueAt,
    priority: card.priority,
    done: card.completed,
    archived: card.archived === true,
    createdAt: card.createdAt,
    labels: d.labels.filter(l => labelIds.has(l.id)).map(l => ({id: l.id, name: l.name})),
    members: d.members.map(m => ({id: m.id, name: m.name})),
    checklists: d.checklists.map(l => ({
      id: l.id,
      title: l.title,
      items: l.items.map(i => ({id: i.id, text: i.text, done: i.done, ...(i.assignee ? {assignee: i.assignee.name} : {}), ...(i.dueDate ? {dueDate: i.dueDate} : {})})),
    })),
    comments: d.comments.items.map(m => ({id: m.id, author: m.authorName, text: m.body, edited: m.edited, createdAt: m.createdAt})),
    moreComments: d.comments.next !== null,
    attachments: d.attachments.map(a => ({
      id: a.id,
      name: a.name,
      kind: a.isFile ? ('file' as const) : ('link' as const),
      contentType: a.contentType,
      size: a.size,
      ...(a.isFile ? {} : {url: a.url}),
      uploadedBy: a.uploadedBy,
      createdAt: a.createdAt,
    })),
    ...(extras
      ? {
          parent: extras.subs.parent ? {id: extras.subs.parent.id, number: extras.subs.parent.number, title: extras.subs.parent.title, done: extras.subs.parent.completed} : null,
          subCards: extras.subs.subCards.map(s => ({id: s.id, number: s.number, title: s.title, list: s.laneName, done: s.completed, archived: s.archived})),
          links: extras.links.links.map(l => ({
            id: l.id,
            kind: l.kind,
            card: l.card ? {id: l.card.id, number: l.card.number, title: l.card.title, board: l.card.boardName, list: l.card.laneName, done: l.card.completed} : null,
          })),
          mirroredOn: extras.links.mirrors.map(m => ({board: m.boardName, list: m.laneName})),
        }
      : {}),
    canWrite: d.canWrite,
  };
}
