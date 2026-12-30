import type {MessageKey} from '../i18n';
import {newAttemptKey, createFromTemplate} from './templates/board-templates';

/**
 * Starter boards. Their content (labels, sample cards, a flow) is repo content (`src/content/templates.ts`) the server
 * builds itself; the app sends only the starter's id and its list names in the person's language
 * (`POST /workspaces/:id/boards/from-template`, docs/product/features/board-templates.md).
 */
export type TemplateId = 'blank' | 'sprint' | 'content' | 'personal';

export const TEMPLATES: {id: TemplateId; title: MessageKey; description: MessageKey; lanes: MessageKey[]}[] = [
  {id: 'blank', title: 'tpl.blank', description: 'tpl.blank.desc', lanes: []},
  {id: 'sprint', title: 'tpl.sprint', description: 'tpl.sprint.desc', lanes: ['tpl.lane.backlog', 'tpl.lane.inProgress', 'tpl.lane.review', 'tpl.lane.done']},
  {id: 'content', title: 'tpl.content', description: 'tpl.content.desc', lanes: ['tpl.lane.ideas', 'tpl.lane.drafting', 'tpl.lane.review', 'tpl.lane.scheduled', 'tpl.lane.published']},
  {id: 'personal', title: 'tpl.personal', description: 'tpl.personal.desc', lanes: ['tpl.lane.todo', 'tpl.lane.doing', 'tpl.lane.done']},
];

export type Intent = 'team' | 'personal' | 'school';
export const INTENT_TEMPLATE: Record<Intent, TemplateId> = {team: 'sprint', personal: 'personal', school: 'blank'};

/** A board from a starter, with its sample cards unless `cards: false`. `key`: the attempt's key (one per click). */
export async function createBoardFromTemplate(
  workspaceId: number,
  id: TemplateId,
  name: string,
  t: (key: MessageKey) => string,
  {cards = true, key = newAttemptKey()}: {cards?: boolean; key?: string} = {}
): Promise<number> {
  const template = TEMPLATES.find(item => item.id === id) ?? TEMPLATES[0]!;
  const lanes = template.lanes.map(lane => t(lane).slice(0, 80));
  const made = await createFromTemplate(workspaceId, {name, key, cards, builtin: template.id, ...(lanes.length ? {listNames: lanes} : {})});
  return made.id;
}
