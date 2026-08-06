/**
 * Development / preview provider — never sends real email.
 * Logs a clear preview to the console.
 * @returns {import('./emailProvider').EmailProvider}
 */
const createConsoleEmailProvider = () => ({
  name: "console",
  async send({ to, subject, text, html }) {
    const preview = {
      provider: "console",
      to,
      subject,
      text,
      htmlLength: html ? html.length : 0,
      at: new Date().toISOString(),
    };
    console.log("[email:console] preview", JSON.stringify(preview, null, 2));
    return { messageId: `console-${Date.now()}`, previewOnly: true };
  },
});

module.exports = { createConsoleEmailProvider };
