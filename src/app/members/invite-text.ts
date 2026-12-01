export type EmailStatus = 'queued' | 'sent' | 'failed' | 'not_configured' | 'suppressed';
export type EmailPreview = {subject: string; text: string; configured: boolean};
