
import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const apiKey = process.env.XAI_API_KEY;
    const model = process.env.XAI_MODEL || "grok-4.7";

    if (!apiKey) {
      return res.status(500).json({
        error: "Grok API key is missing."
      });
    }

    const messages = (req.body?.messages || [])
      .slice(-15)
      .map((m) => ({
        role: ["system", "user", "assistant"].includes(m.role)
          ? m.role
          : "user",
        content: String(m.content ?? m.text ?? "").slice(0, 5000)
      }));

    if (!messages.some(m => m.role === "user")) {
      return res.status(400).json({
        error: "No message."
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);

    let response;

    try {
      response = await fetch(
        "https://api.x.ai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model,
            messages,
            max_completion_tokens: 1024,
            stream: false
          }),
          signal: controller.signal
        }
      );
    } finally {
      clearTimeout(timeout);
    }

    const data = await response.json().catch(() => ({}));

    const message =
      data.choices?.[0]?.message?.content;

    if (!response.ok || typeof message !== "string" || !message.trim()) {
      await count("errors");

      console.error("Grok API error:", {
        status: response.status,
        message: data.error?.message || "Empty response",
        model
      });

      return res.status(502).json({
        error: data.error?.message || "Grok returned an empty response."
      });
    }

    await count("chats");

    return res.json({
      message: message.trim()
    });

  } catch (error) {
    console.error("Grok server error:", error.message);

    await count("errors");

    return res.status(
      error.name === "AbortError" ? 504 : 500
    ).json({
      error: error.name === "AbortError"
        ? "Grok took too long to respond. Please try again."
        : "Internal AI server error."
    });
  }
}
