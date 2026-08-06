/**
 * @typedef {object} SendEmailInput
 * @property {string} to
 * @property {string} subject
 * @property {string} text
 * @property {string} [html]
 * @property {Record<string, string>} [headers]
 *
 * @typedef {object} SendEmailResult
 * @property {string|null} messageId
 * @property {boolean} previewOnly
 */

/**
 * @typedef {object} EmailProvider
 * @property {string} name
 * @property {(input: SendEmailInput) => Promise<SendEmailResult>} send
 */

module.exports = {};
