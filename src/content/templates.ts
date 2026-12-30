/**
 * The built-in board starters (docs/product/features/board-templates.md): their sample content and the public gallery's
 * words (`/templates/`, `/templates/<slug>/`). Repo content, never the database: the server builds a starter's
 * template payload from this (src/server/board-template.ts `starterPayload`), the app shows it in the New board
 * dialog and the gallery pages are prerendered from it.
 *
 * References are positions: a card's `list` and `labels`, a sub-card's `parent`, a field value's option. Dates are days
 * after the board is created. Sample text is English in every language (like the public pages); list names have a
 * message key so the app shows them in the person's language.
 */

export type StarterId = 'blank' | 'sprint' | 'content' | 'personal';

export type StarterCard = {
  list: number;
  title: string;
  description?: string;
  labels?: number[];
  priority?: 'none' | 'low' | 'medium' | 'high' | 'urgent';
  done?: boolean;
  cover?: string;
  parent?: number;
  dueInDays?: number;
  checklists?: {title: string; items: string[]}[];
  fields?: {field: number; value: string | number | boolean | number[]}[];
};

export type Starter = {
  id: StarterId;
  /** The gallery address (`/templates/<slug>/`) and the `?template=` value; null: not in the gallery. */
  slug: string | null;
  name: string;
  /** One line, for cards and the gallery list. */
  summary: string;
  /** The gallery page's meta description (about 150 characters). */
  seoDescription: string;
  /** The gallery page's paragraphs. */
  intro: string[];
  lists: {name: string; key: string; color?: string; wipLimit?: number}[];
  labels: {name: string; color: string}[];
  fields: {name: string; type: 'dropdown' | 'text' | 'number' | 'checkbox'; options?: {name: string; color: string}[]}[];
  cards: StarterCard[];
  /** Flow configs with references as position + 1 (the payload's flow shape). */
  flows: {name: string; config: Record<string, unknown>}[];
};

export const STARTERS: Starter[] = [
  {
    id: 'blank',
    slug: null,
    name: 'Blank board',
    summary: 'Start empty and add your own lists.',
    seoDescription: '',
    intro: [],
    lists: [],
    labels: [],
    fields: [],
    cards: [],
    flows: [],
  },
  {
    id: 'sprint',
    slug: 'team-sprint',
    name: 'Team sprint',
    summary: 'Backlog, In progress, Review and Done, with a work-in-progress limit.',
    seoDescription: 'A free kanban sprint board template: Backlog, In progress, Review and Done, with labels, a WIP limit, sample cards and a flow that completes finished cards.',
    intro: [
      'A simple sprint board for a small team. Cards start in Backlog, move to In progress when someone picks them up, and wait in Review until another person has looked at them.',
      'In progress has a limit of five cards, so work gets finished before new work starts. Moving a card into Done marks it complete for you.',
    ],
    lists: [
      {name: 'Backlog', key: 'tpl.lane.backlog'},
      {name: 'In progress', key: 'tpl.lane.inProgress', color: '#0090FF', wipLimit: 5},
      {name: 'Review', key: 'tpl.lane.review', color: '#8E4EC6'},
      {name: 'Done', key: 'tpl.lane.done', color: '#30A46C'},
    ],
    labels: [
      {name: 'Bug', color: '#E5484D'},
      {name: 'Feature', color: '#0090FF'},
      {name: 'Chore', color: '#8B8D98'},
    ],
    fields: [],
    cards: [
      {
        list: 0,
        title: 'Set up the sprint board',
        description: 'Agree with the team on how cards move from one list to the next.',
        labels: [2],
        priority: 'medium',
        dueInDays: 2,
        checklists: [{title: 'Kick-off', items: ['Invite the team', 'Agree when a card is ready for Review', 'Pick the first cards']}],
      },
      {list: 0, title: 'Sign-up form validation', labels: [1], priority: 'high', dueInDays: 7},
      {list: 0, title: 'Confirmation email wording', labels: [1], parent: 1},
      {list: 1, title: 'Fix the login redirect', labels: [0], priority: 'urgent', cover: 'red', dueInDays: 1},
      {list: 2, title: 'Update the onboarding guide', labels: [2]},
      {list: 3, title: 'Choose the sprint length', done: true},
    ],
    flows: [{name: 'Done means complete', config: {trigger: {kind: 'card_moved', laneId: 4}, conditions: [], actions: [{type: 'complete', done: true}]}}],
  },
  {
    id: 'content',
    slug: 'content-calendar',
    name: 'Content calendar',
    summary: 'From the first idea to the published post, with a field for the format.',
    seoDescription: 'A free content calendar board template: Ideas, Drafting, Review, Scheduled and Published, with channel labels, a format field and a publishing checklist.',
    intro: [
      'Plan blog posts, newsletters and social posts on one board. Every idea gets a card; the card moves right as it is written, reviewed and scheduled.',
      'Labels say which channel a piece is for, the Format field says what kind of piece it is, and due dates keep the calendar honest.',
    ],
    lists: [
      {name: 'Ideas', key: 'tpl.lane.ideas'},
      {name: 'Drafting', key: 'tpl.lane.drafting'},
      {name: 'Review', key: 'tpl.lane.review'},
      {name: 'Scheduled', key: 'tpl.lane.scheduled', color: '#FFC53D'},
      {name: 'Published', key: 'tpl.lane.published', color: '#30A46C'},
    ],
    labels: [
      {name: 'Blog', color: '#30A46C'},
      {name: 'Newsletter', color: '#F76B15'},
      {name: 'Social', color: '#8E4EC6'},
    ],
    fields: [
      {
        name: 'Format',
        type: 'dropdown',
        options: [
          {name: 'Article', color: '#0090FF'},
          {name: 'Video', color: '#E5484D'},
          {name: 'Thread', color: '#8E4EC6'},
        ],
      },
    ],
    cards: [
      {list: 0, title: 'Customer story: how a small team plans its week', labels: [0], fields: [{field: 0, value: 0}]},
      {list: 0, title: 'Ten keyboard shortcuts worth learning', labels: [2], fields: [{field: 0, value: 2}]},
      {
        list: 1,
        title: 'Monthly product update',
        labels: [1],
        dueInDays: 5,
        checklists: [{title: 'Before sending', items: ['Write the intro', 'Add screenshots', 'Proofread']}],
        fields: [{field: 0, value: 0}],
      },
      {list: 2, title: 'Launch announcement', labels: [0], priority: 'high', dueInDays: 3, fields: [{field: 0, value: 0}]},
      {list: 3, title: 'Launch thread for social', labels: [2], parent: 3, dueInDays: 4, fields: [{field: 0, value: 2}]},
      {list: 4, title: 'Welcome post', labels: [0], done: true},
    ],
    flows: [{name: 'Published means done', config: {trigger: {kind: 'card_moved', laneId: 5}, conditions: [], actions: [{type: 'complete', done: true}]}}],
  },
  {
    id: 'personal',
    slug: 'personal-tasks',
    name: 'Personal tasks',
    summary: 'To do, Doing and Done, for your own week.',
    seoDescription: 'A free personal task board template: To do, Doing and Done, with labels for home, work and errands, a checklist and due dates to plan your week.',
    intro: [
      'A small board for your own week. Write everything down in To do, keep only a few cards in Doing, and enjoy watching Done fill up.',
      'Labels split home, work and errands, and a due date on a card puts it on your My Day list when it comes up.',
    ],
    lists: [
      {name: 'To do', key: 'tpl.lane.todo'},
      {name: 'Doing', key: 'tpl.lane.doing', color: '#0090FF'},
      {name: 'Done', key: 'tpl.lane.done', color: '#30A46C'},
    ],
    labels: [
      {name: 'Home', color: '#30A46C'},
      {name: 'Work', color: '#0090FF'},
      {name: 'Errand', color: '#FFC53D'},
    ],
    fields: [],
    cards: [
      {list: 0, title: 'Plan the weekend', labels: [0], checklists: [{title: 'Ideas', items: ['Pick a walk', 'Book a table', 'Clear the inbox']}]},
      {list: 0, title: 'Renew the passport', labels: [2], priority: 'high', dueInDays: 14},
      {list: 1, title: 'Prepare the quarterly review', labels: [1], dueInDays: 3},
      {list: 0, title: 'Collect the numbers', labels: [1], parent: 2, dueInDays: 2},
      {list: 2, title: 'Set up this board', done: true},
    ],
    flows: [],
  },
];

export const starterById = (id: string): Starter | undefined => STARTERS.find(s => s.id === id);
export const starterBySlug = (slug: string): Starter | undefined => STARTERS.find(s => s.slug !== null && s.slug === slug);
/** The starters the public gallery shows (Blank has nothing to show). */
export const GALLERY = STARTERS.filter((s): s is Starter & {slug: string} => s.slug !== null);

/** The gallery pages' words (`src/pages/templates/`). */
export const TEMPLATES_PAGE = {
  title: 'Board templates',
  description: 'Free kanban board templates for {name}: a team sprint, a content calendar and a personal task board, each with lists, labels and sample cards to start from.',
  eyebrow: 'Templates',
  heading: 'Start from a board that already works',
  lede: 'Each template is a real board with lists, labels and a few sample cards. Use one, then make it yours: rename the lists, change the labels, delete the samples.',
  listsLabel: 'lists',
  cardsLabel: 'cards',
  open: 'See the template',
  use: 'Use this template',
  back: 'All templates',
  previewHeading: 'What is on the board',
  previewLabel: 'Preview of the board',
  more: 'more',
  done: 'Done',
  subCard: 'Sub-card',
  checklist: 'Checklist',
  flowsHeading: 'Automations included',
  closing: {title: 'Make it your own', body: 'Every list, label and card can be changed or deleted. Save your own boards as templates for your workspace too.'},
};
