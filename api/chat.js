
import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    const model = process.env.DEEPSEEK_MODEL || "deepseek-flash";

    if (!apiKey) {
      return res.status(500).json({
        error: "DEEPSEEK_API_KEY is missing."
      });
    }

    const messages = (req.body?.messages || [])
      .slice(-15)
      .filter(m =>
        ["system", "user", "assistant"].includes(m.role)
      )
      .map(m => ({
        role: m.role,
        content: String(m.content ?? m.text ?? "")
          .slice(0, 5000)
      }));

    if (!messages.some(m => m.role === "user")) {
      return res.status(400).json({
        error: "No valid user message."
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    let response;

    try {
      response = await fetch(
        "https://api.deepseek.com/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: 1024,
            thinking: { type: "disabled" },
            stream: false
          }),
          signal: controller.signal
        }
      );
    } finally {
      clearTimeout(timeout);
    }

    const data = await response.json().catch(() => ({}));
    const message = data.choices?.[0]?.message?.content;

    if (!response.ok) {
      await count("errors");

      console.error("DeepSeek API error:", {
        status: response.status,
        error: data.error?.message
      });

      return res.status(502).json({
        error: data.error?.message || "DeepSeek API request failed.",
        status: response.status
      });
    }

    if (typeof message !== "string" || !message.trim()) {
      await count("errors");

      return res.status(502).json({
        error: "DeepSeek returned no text."
      });
    }

    await count("chats");

    return res.json({
      message: message.trim()
    });

  } catch (error) {
    console.error("DeepSeek server error:", error.message);

    await count("errors");

    return res.status(
      error.name === "AbortError" ? 504 : 500
    ).json({
      error: error.name === "AbortError"
        ? "DeepSeek request timed out."
        : "Internal AI server error."
    });
  }
}
