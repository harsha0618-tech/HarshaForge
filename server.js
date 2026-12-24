"use strict";

const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const nodemailer = require("nodemailer");
const dotenv = require("dotenv");

const SITE_ROOT = __dirname;
dotenv.config({ path: path.join(SITE_ROOT, ".env") });

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PHONE_RE = /^[0-9+()\-\s]{7,20}$/;
const SERVICES = {
  "automating-processes": "Automating processes",
  "inventory-billing": "Inventory and billing management",
  "custom-software": "Custom software systems",
  websites: "Websites"
};
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT = 5;

function readText(value) {
  return typeof value === "string"
    ? value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").normalize("NFC").replace(/\s+/g, " ").trim()
    : "";
}

function buildTransport(config) {
  const port = Number(config.SMTP_PORT);
  const ready = config.SMTP_HOST && Number.isInteger(port) && port > 0 && port < 65536 &&
    config.SMTP_USER && config.SMTP_PASS && config.MAIL_FROM && config.MAIL_TO;
  if (!ready) return null;

  const secure = config.SMTP_SECURE
    ? String(config.SMTP_SECURE).toLowerCase() === "true"
    : port === 465;

  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: port,
    secure: secure,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS }
  });
}

function createApp(options) {
  options = options || {};
  const config = options.mailConfig || process.env;
  const mailer = options.transporter || buildTransport(config);
  const allowedOrigins = new Set(
    (options.allowedOrigins || config.ALLOWED_ORIGINS || "")
      .split(",").map(function (origin) { return origin.trim(); }).filter(Boolean)
  );
  const rateLimits = new Map();
  const sweepTimer = setInterval(function () {
    const now = Date.now();
    rateLimits.forEach(function (limit, key) {
      if (limit.resetAt <= now) rateLimits.delete(key);
    });
  }, RATE_WINDOW_MS);
  if (sweepTimer.unref) sweepTimer.unref();
  const app = express();

  app.disable("x-powered-by");
  if (/^(1|true)$/i.test(process.env.TRUST_PROXY || "")) app.set("trust proxy", 1);
  const canonicalHost = (config.CANONICAL_HOST || "").trim().toLowerCase();
  if (canonicalHost) {
    app.use(function (req, res, next) {
      if (req.hostname.toLowerCase() === canonicalHost && req.protocol === "https") return next();
      return res.redirect(301, "https://" + canonicalHost + req.originalUrl);
    });
  }
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: []
      }
    },
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: false },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" }
  }));
  app.use(function (req, res, next) {
    res.setHeader("Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), " +
      "magnetometer=(), gyroscope=(), accelerometer=(), midi=(), interest-cohort=()");
    next();
  });
  app.use(compression());

  app.use("/api", function (req, res, next) {
    const origin = req.get("Origin");
    if (!origin) return next();

    let sameOrigin = false;
    try {
      const parsed = new URL(origin);
      sameOrigin = parsed.host === req.get("host") && parsed.protocol === req.protocol + ":";
    } catch (error) {
      sameOrigin = false;
    }

    if (!sameOrigin && !allowedOrigins.has(origin) && !allowedOrigins.has("*")) {
      return res.status(403).json({ ok: false, message: "This origin is not allowed." });
    }

    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Accept");
      return res.sendStatus(204);
    }
    return next();
  });

  app.use(express.json({ limit: "16kb", strict: true }));

  app.post("/api/contact", function (req, res, next) {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let limit = rateLimits.get(key);
    if (!limit || limit.resetAt <= now) {
      limit = { count: 0, resetAt: now + RATE_WINDOW_MS };
      rateLimits.set(key, limit);
    }
    if (limit.count >= RATE_LIMIT) {
      res.set("Retry-After", String(Math.ceil((limit.resetAt - now) / 1000)));
      return res.status(429).json({ ok: false, message: "Please wait before sending another message." });
    }
    limit.count++;

    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    if (readText(body.reference_code)) return res.json({ ok: true });

    const name = readText(body.name);
    const email = readText(body.email);
    const phone = readText(body.phone);
    const company = readText(body.company);
    const service = readText(body.service);
    const message = typeof body.message === "string"
      ? body.message.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/\r\n?/g, "\n").normalize("NFC").trim()
      : "";
    const errors = {};

    if (name.length < 2) errors.name = "Please enter your name using at least 2 characters.";
    else if (name.length > 80) errors.name = "Please keep your name under 80 characters.";
    if (!email && !phone) {
      errors.email = "Please provide your email or phone number so we can reach you.";
      errors.phone = "Please provide your email or phone number so we can reach you.";
    } else {
      if (email && (email.length > 254 || !EMAIL_RE.test(email))) errors.email = "Please enter a valid email address.";
      if (phone && !PHONE_RE.test(phone)) errors.phone = "Please enter a valid phone number.";
    }
    if (!company) errors.company = "Please enter your company or business name.";
    else if (company.length > 120) errors.company = "Please keep the company name under 120 characters.";
    if (!Object.prototype.hasOwnProperty.call(SERVICES, service)) errors.service = "Please select a valid service.";
    if (message.length > 2000) errors.message = "Please keep your message under 2000 characters.";

    if (Object.keys(errors).length) return res.status(422).json({ ok: false, errors: errors });
    if (!mailer) {
      return res.status(503).json({ ok: false, message: "Email delivery is not configured. Please email us directly." });
    }

    const contactLines = [];
    if (email) contactLines.push("Email: " + email);
    if (phone) contactLines.push("Phone: " + phone);

    const text = [
      name + " has booked a consultation.",
      "",
      "Name: " + name,
      contactLines.join("\n"),
      "Company: " + company,
      "Service: " + SERVICES[service],
      "",
      "Message:",
      message || "(No additional details provided.)"
    ].join("\n");

    const mailOptions = {
      from: config.MAIL_FROM,
      to: config.MAIL_TO,
      subject: name + " has booked a consultation",
      text: text
    };
    if (email) mailOptions.replyTo = { name: name, address: email };

    mailer.sendMail(mailOptions).then(function () {
      res.json({ ok: true });
    }).catch(function (error) {
      console.error("Contact email delivery failed:", error.code || error.name || "unknown error");
      res.status(502).json({ ok: false, message: "We could not deliver your message. Please email us directly." });
    });
  });

  app.use("/api", function (req, res) {
    res.status(404).json({ ok: false, message: "API endpoint not found." });
  });

  if (options.serveStatic !== false) {
    app.use(function (req, res, next) {
      const blocked = ["/server.js", "/js/server.js", "/package.json", "/package-lock.json", "/repomix-output.xml"];
      if (blocked.indexOf(req.path) !== -1 || req.path.indexOf("/node_modules/") === 0) {
        return res.sendStatus(404);
      }
      return next();
    });
    app.use(express.static(SITE_ROOT, {
      dotfiles: "deny",
      index: "index.html",
      maxAge: "1h",
      setHeaders: function (res, filePath) {
        if (/\.(?:css|js)$/.test(filePath)) {
          res.setHeader("Cache-Control", "public, max-age=3600, must-revalidate");
        } else if (/\.(?:svg|png|jpe?g|webp|avif|woff2?)$/.test(filePath)) {
          res.setHeader("Cache-Control", "public, max-age=604800, must-revalidate");
        }
      }
    }));
  }

  app.use(function (req, res) {
    if (req.path.indexOf("/api/") === 0) return res.status(404).json({ ok: false, message: "API endpoint not found." });
    if (options.serveStatic === false) return res.status(404).send("Page not found.");
    return res.status(404).sendFile(path.join(SITE_ROOT, "404.html"));
  });

  app.use(function (error, req, res, next) {
    if (res.headersSent) return next(error);
    if (req.path.indexOf("/api/") === 0) {
      console.error("Contact API request failed:", error.status || error.name || "unknown error");
      return res.status(error.status || 500).json({ ok: false, message: "The request could not be processed." });
    }
    console.error("Site request failed:", error.status || error.name || "unknown error");
    if (options.serveStatic !== false && error.status === 403) {
      return res.status(403).sendFile(path.join(SITE_ROOT, "403.html"));
    }
    if (options.serveStatic !== false) return res.status(error.status || 500).sendFile(path.join(SITE_ROOT, "500.html"));
    return res.status(error.status || 500).send("The request could not be processed.");
  });

  return app;
}

const app = createApp();

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, function () {
    console.log("HarshaForge is listening on port " + port + ".");
  });
}

module.exports = app;