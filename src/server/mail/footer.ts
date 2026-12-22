import {escapeHtml, isMailLocale, type MailLocale} from './templates';

/**
 * The shared footer line of every email the app sends itself: a link to the privacy policy (`/privacy/`). 20 launch
 * languages. Opt-in emails link to the notification settings in their body instead of an unsubscribe link (the
 * platform's email allows no own unsubscribe link: docs/agent/email.md "Never").
 *
 * REVIEW STATUS: English is final; the 19 other languages are machine drafts that need native review (needs-review).
 */
interface FooterStrings {
  /** The privacy policy link's words. */
  privacy: string;
}

const F: Record<MailLocale, FooterStrings> = {
  en: {privacy: 'Privacy policy'},
  // needs-review: every locale below.
  bn: {privacy: 'গোপনীয়তা নীতি'},
  hi: {privacy: 'गोपनीयता नीति'},
  ur: {privacy: 'رازداری کی پالیسی'},
  ar: {privacy: 'سياسة الخصوصية'},
  fa: {privacy: 'سیاست حریم خصوصی'},
  es: {privacy: 'Política de privacidad'},
  fr: {privacy: 'Politique de confidentialité'},
  pt: {privacy: 'Política de privacidade'},
  de: {privacy: 'Datenschutzerklärung'},
  it: {privacy: 'Informativa sulla privacy'},
  ru: {privacy: 'Политика конфиденциальности'},
  tr: {privacy: 'Gizlilik politikası'},
  id: {privacy: 'Kebijakan privasi'},
  zh: {privacy: '隐私政策'},
  ja: {privacy: 'プライバシーポリシー'},
  ko: {privacy: '개인정보 처리방침'},
  vi: {privacy: 'Chính sách quyền riêng tư'},
  th: {privacy: 'นโยบายความเป็นส่วนตัว'},
  sw: {privacy: 'Sera ya faragha'},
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

/** The footer lines: plain text and HTML. */
export function mailFooter(locale: string | null | undefined, opts: {privacy: string | null}): {text: string[]; html: string} {
  const s = footerStrings(locale);
  const text: string[] = [];
  const html: string[] = [];
  if (opts.privacy) {
    text.push(`${s.privacy}: ${opts.privacy}`);
    html.push(`<a href="${escapeHtml(opts.privacy)}">${escapeHtml(s.privacy)}</a>`);
  }
  return {text, html: html.length ? `<p style="color:#666;font-size:12px">${html.join(' · ')}</p>` : ''};
}
