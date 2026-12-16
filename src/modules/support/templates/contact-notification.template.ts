import {
  EMAIL_COLORS,
  emailButton,
  escapeHtml,
  renderEmailLayout,
} from '../../../infrastructure/email/email-layout';

/** Always the live admin panel, also when the backend runs locally. */
const SUPPORT_URL = 'https://admin.purebullion.com/support';

export interface ContactNotification {
  name: string;
  email: string;
  phoneNumber?: string;
  message: string;
  receivedAt: Date;
}

function formatReceivedAt(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
    timeZoneName: 'short',
  }).format(date);
}

function detailRow(label: string, valueHtml: string, isLast = false): string {
  const border = isLast ? '' : `border-bottom:1px solid ${EMAIL_COLORS.line};`;
  return `<tr>
    <td style="padding:14px 18px;${border}">
      <div style="font-size:13px;line-height:18px;color:${EMAIL_COLORS.muted};">${label}</div>
      <div style="margin-top:2px;font-size:16px;line-height:24px;font-weight:600;color:${EMAIL_COLORS.text};word-break:break-word;">${valueHtml}</div>
    </td>
  </tr>`;
}

/** Email to the support inbox when somebody submits the website contact form. */
export function contactNotificationEmail(data: ContactNotification): {
  subject: string;
  html: string;
  text: string;
} {
  const { panel, line, gold, text } = EMAIL_COLORS;
  const received = formatReceivedAt(data.receivedAt);
  const phone = data.phoneNumber?.trim();
  const name = escapeHtml(data.name);
  const email = escapeHtml(data.email);
  const linkStyle = `color:${gold};text-decoration:none;`;
  const table = `role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${panel}"`;

  const phoneHtml = phone
    ? `<a href="tel:${escapeHtml(phone.replace(/[^+\d]/g, ''))}" style="${linkStyle}">${escapeHtml(phone)}</a>`
    : 'Not provided';

  const content = `<table ${table} style="background-color:${panel};border:1px solid ${line};border-radius:8px;">
  ${detailRow('Name', name)}
  ${detailRow('Email', `<a href="mailto:${email}" style="${linkStyle}">${email}</a>`)}
  ${detailRow('Phone', phoneHtml)}
  ${detailRow('Received', received, true)}
</table>
<h2 style="margin:28px 0 10px;font-size:16px;line-height:24px;font-weight:700;color:${text};">Message</h2>
<table ${table} style="background-color:${panel};border:1px solid ${line};border-radius:8px;">
  <tr>
    <td style="padding:18px;font-size:16px;line-height:26px;color:${text};word-break:break-word;">${escapeHtml(data.message).replace(/\r?\n/g, '<br />')}</td>
  </tr>
</table>
<div style="height:28px;line-height:28px;font-size:0;">&nbsp;</div>
${emailButton('Open in admin panel', SUPPORT_URL)}`;

  return {
    subject: `New contact message from ${data.name}`,
    html: renderEmailLayout({
      preview: escapeHtml(data.message.replace(/\s+/g, ' ').slice(0, 110)),
      title: 'New contact message',
      intro: `${name} sent a message through the website contact form.`,
      content,
      footer: 'Sent automatically by the contact form on purebullion.com.',
    }),
    text: [
      'New contact message',
      '',
      `Name: ${data.name}`,
      `Email: ${data.email}`,
      `Phone: ${phone || 'Not provided'}`,
      `Received: ${received}`,
      '',
      'Message:',
      data.message,
      '',
      `Open in admin panel: ${SUPPORT_URL}`,
    ].join('\n'),
  };
}
