/**
 * Shared look for outgoing emails, using the website's colors.
 * Tables and inline styles on purpose: Outlook and Gmail drop most other CSS.
 */
const LOGO_URL = 'https://purebullion.com/images/purebullion-logo.png';

export const EMAIL_FONT = "Raleway,'Segoe UI',Helvetica,Arial,sans-serif";

export const EMAIL_COLORS = {
  page: '#0B0E0F',
  card: '#121719',
  panel: '#171D1F',
  line: '#283136',
  gold: '#E7C042',
  text: '#F1F4F3',
  muted: '#A2ABA8',
} as const;

const GOLD_GRADIENT =
  'linear-gradient(135deg,#A48226 0%,#E7C042 38%,#FFF5CA 55%,#D5AB29 75%,#A78424 100%)';

/** Use for every value that comes from a user. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `label` must already be escaped. */
export function emailButton(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;">
  <tr>
    <td align="center" bgcolor="${EMAIL_COLORS.gold}" style="border-radius:8px;background-color:${EMAIL_COLORS.gold};background-image:${GOLD_GRADIENT};">
      <a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:15px 32px;font-family:${EMAIL_FONT};font-size:15px;line-height:20px;font-weight:600;color:#111111;text-decoration:none;">${label}</a>
    </td>
  </tr>
</table>`;
}

/** All fields are HTML, so escape user values before passing them in. */
export function renderEmailLayout(options: {
  /** Short text inboxes show next to the subject. */
  preview: string;
  title: string;
  intro: string;
  content: string;
  footer: string;
}): string {
  const { page, card, line, gold, text, muted } = EMAIL_COLORS;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="supported-color-schemes" content="dark" />
  <title>${options.title}</title>
  <style>
    @media only screen and (max-width: 480px) {
      .pb-page { padding: 16px 10px !important; }
      .pb-pad { padding-left: 20px !important; padding-right: 20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${page};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${page};">${options.preview}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${page}" style="background-color:${page};">
    <tr>
      <td class="pb-page" align="center" style="padding:36px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${card}" style="max-width:600px;background-color:${card};border:1px solid ${line};border-radius:12px;">
          <tr>
            <td class="pb-pad" align="center" style="padding:30px 36px 26px;border-bottom:1px solid ${line};">
              <img src="${LOGO_URL}" width="218" height="60" alt="PURE BULLION" style="display:block;width:218px;height:60px;border:0;font-family:${EMAIL_FONT};font-size:22px;font-weight:700;color:${gold};" />
            </td>
          </tr>
          <tr>
            <td class="pb-pad" style="padding:32px 36px 0;font-family:${EMAIL_FONT};">
              <h1 style="margin:0;font-size:24px;line-height:32px;font-weight:700;color:${text};">${options.title}</h1>
              <p style="margin:8px 0 0;font-size:15px;line-height:24px;color:${muted};">${options.intro}</p>
            </td>
          </tr>
          <tr>
            <td class="pb-pad" style="padding:24px 36px 36px;font-family:${EMAIL_FONT};">
${options.content}
            </td>
          </tr>
          <tr>
            <td class="pb-pad" align="center" style="padding:20px 36px 24px;border-top:1px solid ${line};font-family:${EMAIL_FONT};font-size:12px;line-height:20px;color:${muted};">
              ${options.footer}<br />
              &copy; ${new Date().getFullYear()} Pure Bullion. All rights reserved.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
