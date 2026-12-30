import {mailFooter, privacyUrlFrom} from '../mail/footer';
import {NOTIFICATION_STRINGS} from '../mail/notification-templates';
import {clean, defang, escapeHtml, isMailLocale, type MailLocale} from '../mail/templates';

/**
 * The Flow email action (A6), PURE parts (flows-expansion.md "Email action"): the caps, the keys and the email itself.
 *
 * The flow's author writes the subject and body (plain text, `{card}`, `{list}`, `{board}` placeholders). Everything is
 * `clean()`ed (no control, line-break or bidi characters in the subject) and the author's text is `defang()`ed, so an
 * address or link typed into a flow is never made clickable by the reader's mail client (SEC-2: the site's own sender
 * must not carry links nobody checked). The only link is the card's own. No email address of anyone goes in.
 *
 * REVIEW STATUS: English is final; the 19 other languages are machine drafts that need native review (needs-review).
 */

/** Flow emails a workspace may send per UTC day: a busy team's alerts fit, and one bad flow cannot use up the site's
 * platform email allowance, which also carries every workspace's sign-in and invite emails. */
export const FLOW_EMAILS_PER_DAY = 200;
/** Recipients one email action reaches (assignees and watchers are capped at 50 on a card). */
export const MAX_EMAIL_RECIPIENTS = 50;

/** Hours since the epoch: the hourly cap's bucket (one email per person per flow per card per hour). */
export const epochHour = (now = Date.now()) => Math.floor(now / 3_600_000);

/** The platform's idempotency key for one email: our own ids only (never an address). A retry builds the same key. */
export const emailKey = (flowId: number, cardId: number, userId: number, hour: number) => `flowmail-${flowId}-${cardId}-${userId}-${hour}`;

/** The job key of one email action on one card in one hour: a repeated chain in the same hour queues it once. */
export const emailJobKey = (flowId: number, cardId: number, index: number, hour: number) => `flow-email-${flowId}-${cardId}-${index}-${hour}`;

type Strings = {intro: string; openCard: string};

const S: Record<MailLocale, Strings> = {
  en: {intro: 'The automation “{flow}” on the board {board} sent this message:', openCard: 'Open the card:'},
  // needs-review: every locale below.
  bn: {intro: '{board} বোর্ডের “{flow}” অটোমেশন এই বার্তাটি পাঠিয়েছে:', openCard: 'কার্ডটি খুলুন:'},
  hi: {intro: '{board} बोर्ड के ऑटोमेशन “{flow}” ने यह संदेश भेजा है:', openCard: 'कार्ड खोलें:'},
  ur: {intro: '{board} بورڈ کی آٹومیشن “{flow}” نے یہ پیغام بھیجا ہے:', openCard: 'کارڈ کھولیں:'},
  ar: {intro: 'أرسلت الأتمتة «{flow}» في اللوحة {board} هذه الرسالة:', openCard: 'افتح البطاقة:'},
  fa: {intro: 'خودکارسازی «{flow}» در بورد {board} این پیام را فرستاده است:', openCard: 'باز کردن کارت:'},
  es: {intro: 'La automatización «{flow}» del tablero {board} envió este mensaje:', openCard: 'Abrir la tarjeta:'},
  fr: {intro: 'L’automatisation « {flow} » du tableau {board} a envoyé ce message :', openCard: 'Ouvrir la carte :'},
  pt: {intro: 'A automação “{flow}” do quadro {board} enviou esta mensagem:', openCard: 'Abrir o cartão:'},
  de: {intro: 'Die Automatisierung „{flow}“ auf dem Board {board} hat diese Nachricht gesendet:', openCard: 'Karte öffnen:'},
  it: {intro: 'L’automazione «{flow}» della bacheca {board} ha inviato questo messaggio:', openCard: 'Apri la scheda:'},
  ru: {intro: 'Автоматизация «{flow}» на доске {board} отправила это сообщение:', openCard: 'Открыть карточку:'},
  tr: {intro: '{board} panosundaki “{flow}” otomasyonu bu mesajı gönderdi:', openCard: 'Kartı aç:'},
  id: {intro: 'Otomasi “{flow}” di papan {board} mengirim pesan ini:', openCard: 'Buka kartu:'},
  zh: {intro: '看板 {board} 上的自动化“{flow}”发送了这条消息：', openCard: '打开卡片：'},
  ja: {intro: 'ボード {board} のオートメーション「{flow}」がこのメッセージを送信しました：', openCard: 'カードを開く：'},
  ko: {intro: '보드 {board}의 자동화 “{flow}”이(가) 이 메시지를 보냈습니다:', openCard: '카드 열기:'},
  vi: {intro: 'Tự động hóa “{flow}” trên bảng {board} đã gửi tin nhắn này:', openCard: 'Mở thẻ:'},
  th: {intro: 'ระบบอัตโนมัติ “{flow}” บนบอร์ด {board} ส่งข้อความนี้:', openCard: 'เปิดการ์ด:'},
  sw: {intro: 'Uendeshaji otomatiki “{flow}” kwenye ubao {board} umetuma ujumbe huu:', openCard: 'Fungua kadi:'},
};

const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (m, key: string) => (key in values ? values[key]! : m));

export type FlowEmailInput = {
  subject: string;
  body: string;
  flowName: string;
  card: string;
  list: string;
  board: string;
  /** The card's own link (`/app/b/<board>/c/<card>`). */
  link: string;
  /** The app's link, for the notification settings. */
  appLink: string;
  locale?: string | null;
};

/** Pure: the email for one recipient in their language (the author's text stays as written). */
export function renderFlowEmail(input: FlowEmailInput): {subject: string; text: string; html: string} {
  const locale: MailLocale = isMailLocale(input.locale) ? input.locale : 'en';
  const s = S[locale];
  const n = NOTIFICATION_STRINGS[locale];
  // Placeholders are filled with CLEANED names, the result cleaned once more (the author's text), and defanged ONCE at
  // the very end, subject included: defang's word joiner would be turned into a space by a later clean().
  const names = {card: clean(input.card, 200), list: clean(input.list, 100), board: clean(input.board, 100)};
  const subject = defang(clean(fill(clean(input.subject, 200), names), 150) || clean(names.card, 150));
  // Line breaks of the body are kept; each line is cleaned (no control or bidi characters), then defanged.
  const lines = input.body.split(/\r?\n/).slice(0, 40).map(line => defang(clean(fill(clean(line, 1000), names), 1200)));
  const link = clean(input.link, 400);
  const settings = `${clean(input.appLink, 300).replace(/\/+$/, '')}/settings/notifications`;
  const intro = fill(s.intro, {flow: defang(clean(input.flowName, 80)), board: defang(names.board)});
  const footer = mailFooter(locale, {privacy: privacyUrlFrom(link)});
  const text = [intro, '', ...lines, '', `${s.openCard} ${link}`, '', `${n.reason} ${n.stop} ${settings}`, n.noreply, ...footer.text].join('\n');
  const dir = locale === 'ar' || locale === 'ur' || locale === 'fa' ? 'rtl' : 'ltr';
  const html =
    `<!doctype html><html lang="${locale}" dir="${dir}"><body>` +
    `<p>${escapeHtml(intro)}</p>` +
    `<p>${lines.map(escapeHtml).join('<br>')}</p>` +
    `<p><a href="${escapeHtml(link)}">${escapeHtml(s.openCard.replace(/\s*[:：]$/, ''))}</a></p>` +
    `<p style="color:#666;font-size:12px">${escapeHtml(n.reason)} <a href="${escapeHtml(settings)}">${escapeHtml(n.off)}</a>.</p>` +
    `<p style="color:#666;font-size:12px">${escapeHtml(n.noreply)}</p>${footer.html}</body></html>`;
  return {subject, text, html};
}
