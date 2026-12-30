const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const env = require("./config/env");
const { redactQrTokens } = require("./config/security");
const v1Routes = require("./routes/v1");
const { errorHandler } = require("./middleware/errorHandler");
const { ApiError } = require("./utils/apiError");

const app = express();

app.disable("x-powered-by");
if (env.trustProxy > 0) app.set("trust proxy", env.trustProxy);

app.use((req, res, next) => {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Resource-Policy": "same-site",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  if (env.nodeEnv === "production") {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  res.set(headers);
  next();
});

const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser clients and same-origin no-origin requests.
    if (!origin) return callback(null, true);
    if (env.corsOrigins.length === 0) return callback(new Error("CORS_ORIGIN is not configured"));
    if (env.corsOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "2mb" }));
// Keep public QR tokens out of access logs.
morgan.token("url", (req) => redactQrTokens(req.originalUrl || req.url));
morgan.token("referrer", (req) => redactQrTokens(req.headers.referer || req.headers.referrer));
if (env.nodeEnv !== "test") app.use(morgan(env.nodeEnv === "production" ? "combined" : "dev"));

app.get("/health", (_req, res) => {
  res.json({ success: true, message: "Backend foundation alive" });
});

app.use("/api/v1", v1Routes);

app.use((_req, _res, next) => {
  next(new ApiError(404, "Route not found"));
});

app.use(errorHandler);

module.exports = { app };

