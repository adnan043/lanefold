import {mailFooter, privacyUrlFrom} from './footer';
import {NOTIFICATION_STRINGS, type Forms} from './notification-templates';
import {clean, escapeHtml, isMailLocale, type MailLocale} from './templates';

/**
 * Morning digest email strings in the 20 launch languages (PRIV-7), same pattern as notification-templates.ts.
 * COUNTS only: no names, titles or addresses ever go in. The dynamic values are three integers and the site's links.
 *
 * REVIEW STATUS: English is final; the other 19 are careful machine drafts that need native review (needs-review).
 */
export interface DigestStrings {
  due: Forms;
  overdue: Forms;
  mentions: Forms;
  /** {summary} */
  subject: string;
  /** {summary} */
  intro: string;
  open: string;
  reason: string;
  /** The settings link's words. */
  settings: string;
}

const same = (s: string): Forms => ({other: s});

export const DIGEST_STRINGS: Record<MailLocale, DigestStrings> = {
  en: {
    due: {one: '{count} card due today', other: '{count} cards due today'},
    overdue: {one: '{count} overdue card', other: '{count} overdue cards'},
    mentions: {one: '{count} unread mention or assignment', other: '{count} unread mentions and assignments'},
    subject: 'Your Lanefold morning: {summary}',
    intro: 'Good morning. In Lanefold you have {summary}.',
    open: 'Open My Day',
    reason: 'You get this because you turned on the morning digest.',
    settings: 'Notification settings',
  },
  // needs-review: every locale below.
  bn: {
    due: same('আজ জমা দেওয়ার {count}টি কার্ড'),
    overdue: same('মেয়াদোত্তীর্ণ {count}টি কার্ড'),
    mentions: same('না-পড়া {count}টি উল্লেখ বা অ্যাসাইনমেন্ট'),
    subject: 'Lanefold-এ আপনার সকাল: {summary}',
    intro: 'সুপ্রভাত। Lanefold-এ আপনার আছে {summary}।',
    open: 'My Day খুলুন',
    reason: 'আপনি মর্নিং ডাইজেস্ট চালু করেছেন বলে এটি পাচ্ছেন।',
    settings: 'নোটিফিকেশন সেটিংস',
  },
  hi: {
    due: same('आज देय {count} कार्ड'),
    overdue: same('{count} अतिदेय कार्ड'),
    mentions: same('{count} अपठित उल्लेख या असाइनमेंट'),
    subject: 'Lanefold पर आपकी सुबह: {summary}',
    intro: 'सुप्रभात। Lanefold में आपके पास {summary} हैं।',
    open: 'My Day खोलें',
    reason: 'आपको यह इसलिए मिल रहा है क्योंकि आपने मॉर्निंग डाइजेस्ट चालू किया है।',
    settings: 'सूचना सेटिंग्स',
  },
  ur: {
    due: same('آج واجب {count} کارڈ'),
    overdue: same('{count} تاخیر شدہ کارڈ'),
    mentions: same('{count} نہ پڑھے گئے تذکرے یا اسائنمنٹس'),
    subject: 'Lanefold پر آپ کی صبح: {summary}',
    intro: 'صبح بخیر۔ Lanefold میں آپ کے پاس {summary} ہیں۔',
    open: 'My Day کھولیں',
    reason: 'آپ کو یہ اس لیے مل رہا ہے کہ آپ نے صبح کا خلاصہ آن کیا ہے۔',
    settings: 'اطلاعات کی ترتیبات',
  },
  ar: {
    due: same('{count} من البطاقات مستحقة اليوم'),
    overdue: same('{count} من البطاقات المتأخرة'),
    mentions: same('{count} من الإشارات أو التكليفات غير المقروءة'),
    subject: 'صباحك في Lanefold: {summary}',
    intro: 'صباح الخير. لديك في Lanefold: {summary}.',
    open: 'افتح يومي (My Day)',
    reason: 'تصلك هذه الرسالة لأنك فعّلت الملخص الصباحي.',
    settings: 'إعدادات الإشعارات',
  },
  fa: {
    due: same('{count} کارت با موعد امروز'),
    overdue: same('{count} کارت عقب‌افتاده'),
    mentions: same('{count} اشاره یا واگذاری خوانده‌نشده'),
    subject: 'صبح شما در Lanefold: {summary}',
    intro: 'صبح بخیر. در Lanefold این‌ها را دارید: {summary}.',
    open: 'باز کردن My Day',
    reason: 'این ایمیل را دریافت می‌کنید چون خلاصهٔ صبحگاهی را روشن کرده‌اید.',
    settings: 'تنظیمات اعلان‌ها',
  },
  es: {
    due: {one: '{count} tarjeta que vence hoy', other: '{count} tarjetas que vencen hoy'},
    overdue: {one: '{count} tarjeta vencida', other: '{count} tarjetas vencidas'},
    mentions: {one: '{count} mención o asignación sin leer', other: '{count} menciones y asignaciones sin leer'},
    subject: 'Tu mañana en Lanefold: {summary}',
    intro: 'Buenos días. En Lanefold tienes {summary}.',
    open: 'Abrir Mi día',
    reason: 'Recibes esto porque activaste el resumen matutino.',
    settings: 'Ajustes de notificaciones',
  },
  fr: {
    due: {one: '{count} carte à rendre aujourd’hui', other: '{count} cartes à rendre aujourd’hui'},
    overdue: {one: '{count} carte en retard', other: '{count} cartes en retard'},
    mentions: {one: '{count} mention ou attribution non lue', other: '{count} mentions et attributions non lues'},
    subject: 'Votre matinée Lanefold : {summary}',
    intro: 'Bonjour. Dans Lanefold, vous avez {summary}.',
    open: 'Ouvrir Ma journée',
    reason: 'Vous recevez cet e-mail car vous avez activé le résumé du matin.',
    settings: 'Paramètres des notifications',
  },
  pt: {
    due: {one: '{count} cartão com prazo hoje', other: '{count} cartões com prazo hoje'},
    overdue: {one: '{count} cartão atrasado', other: '{count} cartões atrasados'},
    mentions: {one: '{count} menção ou atribuição não lida', other: '{count} menções e atribuições não lidas'},
    subject: 'Sua manhã no Lanefold: {summary}',
    intro: 'Bom dia. No Lanefold você tem {summary}.',
    open: 'Abrir Meu dia',
    reason: 'Você recebe isto porque ativou o resumo da manhã.',
    settings: 'Configurações de notificações',
  },
  de: {
    due: {one: '{count} Karte heute fällig', other: '{count} Karten heute fällig'},
    overdue: {one: '{count} überfällige Karte', other: '{count} überfällige Karten'},
    mentions: {one: '{count} ungelesene Erwähnung oder Zuweisung', other: '{count} ungelesene Erwähnungen und Zuweisungen'},
    subject: 'Dein Lanefold-Morgen: {summary}',
    intro: 'Guten Morgen. In Lanefold hast du {summary}.',
    open: 'Mein Tag öffnen',
    reason: 'Du bekommst diese E-Mail, weil du die Morgenübersicht eingeschaltet hast.',
    settings: 'Benachrichtigungseinstellungen',
  },
  it: {
    due: {one: '{count} scheda in scadenza oggi', other: '{count} schede in scadenza oggi'},
    overdue: {one: '{count} scheda scaduta', other: '{count} schede scadute'},
    mentions: {one: '{count} menzione o assegnazione non letta', other: '{count} menzioni e assegnazioni non lette'},
    subject: 'La tua mattina su Lanefold: {summary}',
    intro: 'Buongiorno. Su Lanefold hai {summary}.',
    open: 'Apri La mia giornata',
    reason: 'Ricevi questa email perché hai attivato il riepilogo del mattino.',
    settings: 'Impostazioni delle notifiche',
  },
  ru: {
    due: {one: '{count} карточка со сроком сегодня', few: '{count} карточки со сроком сегодня', many: '{count} карточек со сроком сегодня', other: '{count} карточки со сроком сегодня'},
    overdue: {one: '{count} просроченная карточка', few: '{count} просроченные карточки', many: '{count} просроченных карточек', other: '{count} просроченной карточки'},
    mentions: {one: '{count} непрочитанное упоминание или назначение', few: '{count} непрочитанных упоминания и назначения', many: '{count} непрочитанных упоминаний и назначений', other: '{count} непрочитанных упоминаний и назначений'},
    subject: 'Ваше утро в Lanefold: {summary}',
    intro: 'Доброе утро. В Lanefold у вас: {summary}.',
    open: 'Открыть «Мой день»',
    reason: 'Вы получаете это письмо, потому что включили утреннюю сводку.',
    settings: 'Настройки уведомлений',
  },
  tr: {
    due: same('bugün teslim tarihi olan {count} kart'),
    overdue: same('{count} gecikmiş kart'),
    mentions: same('{count} okunmamış bahsetme veya atama'),
    subject: 'Lanefold sabahınız: {summary}',
    intro: 'Günaydın. Lanefold\'da şunlar var: {summary}.',
    open: 'Günüm\'ü aç',
    reason: 'Bunu sabah özetini açtığınız için alıyorsunuz.',
    settings: 'Bildirim ayarları',
  },
  id: {
    due: same('{count} kartu jatuh tempo hari ini'),
    overdue: same('{count} kartu terlambat'),
    mentions: same('{count} sebutan atau penugasan belum dibaca'),
    subject: 'Pagi Anda di Lanefold: {summary}',
    intro: 'Selamat pagi. Di Lanefold Anda punya {summary}.',
    open: 'Buka Hari Saya',
    reason: 'Anda menerima ini karena mengaktifkan ringkasan pagi.',
    settings: 'Pengaturan notifikasi',
  },
  zh: {
    due: same('{count} 张今天到期的卡片'),
    overdue: same('{count} 张逾期卡片'),
    mentions: same('{count} 条未读提及或分配'),
    subject: '你的 Lanefold 早间摘要：{summary}',
    intro: '早上好。你在 Lanefold 中有 {summary}。',
    open: '打开我的一天',
    reason: '你收到这封邮件是因为你开启了早间摘要。',
    settings: '通知设置',
  },
  ja: {
    due: same('今日が期限のカード {count} 件'),
    overdue: same('期限切れのカード {count} 件'),
    mentions: same('未読のメンションまたは割り当て {count} 件'),
    subject: 'Lanefold の朝のまとめ: {summary}',
    intro: 'おはようございます。Lanefold に {summary} があります。',
    open: 'マイデイを開く',
    reason: '朝のまとめをオンにしているため、このメールが届いています。',
    settings: '通知設定',
  },
  ko: {
    due: same('오늘 마감인 카드 {count}개'),
    overdue: same('기한이 지난 카드 {count}개'),
    mentions: same('읽지 않은 멘션 또는 할당 {count}개'),
    subject: 'Lanefold 아침 요약: {summary}',
    intro: '좋은 아침입니다. Lanefold에 {summary}이(가) 있습니다.',
    open: '내 하루 열기',
    reason: '아침 요약을 켜 두셨기 때문에 이 메일을 받습니다.',
    settings: '알림 설정',
  },
  vi: {
    due: same('{count} thẻ đến hạn hôm nay'),
    overdue: same('{count} thẻ quá hạn'),
    mentions: same('{count} lượt nhắc hoặc giao việc chưa đọc'),
    subject: 'Buổi sáng Lanefold của bạn: {summary}',
    intro: 'Chào buổi sáng. Trong Lanefold bạn có {summary}.',
    open: 'Mở Ngày của tôi',
    reason: 'Bạn nhận được thư này vì đã bật bản tóm tắt buổi sáng.',
    settings: 'Cài đặt thông báo',
  },
  th: {
    due: same('การ์ดครบกำหนดวันนี้ {count} ใบ'),
    overdue: same('การ์ดเลยกำหนด {count} ใบ'),
    mentions: same('การกล่าวถึงหรือการมอบหมายที่ยังไม่อ่าน {count} รายการ'),
    subject: 'เช้านี้ใน Lanefold: {summary}',
    intro: 'อรุณสวัสดิ์ ใน Lanefold คุณมี {summary}',
    open: 'เปิดวันของฉัน',
    reason: 'คุณได้รับอีเมลนี้เพราะเปิดสรุปยามเช้าไว้',
    settings: 'การตั้งค่าการแจ้งเตือน',
  },
  sw: {
    due: same('kadi {count} zinazotakiwa leo'),
    overdue: same('kadi {count} zilizochelewa'),
    mentions: same('kutajwa au kukabidhiwa {count} ambako hakujasomwa'),
    subject: 'Asubuhi yako kwenye Lanefold: {summary}',
    intro: 'Habari za asubuhi. Kwenye Lanefold una {summary}.',
    open: 'Fungua Siku Yangu',
    reason: 'Unapokea hii kwa sababu uliwasha muhtasari wa asubuhi.',
    settings: 'Mipangilio ya arifa',
  },
};

const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_m, key: string) => values[key] ?? '');

function pick(forms: Forms, count: number, locale: MailLocale): string {
  let cat: keyof Forms = 'other';
  try {
    cat = new Intl.PluralRules(locale).select(count) as keyof Forms;
  } catch {
    /* `other` below */
  }
  return fill(forms[cat] ?? forms.other, {count: String(count)});
}

function joinList(parts: string[], locale: MailLocale): string {
  try {
    return new Intl.ListFormat(locale, {type: 'conjunction', style: 'long'}).format(parts);
  } catch {
    return parts.join(', ');
  }
}

export interface DigestLinks {
  /** My Day in the app. */
  myDay: string;
  /** Settings > Notifications in the app. */
  settings: string;
  /** The person's one-click unsubscribe page (no sign-in needed), when tokens can be made. */
  unsubscribe?: string | null;
}

/** Pure: the digest email for one person in their language (unknown locale: English). Counts only. */
export function renderLocalizedDigestEmail(
  counts: {due: number; overdue: number; mentions: number},
  links: DigestLinks,
  localeInput?: string | null,
): {subject: string; text: string; html: string} {
  const locale: MailLocale = isMailLocale(localeInput) ? localeInput : 'en';
  const s = DIGEST_STRINGS[locale];
  const n = (v: number) => Math.max(0, Math.floor(Number(v) || 0));
  const parts: string[] = [];
  if (n(counts.due) > 0) parts.push(pick(s.due, n(counts.due), locale));
  if (n(counts.overdue) > 0) parts.push(pick(s.overdue, n(counts.overdue), locale));
  if (n(counts.mentions) > 0) parts.push(pick(s.mentions, n(counts.mentions), locale));
  const summary = joinList(parts, locale);
  const myDay = clean(links.myDay, 300);
  const settings = clean(links.settings, 300);
  const noreply = NOTIFICATION_STRINGS[locale].noreply;
  const subject = clean(fill(s.subject, {summary}), 150);
  const intro = fill(s.intro, {summary});
  const footer = mailFooter(locale, {privacy: privacyUrlFrom(myDay), unsubscribe: links.unsubscribe ? clean(links.unsubscribe, 300) : null});
  const text = [intro, '', `${s.open}: ${myDay}`, '', s.reason, `${s.settings}: ${settings}`, noreply, ...footer.text].join('\n');
  const dir = locale === 'ar' || locale === 'ur' || locale === 'fa' ? 'rtl' : 'ltr';
  const html =
    `<!doctype html><html lang="${locale}" dir="${dir}"><body>` +
    `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(myDay)}">${escapeHtml(s.open)}</a></p>` +
    `<p style="color:#666;font-size:12px">${escapeHtml(s.reason)} <a href="${escapeHtml(settings)}">${escapeHtml(s.settings)}</a></p>` +
    `<p style="color:#666;font-size:12px">${escapeHtml(noreply)}</p>${footer.html}</body></html>`;
  return {subject, text, html};
}
