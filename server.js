"use strict";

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
const IS_PRODUCTION = process.env.NODE_ENV === "production";

// ------------------------------------------------------------
// Allowed websites and common middleware
// ------------------------------------------------------------
const allowedOrigins = [
  "https://quantum-bot-one.vercel.app",
  "https://quantum-bot-admin.vercel.app"
];

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin(origin, callback) {
    // Requests without an Origin header are usually local tools/server calls.
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error("Origin is not allowed by CORS"));
  },
  credentials: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

// Image uploads are sent as base64 data URLs to /api/vision.
app.use(express.json({ limit: "5mb" }));
app.use(express.static(__dirname, { dotfiles: "ignore" }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please wait a minute and try again." }
});
app.use("/api/", apiLimiter);

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please wait 15 minutes." }
});

// ------------------------------------------------------------
// Redis REST connection (Upstash / Vercel KV)
// Environment variables:
// KV_REST_API_URL + KV_REST_API_TOKEN
// or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// ------------------------------------------------------------
const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...command) {
  if (!redisUrl || !redisToken) return null;

  try {
    const response = await fetch(redisUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command)
    });

    if (!response.ok) return null;
    const payload = await response.json();
    if (payload.error) return null;
    return payload.result ?? null;
  } catch (error) {
    console.error("Redis request failed:", error.message);
    return null;
  }
}

const utcDay = () => new Date().toISOString().slice(0, 10);

async function recordAiRequest() {
  // The dashboard reads "chats" as its AI Requests metric.
  await Promise.all([
    redis("INCR", "chats"),
    redis("INCR", `chats:${utcDay()}`)
  ]);
}

// ------------------------------------------------------------
// Admin authentication helpers
// Environment variables required:
// ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_SESSION_SECRET
// ------------------------------------------------------------
const ADMIN_COOKIE = "qb_admin_session";
const VISITOR_COOKIE = "qb_visitor";
const ADMIN_SESSION_SECONDS = 8 * 60 * 60;
// ------------------------------------------------------------
// Cookie helpers
// ------------------------------------------------------------
function setCookie(res, name, value, maxAge, sameSite = "Lax") {
  const options = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    `SameSite=${sameSite}`
  ];

  if (IS_PRODUCTION) {
    options.push("Secure");
  }

  res.append("Set-Cookie", options.join("; "));
}

function clearCookie(res, name, sameSite = "Lax") {
  const options = [
    `${name}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
    `SameSite=${sameSite}`
  ];

  if (IS_PRODUCTION) {
    options.push("Secure");
  }

  res.append("Set-Cookie", options.join("; "));
}

function getCookie(req, cookieName) {
  const cookieHeader = req.headers.cookie || "";

  for (const item of cookieHeader.split(";")) {
    const separator = item.indexOf("=");
    if (separator === -1) continue;

    const name = item.slice(0, separator).trim();
    const value = item.slice(separator + 1).trim();

    if (name === cookieName) {
      try {
        return decodeURIComponent(value);
      } catch {
        return null;
      }
    }
  }

  return null;
}

// ------------------------------------------------------------
// Constant-time comparison
// ------------------------------------------------------------
function safeEqual(valueA, valueB) {
  if (typeof valueA !== "string" || typeof valueB !== "string") {
    return false;
  }

  const bufferA = Buffer.from(valueA);
  const bufferB = Buffer.from(valueB);

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufferA, bufferB);
}

// ------------------------------------------------------------
// Admin session creation and verification
// ------------------------------------------------------------
function createAdminToken() {
  const secret = process.env.ADMIN_SESSION_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("ADMIN_SESSION_SECRET must be at least 32 characters.");
  }

  const expiresAt = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECONDS;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(String(expiresAt))
    .digest("hex");

  return `${expiresAt}.${signature}`;
}

function verifyAdminToken(token) {
  const secret = process.env.ADMIN_SESSION_SECRET;

  if (!secret || secret.length < 32 || !token) {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [expiresAt, suppliedSignature] = parts;
  const expiry = Number(expiresAt);

  if (!Number.isSafeInteger(expiry)) return false;
  if (expiry <= Math.floor(Date.now() / 1000)) return false;

  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(String(expiry))
    .digest("hex");

  return safeEqual(suppliedSignature, expectedSignature);
}

function requireAdmin(req, res, next) {
  const token = getCookie(req, ADMIN_COOKIE);

  if (!verifyAdminToken(token)) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized. Please log in again."
    });
  }

  next();
}
// ------------------------------------------------------------
// Main website routes
// ------------------------------------------------------------
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/sitemap.xml", (req, res) => {
  res.type("application/xml");
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://quantum-bot-one.vercel.app/</loc>
  </url>
</urlset>`);
});

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "Quantum Bot",
    timestamp: new Date().toISOString()
  });
});

// ------------------------------------------------------------
// Visitor analytics
// ------------------------------------------------------------
app.post("/api/analytics/view", async (req, res) => {
  try {
    let visitorId = getCookie(req, VISITOR_COOKIE);

    if (!visitorId) {
      visitorId = crypto.randomUUID();

      setCookie(
        res,
        VISITOR_COOKIE,
        visitorId,
        60 * 60 * 24 * 365,
        "Lax"
      );

      await redis("PFADD", "unique_visitors", visitorId);
    }

    await Promise.all([
      redis("INCR", "views"),
      redis("INCR", `views:${utcDay()}`)
    ]);

    res.json({ success: true });
  } catch (error) {
    console.error("Analytics error:", error.message);
    res.status(500).json({ success: false });
  }
});

// ------------------------------------------------------------
// Admin login
// ------------------------------------------------------------
app.post("/api/admin/login", adminLoginLimiter, (req, res) => {
  try {
    const { username, password } = req.body || {};

    const correctUsername = process.env.ADMIN_USERNAME;
    const correctPassword = process.env.ADMIN_PASSWORD;

    if (!correctUsername || !correctPassword) {
      return res.status(500).json({
        success: false,
        error: "Admin login is not configured on the server."
      });
    }

    if (
      !safeEqual(String(username || ""), correctUsername) ||
      !safeEqual(String(password || ""), correctPassword)
    ) {
      return res.status(401).json({
        success: false,
        error: "Incorrect username or password."
      });
    }

    const token = createAdminToken();

    // Separate Vercel domains require SameSite=None and Secure.
    setCookie(
      res,
      ADMIN_COOKIE,
      token,
      ADMIN_SESSION_SECONDS,
      "None"
    );

    res.json({
      success: true,
      message: "Admin login successful."
    });
  } catch (error) {
    console.error("Admin login error:", error.message);
    res.status(500).json({
      success: false,
      error: "Unable to complete admin login."
    });
  }
});

// ------------------------------------------------------------
// Admin logout
// ------------------------------------------------------------
app.post("/api/admin/logout", (req, res) => {
  clearCookie(res, ADMIN_COOKIE, "None");

  res.json({
    success: true,
    message: "Logged out successfully."
  });
});
// ------------------------------------------------------------
// Admin dashboard statistics
// ------------------------------------------------------------
app.get("/api/admin/stats", requireAdmin, async (req, res) => {
  try {
    const today = utcDay();

    const [views, chats, visitors, todayViews, todayChats] =
      await Promise.all([
        redis("GET", "views"),
        redis("GET", "chats"),
        redis("PFCOUNT", "unique_visitors"),
        redis("GET", `views:${today}`),
        redis("GET", `chats:${today}`)
      ]);

    res.json({
      success: true,
      stats: {
        totalViews: Number(views || 0),
        totalAiRequests: Number(chats || 0),
        uniqueVisitors: Number(visitors || 0),
        todayViews: Number(todayViews || 0),
        todayAiRequests: Number(todayChats || 0)
      }
    });
  } catch (error) {
    console.error("Admin stats error:", error.message);
    res.status(500).json({
      success: false,
      error: "Unable to load dashboard statistics."
    });
  }
});

// ------------------------------------------------------------
// AI chat endpoint
// Uses server-side API keys only.
// Supported providers: Gemini and OpenAI.
// ------------------------------------------------------------
app.post("/api/chat", async (req, res) => {
  try {
    const { messages, provider } = req.body || {};

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        success: false,
        error: "Please provide a message."
      });
    }

    const cleanMessages = messages
      .filter(message =>
        message &&
        ["user", "assistant", "system"].includes(message.role) &&
        typeof message.content === "string" &&
        message.content.trim()
      )
      .map(message => ({
        role: message.role,
        content: message.content.trim()
      }));

    if (cleanMessages.length === 0) {
      return res.status(400).json({
        success: false,
        error: "No valid messages were provided."
      });
    }

    const selectedProvider = String(provider || "Gemini").toLowerCase();

    let answer = "";

    // ---------------- Gemini ----------------
    if (
      selectedProvider === "gemini" ||
      selectedProvider === "google" ||
      selectedProvider === "google gemini"
    ) {
      const apiKey = process.env.GEMINI_API_KEY;

      if (!apiKey) {
        return res.status(500).json({
          success: false,
          error: "Gemini API key is not configured on the server."
        });
      }

      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash"
      });

      const systemMessage = cleanMessages.find(
        message => message.role === "system"
      );

      const conversation = cleanMessages
        .filter(message => message.role !== "system")
        .map(message => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }]
        }));

      const prompt = [
        systemMessage ? systemMessage.content : "",
        ...conversation.map(message => message.parts[0].text)
      ].filter(Boolean).join("\n\n");

      const result = await model.generateContent(prompt);
      answer = result.response.text();
    }

    // ---------------- OpenAI ----------------
    else if (
      selectedProvider === "openai" ||
      selectedProvider === "chatgpt"
    ) {
      const apiKey = process.env.OPENAI_API_KEY;

      if (!apiKey) {
        return res.status(500).json({
          success: false,
          error: "OpenAI API key is not configured on the server."
        });
      }

      const openai = new OpenAI({ apiKey });

      const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: cleanMessages.map(message => ({
          role: message.role,
          content: message.content
        }))
      });

      answer =
        completion.choices?.[0]?.message?.content || "";
    }

    // ---------------- Invalid provider ----------------
    else {
      return res.status(400).json({
        success: false,
        error: "Unsupported AI provider."
      });
    }

    if (!answer) {
      return res.status(502).json({
        success: false,
        error: "The AI provider returned an empty response."
      });
    }

    await recordAiRequest();

    res.json({
      success: true,
      response: answer
    });

  } catch (error) {
    console.error("Chat API error:", error.message);

    res.status(500).json({
      success: false,
      error: "The AI request failed. Please try again."
    });
  }
});
// ------------------------------------------------------------
// AI image generation
// Uses Pollinations.
// Environment variables:
// POLLINATIONS_URL (optional)
// POLLINATIONS_MODEL (optional)
// POLLINATIONS_TOKEN (optional)
// ------------------------------------------------------------
app.post("/api/images/generate", async (req, res) => {
  try {
    const { prompt } = req.body || {};

    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({
        success: false,
        error: "Please enter an image prompt."
      });
    }

    if (prompt.length > 1000) {
      return res.status(400).json({
        success: false,
        error: "The image prompt is too long."
      });
    }

    const baseUrl = (
      process.env.POLLINATIONS_URL ||
      "https://image.pollinations.ai/prompt"
    ).replace(/\/+$/, "");

    const model = process.env.POLLINATIONS_MODEL || "flux";
    const imageUrl = new URL(
      `${baseUrl}/${encodeURIComponent(prompt.trim())}`
    );

    imageUrl.searchParams.set("width", "1024");
    imageUrl.searchParams.set("height", "1024");
    imageUrl.searchParams.set("model", model);
    imageUrl.searchParams.set("nologo", "true");

    const headers = {};

    if (process.env.POLLINATIONS_TOKEN) {
      headers.Authorization = `Bearer ${process.env.POLLINATIONS_TOKEN}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 55000);

    let imageResponse;

    try {
      imageResponse = await fetch(imageUrl, {
        method: "GET",
        headers,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!imageResponse.ok) {
      throw new Error(`Image provider returned ${imageResponse.status}`);
    }

    const contentType = imageResponse.headers.get("content-type") || "";

    if (!contentType.startsWith("image/")) {
      throw new Error("The image provider did not return an image.");
    }

    const imageBuffer = Buffer.from(
      await imageResponse.arrayBuffer()
    );

    if (!imageBuffer.length || imageBuffer.length > 10 * 1024 * 1024) {
      throw new Error("The generated image is empty or too large.");
    }

    await recordAiRequest();

    res.json({
      success: true,
      image: `data:${contentType};base64,${imageBuffer.toString("base64")}`
    });

  } catch (error) {
    console.error("Image generation error:", error.message);

    res.status(500).json({
      success: false,
      error: error.name === "AbortError"
        ? "Image generation timed out. Please try again."
        : "Image generation failed. Please try again."
    });
  }
});

// ------------------------------------------------------------
// Not found handler
// ------------------------------------------------------------
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: "Route not found."
  });
});

// ------------------------------------------------------------
// Final error handler
// ------------------------------------------------------------
app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    success: false,
    error: "An unexpected server error occurred."
  });
});

// ------------------------------------------------------------
// Export Express app for Vercel
// Also supports local testing.
// ------------------------------------------------------------
module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Quantum Bot running on port ${PORT}`);
  });
}