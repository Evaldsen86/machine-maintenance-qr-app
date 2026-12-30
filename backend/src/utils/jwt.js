const jwt = require("jsonwebtoken");
const env = require("../config/env");

const signAccessToken = (user, sessionId) =>
  jwt.sign(
    {
      sub: user.id,
      companyId: user.companyId,
      isCompanyAdmin: Boolean(user.isCompanyAdmin),
      sid: sessionId,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn, algorithm: "HS256" }
  );

const verifyAccessToken = (token) => jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] });

module.exports = {
  signAccessToken,
  verifyAccessToken,
};
