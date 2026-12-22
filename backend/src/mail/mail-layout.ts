const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char] ?? char);

export const MAIL_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export interface MailCard {
  title: string;
  preview: string;
  content: string[];
  footnote: string;
}

export const mailHeading = (text: string) =>
  `<h1 style="margin:24px 0 8px;font-family:${MAIL_FONT};font-size:22px;line-height:1.3;font-weight:700;color:#111827;">${escapeHtml(text)}</h1>`;

export const mailParagraph = (text: string) =>
  `<p style="margin:0 0 24px;font-family:${MAIL_FONT};font-size:15px;line-height:1.6;color:#4b5563;">${escapeHtml(text)}</p>`;

export function mailButton(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td align="center" bgcolor="#2563eb" style="border-radius:8px;background-color:#2563eb;">
<a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:12px 20px;font-family:${MAIL_FONT};font-size:15px;font-weight:600;line-height:1;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(label)}</a>
</td></tr></table>`;
}

export const mailNote = (text: string) =>
  `<p style="margin:24px 0 0;font-family:${MAIL_FONT};font-size:13px;line-height:1.5;color:#6b7280;">${escapeHtml(text)}</p>`;

export const mailLinkFallback = (url: string) =>
  `<p style="margin:16px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;font-family:${MAIL_FONT};font-size:12px;line-height:1.5;color:#9ca3af;">Button not working? Paste this link into your browser:<br><a href="${escapeHtml(url)}" target="_blank" style="color:#2563eb;word-break:break-all;">${escapeHtml(url)}</a></p>`;

export function mailCard(card: MailCard): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(card.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f7f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(card.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f6f7f9;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
<tr><td style="padding:32px;font-family:${MAIL_FONT};color:#111827;">
${card.content.join('\n')}
</td></tr>
</table>
<p style="margin:16px 0 0;max-width:480px;font-family:${MAIL_FONT};font-size:12px;line-height:1.5;color:#9ca3af;text-align:center;">${escapeHtml(card.footnote)}</p>
</td></tr>
</table>
</body>
</html>`;
}
