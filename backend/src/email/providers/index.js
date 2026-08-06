const { createConsoleEmailProvider } = require("./consoleEmailProvider");
const { createSmtpEmailProvider } = require("./smtpEmailProvider");

/**
 * Resolve provider from env config.
 * When email is disabled or provider is console, never touches SMTP.
 * @param {import('../../config/env')} env
 * @returns {import('./emailProvider').EmailProvider}
 */
const createEmailProvider = (env) => {
  if (!env.email.enabled || env.email.provider === "console") {
    return createConsoleEmailProvider();
  }

  if (env.email.provider === "smtp") {
    return createSmtpEmailProvider({
      host: env.email.smtp.host,
      port: env.email.smtp.port,
      secure: env.email.smtp.secure,
      user: env.email.smtp.user,
      pass: env.email.smtp.pass,
      from: env.email.from,
    });
  }

  console.warn(`[email] Unknown EMAIL_PROVIDER="${env.email.provider}", using console`);
  return createConsoleEmailProvider();
};

module.exports = { createEmailProvider };
