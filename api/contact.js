const nodemailer = require("nodemailer");

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PHONE_RE = /^[0-9+()\-\s]{7,20}$/;
const SERVICES = {
  "automating-processes": "Automating processes",
  "inventory-billing": "Inventory and billing management",
  "custom-software": "Custom software systems",
  websites: "Websites"
};

function readText(value) {
  return typeof value === "string"
    ? value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").normalize("NFC").replace(/\s+/g, " ").trim()
    : "";
}

module.exports = async function handler(req, res) {
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",").map(function (o) { return o.trim(); }).filter(Boolean);
  const origin = req.headers.origin;
  if (origin && (allowedOrigins.includes(origin) || allowedOrigins.includes("*"))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, message: "Method not allowed." });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (readText(body.reference_code)) return res.status(200).json({ ok: true });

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

  const port = Number(process.env.SMTP_PORT);
  const secure = process.env.SMTP_SECURE
    ? String(process.env.SMTP_SECURE).toLowerCase() === "true"
    : port === 465;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: port,
    secure: secure,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });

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

  try {
    await transporter.sendMail({
      from: process.env.MAIL_FROM,
      to: process.env.MAIL_TO,
      replyTo: email ? { name: name, address: email } : undefined,
      subject: name + " has booked a consultation",
      text: text
    });
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Contact email delivery failed:", error.code || error.message);
    return res.status(502).json({ ok: false, message: "We could not deliver your message. Please email us directly." });
  }
};