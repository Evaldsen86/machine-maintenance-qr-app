const nodemailer = require("nodemailer");

/**
 * SMTP provider (Microsoft 365, Google Workspace, or any SMTP relay).
 * @param {object} config
 * @param {string} config.host
 * @param {number} config.port
 * @param {boolean} config.secure
 * @param {string} [config.user]
 * @param {string} [config.pass]
 * @param {string} config.from
 * @returns {import('./emailProvider').EmailProvider}
 */
const createSmtpEmailProvider = (config) => {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth:
      config.user && config.pass
        ? { user: config.user, pass: config.pass }
        : undefined,
  });

  return {
    name: "smtp",
    async send({ to, subject, text, html, headers, messageId }) {
      const info = await transporter.sendMail({
        from: config.from,
        to,
        subject,
        text,
        html,
        headers,
        messageId,
      });
      return {
        messageId: info.messageId || null,
        previewOnly: false,
      };
    },
  };
};

module.exports = { createSmtpEmailProvider };
