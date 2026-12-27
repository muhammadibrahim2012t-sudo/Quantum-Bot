require("dotenv").config();
const express = require("express");
const path = require("path");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const OpenAI = require("openai");

const app = express();
const PORT = process.env.PORT || 8080;

// Static frontend files (also works when running locally).

// Serve Google sitemap for search engine indexing.
app.get("/sitemap.xml", (req, res) => {
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://quantum-bot-one.vercel.app/</loc>
  </url>
</urlset>`);
});

// Static frontend files (also works when running locally).

// Serve Google sitemap for search engine indexing.
app.get("/sitemap.xml", (req, res) => {
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://quantum-bot-one.vercel.app/</loc>
  </url>
</urlset>`);
});

// Static frontend files (also works when running locally).
app.use(express.static(__dirname));



app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.ALLOWED_ORIGIN || "*",
  methods: ["GET", "POST", "OPTIONS"]
}));
app.use(express.json({ limit: "1mb" }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please wait a minute and try again." }
});
app.use("/api/", limiter);

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (req, res) => res.status(200).send("ok"));

// Existing Quantum Bot chat endpoint.
app.post("/api/chat", async (req, res) => {
  try {
    const { provider = "Google Gemini", apiKey, messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "Messages array is required" });
    }

    // Prefer server-side keys. Client-supplied apiKey remains supported for
    // backward compatibility with the existing frontend.
    const key = process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || apiKey;
    if (!key) {
      return res.status(401).json({ error: "No API key configured on the server." });
    }

    let reply = "";
    if (provider === "Google Gemini" || provider === "Gemini") {
      const genAI = new GoogleGenerativeAI(key);
      const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
      const history = messages.slice(0, -1).map(m => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: String(m.content || "") }]
      }));
      const chat = model.startChat({ history });
      const result = await chat.sendMessage(String(messages[messages.length - 1].content || ""));
      reply = result.response.text();
    } else if (provider === "OpenAI") {
      const openai = new OpenAI({ apiKey: key });
      const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: messages.map(m => ({ role: m.role, content: m.content }))
      });
      reply = completion.choices[0].message.content || "";
    } else {
      return res.status(400).json({ error: `Provider "${provider}" is not supported.` });
    }

    return res.json({ message: reply.trim() });
  } catch (err) {
    console.error("Quantum chat error:", err);
    return res.status(500).json({ error: "The chat request failed. Please try again." });
  }
});

// Free image generation via Cloudflare FLUX.1 schnell.

// Cloudflare FLUX.1 schnell image generation
app.post(["/api/image", "/api/images/generate"], async (req, res) => {
  const prompt = typeof req.body?.prompt === "string"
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

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;

  if (!accountId || !apiToken) {
    return res.status(500).json({
      error: "Cloudflare credentials are not configured."
    });
  }

  const model = "@cf/black-forest-labs/flux-1-schnell";

  const url =
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55000);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        prompt,
        steps: 4
      }),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.success || !data.result?.image) {
      console.error("Cloudflare image error:", data.errors);

      return res.status(response.status === 429 ? 429 : 502).json({
        error: response.status === 429
          ? "Image generation limit reached. Please try again later."
          : "Cloudflare could not generate your image. Please try again."
      });
    }

    return res.json({
      image: `data:image/jpeg;base64,${data.result.image}`
    });

  } catch (err) {
    console.error("Image generation error:", err);

    return res.status(err.name === "AbortError" ? 504 : 500).json({
      error: err.name === "AbortError"
        ? "Image generation timed out."
        : "Image generation failed."
    });

  } finally {
    clearTimeout(timeout);
  }
});


// Export the Express app for Vercel serverless and keep local Node support.
module.exports = app;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Quantum Backend live on port ${PORT}`));
}
