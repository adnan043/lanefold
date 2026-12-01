import {escapeHtml, isMailLocale, type MailLocale} from './templates';

/**
 * The shared footer lines of every email the app sends itself: a link to the privacy policy (`/privacy/`) and, for the
 * opt-in emails, a one-click unsubscribe link (src/server/mail/unsubscribe.ts). 20 launch languages.
 *
 * REVIEW STATUS: English is final; the 19 other languages are machine drafts that need native review (needs-review).
 */
interface FooterStrings {
  /** The privacy policy link's words. */
  privacy: string;
  /** The one-click unsubscribe link's words (opt-in emails only). */
  unsubscribe: string;
}

const F: Record<MailLocale, FooterStrings> = {
  en: {privacy: 'Privacy policy', unsubscribe: 'Unsubscribe from these emails'},
  // needs-review: every locale below.
  bn: {privacy: 'গোপনীয়তা নীতি', unsubscribe: 'এই ইমেইলগুলো বন্ধ করুন'},
  hi: {privacy: 'गोपनीयता नीति', unsubscribe: 'इन ईमेल की सदस्यता छोड़ें'},
  ur: {privacy: 'رازداری کی پالیسی', unsubscribe: 'یہ ای میلز بند کریں'},
  ar: {privacy: 'سياسة الخصوصية', unsubscribe: 'إلغاء الاشتراك في هذه الرسائل'},
  fa: {privacy: 'سیاست حریم خصوصی', unsubscribe: 'لغو اشتراک این ایمیل‌ها'},
  es: {privacy: 'Política de privacidad', unsubscribe: 'Darse de baja de estos correos'},
  fr: {privacy: 'Politique de confidentialité', unsubscribe: 'Se désabonner de ces e-mails'},
  pt: {privacy: 'Política de privacidade', unsubscribe: 'Cancelar a inscrição nestes e-mails'},
  de: {privacy: 'Datenschutzerklärung', unsubscribe: 'Diese E-Mails abbestellen'},
  it: {privacy: 'Informativa sulla privacy', unsubscribe: 'Annulla l’iscrizione a queste email'},
  ru: {privacy: 'Политика конфиденциальности', unsubscribe: 'Отписаться от этих писем'},
  tr: {privacy: 'Gizlilik politikası', unsubscribe: 'Bu e-postalardan çık'},
  id: {privacy: 'Kebijakan privasi', unsubscribe: 'Berhenti berlangganan email ini'},
  zh: {privacy: '隐私政策', unsubscribe: '退订这些邮件'},
  ja: {privacy: 'プライバシーポリシー', unsubscribe: 'これらのメールの配信を停止'},
  ko: {privacy: '개인정보 처리방침', unsubscribe: '이 이메일 수신 거부'},
  vi: {privacy: 'Chính sách quyền riêng tư', unsubscribe: 'Hủy đăng ký các email này'},
  th: {privacy: 'นโยบายความเป็นส่วนตัว', unsubscribe: 'ยกเลิกการรับอีเมลเหล่านี้'},
  sw: {privacy: 'Sera ya faragha', unsubscribe: 'Jiondoe kwenye barua pepe hizi'},
};

export const footerStrings = (locale: string | null | undefined): FooterStrings => F[isMailLocale(locale) ? locale : 'en'];

/** `https://site/privacy/` from any absolute link of the site (an invite link, the app link), or `null`. */
export function privacyUrlFrom(link: string): string | null {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' || url.protocol === 'http:' ? `${url.origin}/privacy/` : null;
  } catch {
    return null;
  }
}

/** The footer lines: plain text and HTML. `unsubscribe` only for the opt-in emails. */
export function mailFooter(locale: string | null | undefined, opts: {privacy: string | null; unsubscribe?: string | null}): {text: string[]; html: string} {
  const s = footerStrings(locale);
  const text: string[] = [];
  const html: string[] = [];
  if (opts.unsubscribe) {
    text.push(`${s.unsubscribe}: ${opts.unsubscribe}`);
    html.push(`<a href="${escapeHtml(opts.unsubscribe)}">${escapeHtml(s.unsubscribe)}</a>`);
  }
  if (opts.privacy) {
    text.push(`${s.privacy}: ${opts.privacy}`);
    html.push(`<a href="${escapeHtml(opts.privacy)}">${escapeHtml(s.privacy)}</a>`);
  }
  return {text, html: html.length ? `<p style="color:#666;font-size:12px">${html.join(' · ')}</p>` : ''};
}
