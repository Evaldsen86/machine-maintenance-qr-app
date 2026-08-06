const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * Shared Danish Maskiina layout for transactional emails.
 * @param {{ title: string, intro: string, rows: Array<{ label: string, value: string }>, actionText?: string, actionUrl?: string, footerNote?: string }} opts
 */
const renderLayout = ({ title, intro, rows, actionText, actionUrl, footerNote }) => {
  const rowHtml = rows
    .filter((r) => r.value)
    .map(
      (r) =>
        `<tr>
          <td style="padding:8px 0;color:#555;font-size:14px;width:140px;vertical-align:top;">${escapeHtml(r.label)}</td>
          <td style="padding:8px 0;color:#111;font-size:14px;vertical-align:top;">${escapeHtml(r.value)}</td>
        </tr>`
    )
    .join("");

  const rowText = rows
    .filter((r) => r.value)
    .map((r) => `${r.label}: ${r.value}`)
    .join("\n");

  const actionHtml =
    actionUrl && actionText
      ? `<p style="margin:24px 0 8px;">
           <a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-size:14px;">
             ${escapeHtml(actionText)}
           </a>
         </p>
         <p style="font-size:12px;color:#666;">Eller åbn: ${escapeHtml(actionUrl)}</p>`
      : "";

  const actionTextBlock =
    actionUrl && actionText ? `\n\n${actionText}:\n${actionUrl}\n` : "";

  const html = `<!DOCTYPE html>
<html lang="da">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="background:#0f172a;color:#fff;padding:16px 20px;">
      <div style="font-size:18px;font-weight:600;">Maskiina</div>
      <div style="font-size:13px;opacity:0.85;margin-top:4px;">Maskinvedligeholdelse</div>
    </div>
    <div style="padding:20px;">
      <h1 style="margin:0 0 12px;font-size:18px;color:#111;">${escapeHtml(title)}</h1>
      <p style="margin:0 0 16px;font-size:14px;color:#333;line-height:1.5;">${escapeHtml(intro)}</p>
      <table style="width:100%;border-collapse:collapse;">${rowHtml}</table>
      ${actionHtml}
      <p style="margin:24px 0 0;font-size:12px;color:#888;">${escapeHtml(footerNote || "Denne e-mail er sendt automatisk fra Maskiina. Svar ikke direkte på denne besked.")}</p>
    </div>
  </div>
</body>
</html>`;

  const text = `${title}

${intro}

${rowText}${actionTextBlock}
${footerNote || "Denne e-mail er sendt automatisk fra Maskiina."}
`;

  return { html, text };
};

module.exports = { renderLayout, escapeHtml };
