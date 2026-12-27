
import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const apiKeys = [
  process.env.GEMINI_API_KEY,
  process.env.GEMINI_API_KEY_2
].filter(Boolean);

    if (!apiKey) {
      console.error("GEMINI_API_KEY is missing.");
      return res.status(500).json({
        error: "Gemini API key is not configured on the server."
      });
    }

    const messages = (req.body?.messages || []).slice(-20);

    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "user" ? "user" : "model",
        parts: [{
          text: String(m.content ?? m.text ?? "").slice(0, 8000)
        }]
      }));

    if (!contents.length) {
      return res.status(400).json({ error: "No message." });
    }

    const model =
      process.env.GEMINI_MODEL || "gemini-flash-latest";

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({ contents })
      }
    );

    const data = await response.json().catch(() => ({}));

    const message = data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || "")
      .join("");

    if (!response.ok || !message) {
      await count("errors");

      console.error("Gemini API error:", {
        status: response.status,
        message: data.error?.message || "Empty response",
        model
      });

      return res.status(502).json({
        error: data.error?.message ||
          "Gemini returned an empty response."
      });
    }

    await count("chats");

    return res.json({ message });

  } catch (error) {
    console.error("Chat endpoint error:", error.message);

    await count("errors");

    return res.status(500).json({
      error: "Internal AI server error."
    });
  }
}
