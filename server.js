require("dotenv").config();
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const OpenAI = require("openai");

const app = express();
const PORT = process.env.PORT || 8080;

app.get("/sitemap.xml", (req, res) => {
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://quantum-bot-one.vercel.app/</loc>
  </url>
</urlset>`);
});

app.use(express.static(__dirname));
app.use(helmet({ contentSecurityPolicy: false }));

app.use(cors({
  origin: process.env.ALLOWED_ORIGIN || "*",
  methods: ["GET", "POST", "OPTIONS"]
}));

app.use(express.json({ limit: "1mb" }));

// Redis configuration
const redisUrl =
  process.env.KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL;

const redisToken =
  process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...cmd) {
  if (!redisUrl || !redisToken) return null;

  try {
    const response = await fetch(redisUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(cmd)
    });

    if (!response.ok) return null;

    const data = await response.json();
    if (data.error) return null;

    return data.result ?? null;
  } catch {
    return null;
  }
}

const utcDay = () => new Date().toISOString().slice(0, 10);

const ADMIN_COOKIE = "qb_admin_session";
const VISITOR_COOKIE = "qb_visitor";
const ADMIN_SESSION_SECONDS = 8 * 60 * 60;

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));

  return left.length === right.length &&
    crypto.timingSafeEqual(left, right);
}

function signAdminExpiry(expiry) {
  return crypto
    .createHmac("sha256", process.env.ADMIN_SESSION_SECRET || "")
    .update(String(expiry))
    .digest("hex");
}

function getCookie(req, name) {
  const raw = req.headers.cookie || "";

  for (const part of raw.split(";")) {
    const index = part.indexOf("=");

    if (index < 0) continue;

    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }

  return "";
}

function isAdmin(req) {
  const secret = process.env.ADMIN_SESSION_SECRET;

  if (
    !secret ||
    !process.env.ADMIN_USERNAME ||
    !process.env.ADMIN_PASSWORD
  ) return false;

  const token = getCookie(req, ADMIN_COOKIE);
  const dot = token.indexOf(".");

  if (dot < 1) return false;

  const expiry = token.slice(0, dot);
  const signature = token.slice(dot + 1);

  if (!/^\d+$/.test(expiry)) return false;

  if (Number(expiry) <= Math.floor(Date.now() / 1000)) {
    return false;
  }

  const expected = signAdminExpiry(expiry);

  return safeEqual(signature, expected);
}

function setCookie(res, req, name, value, maxAge, sameSite = "Lax") {
  const secure =
    process.env.NODE_ENV === "production" ||
    req.headers["x-forwarded-proto"] === "https";

  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${sameSite}`,
    `Max-Age=${maxAge}`
  ];

  if (secure) parts.push("Secure");

  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearCookie(res, req, name) {
  setCookie(res, req, name, "", 0, "Strict");
}

// Record website views
app.post("/api/analytics/view", async (req, res) => {
  if (!redisUrl || !redisToken) {
    return res.status(503).json({
      error: "Analytics storage is not configured."
    });
  }

  let visitorId = getCookie(req, VISITOR_COOKIE);

  if (!/^[a-f0-9-]{36}$/i.test(visitorId)) {
    visitorId = crypto.randomUUID();

    setCookie(
      res,
      req,
      VISITOR_COOKIE,
      visitorId,
      60 * 60 * 24 * 365,
      "Lax"
    );
  }

  const day = utcDay();

  const results = await Promise.all([
    redis("INCR", "views"),
    redis("INCR", `views:${day}`),
    redis("PFADD", "unique_visitors", visitorId)
  ]);

  if (results.some(value => value === null)) {
    return res.status(503).json({
      error: "Could not record analytics."
    });
  }

  return res.status(204).end();
});

// Admin login
app.post("/api/admin/login", async (req, res) => {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  const secret = process.env.ADMIN_SESSION_SECRET;

  if (!username || !password || !secret) {
    return res.status(503).json({
      error: "Admin login is not configured on the server."
    });
  }

  const suppliedUsername = String(req.body?.username || "");
  const suppliedPassword = String(req.body?.password || "");

  if (
    !safeEqual(suppliedUsername, username) ||
    !safeEqual(suppliedPassword, password)
  ) {
    return res.status(401).json({
      error: "Incorrect username or password."
    });
  }

  const expiry = String(
    Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS
  );

  const token = `${expiry}.${signAdminExpiry(expiry)}`;

  setCookie(
    res,
    req,
    ADMIN_COOKIE,
    token,
    ADMIN_SESSION_SECONDS,
    "Strict"
  );

  return res.json({ ok: true });
});

// Admin dashboard statistics
app.get("/api/admin/stats", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({
      error: "Administrator session required."
    });
  }

  if (!redisUrl || !redisToken) {
    return res.status(503).json({
      error: "Analytics storage is not configured."
    });
  }

  const ping = await redis("PING");

  if (ping === null) {
    return res.status(503).json({
      error: "Could not connect to Redis. Check your Redis environment variables."
    });
  }

  const day = utcDay();

  const [
    totalViews,
    aiRequests,
    uniqueVisitors,
    todayViews
  ] = await Promise.all([
    redis("GET", "views"),
    redis("GET", "chats"),
    redis("PFCOUNT", "unique_visitors"),
    redis("GET", `views:${day}`)
  ]);

  return res.json({
    totalViews: Number(totalViews) || 0,
    aiRequests: Number(aiRequests) || 0,
    uniqueVisitors: Number(uniqueVisitors) || 0,
    todayViews: Number(todayViews) || 0,
    updatedAt: new Date().toISOString()
  });
});

// Admin logout
app.post("/api/admin/logout", (req, res) => {
  clearCookie(res, req, ADMIN_COOKIE);
  return res.json({ ok: true });
});
// API rate limiting
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many requests. Please wait a minute and try again."
  }
});

app.use("/api/", limiter);

// Main website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Health check
app.get("/health", (req, res) => {
  res.status(200).send("ok");
});

// Quantum Bot chat endpoint
app.post("/api/chat", async (req, res) => {
  try {
    const {
      provider = "Google Gemini",
      apiKey,
      messages
    } = req.body || {};

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Messages array is required"
      });
    }

    const key =
      process.env.GEMINI_API_KEY ||
      process.env.OPENAI_API_KEY ||
      apiKey;

    if (!key) {
      return res.status(401).json({
        error: "No API key configured on the server."
      });
    }

    let reply = "";

    if (provider === "Google Gemini" || provider === "Gemini") {
      const genAI = new GoogleGenerativeAI(key);

      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash"
      });

      const history = messages.slice(0, -1).map(m => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: String(m.content || "") }]
      }));

      const chat = model.startChat({ history });

      const result = await chat.sendMessage(
        String(messages[messages.length - 1].content || "")
      );

      reply = result.response.text();

    } else if (provider === "OpenAI") {
      const openai = new OpenAI({ apiKey: key });

      const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: messages.map(m => ({
          role: m.role,
          content: m.content
        }))
      });

      reply = completion.choices[0].message.content || "";

    } else {
      return res.status(400).json({
        error: `Provider "${provider}" is not supported.`
      });
    }

    await Promise.all([
      redis("INCR", "chats"),
      redis("INCR", `chats:${utcDay()}`)
    ]);

    return res.json({ message: reply.trim() });

  } catch (err) {
    console.error("Quantum chat error:", err);

    return res.status(500).json({
      error: "The chat request failed. Please try again."
    });
  }
});

// Image generation
app.post(["/api/image", "/api/images/generate"], async (req, res) => {
  try {
    const prompt =
      typeof req.body?.prompt === "string"
        ? req.body.prompt.trim()
        : "";

    if (!prompt) {
      return res.status(400).json({
        error: "Please enter an image description."
      });
    }

    if (prompt.length > 1000) {
      return res.status(400).json({
        error: "Image descriptions must be 1,000 characters or fewer."
      });
    }

    const base =
      process.env.POLLINATIONS_URL ||
      "https://image.pollinations.ai/prompt";

    const params = new URLSearchParams({
      model: process.env.POLLINATIONS_MODEL || "flux",
      width: "1024",
      height: "1024",
      nologo: "true",
      seed: String(Math.floor(Math.random() * 1e9))
    });

    const url =
      `${base}/${encodeURIComponent(prompt)}?${params.toString()}`;

    const headers = {};

    if (process.env.POLLINATIONS_TOKEN) {
      headers.Authorization =
        `Bearer ${process.env.POLLINATIONS_TOKEN}`;
    }

    const controller = new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      55000
    );

    let upstream;

    try {
      upstream = await fetch(url, {
        headers,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }

    if (upstream.status === 429) {
      return res.status(429).json({
        error: "The free image service is busy. Try again shortly."
      });
    }

    if (!upstream.ok) {
      return res.status(502).json({
        error: `The image service returned an error (${upstream.status}).`
      });
    }

    const contentType =
      (upstream.headers.get("content-type") || "")
        .split(";")[0];

    if (!contentType.startsWith("image/")) {
      return res.status(502).json({
        error: "The image service did not return an image."
      });
    }

    const buffer = Buffer.from(
      await upstream.arrayBuffer()
    );

    await Promise.all([
      redis("INCR", "chats"),
      redis("INCR", `chats:${utcDay()}`)
    ]);

    return res.json({
      image: `data:${contentType};base64,${buffer.toString("base64")}`
    });

  } catch (err) {
    console.error("Quantum image generation error:", err);

    if (err && err.name === "AbortError") {
      return res.status(504).json({
        error: "Image generation took too long. Please try again."
      });
    }

    return res.status(500).json({
      error: "Image generation failed. Check your Vercel logs."
    });
  }
});

// Export app for Vercel and local Node.js
module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Quantum Backend live on port ${PORT}`);
  });
}
