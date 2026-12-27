
import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const apiKey = process.env.XAI_API_KEY;
    const model = process.env.XAI_MODEL || "grok-4.1-fast";

    if (!apiKey) {
      return res.status(500).json({
        error: "XAI_API_KEY is missing."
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

    const timeout = setTimeout(() => {
      controller.abort();
    }, 30000);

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
            max_tokens: 1024,
            stream: false
          }),
          signal: controller.signal
        }
      );
    } finally {
      clearTimeout(timeout);
    }

    const data = await response.json().catch(() => ({}));

    const choice = data.choices?.[0];
    const message = choice?.message?.content;

    console.log("Grok diagnostic:", {
      status: response.status,
      responseModel: data.model,
      finishReason: choice?.finish_reason,
      hasToolCalls: !!choice?.message?.tool_calls,
      hasChoices: Array.isArray(data.choices),
      usage: data.usage,
      providerError: data.error?.message
    });

    if (!response.ok) {
      await count("errors");

      return res.status(502).json({
        error: data.error?.message || "Grok API request failed.",
        status: response.status,
        responseModel: data.model || model
      });
    }

    if (typeof message !== "string" || !message.trim()) {
      await count("errors");

      return res.status(502).json({
        error: "Grok returned no text.",
        finishReason: choice?.finish_reason || "unknown",
        hasToolCalls: !!choice?.message?.tool_calls,
        responseModel: data.model || model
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
        ? "Grok request timed out."
        : "Internal AI server error."
    });
  }
}
