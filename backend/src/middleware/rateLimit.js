const { ApiError } = require("../utils/apiError");

// In-memory fixed window. Sufficient for one backend process.
const createRateLimiter = ({ windowMs, max, key = (req) => req.ip, countOnlyFailures = false }) => {
  const hits = new Map();
  const current = (k) => {
    const now = Date.now();
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 10000) {
        for (const [other, v] of hits) if (v.resetAt <= now) hits.delete(other);
        if (hits.size > 10000) hits.clear();
      }
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(k, entry);
    }
    return entry;
  };
  return (req, res, next) => {
    const entry = current(key(req) || "unknown");
    if (entry.count >= max) {
      res.set("Retry-After", String(Math.ceil((entry.resetAt - Date.now()) / 1000)));
      return next(new ApiError(429, "Too many requests"));
    }
    if (countOnlyFailures) {
      res.on("finish", () => {
        if (res.statusCode === 401) entry.count += 1;
      });
    } else {
      entry.count += 1;
    }
    next();
  };
};

module.exports = { createRateLimiter };
