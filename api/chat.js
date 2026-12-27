
import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const apiKeys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2
    ].filter(Boolean);

    if (apiKeys.length === 0) {
      return res.status(500).json({
        error: "No Gemini API keys configured."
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
      return res.status(400).json({
        error: "No message."
      });
    }

    const model =
      process.env.GEMINI_MODEL || "gemini-flash-latest";

    let lastError = "All Gemini API keys failed.";

    for (const apiKey of apiKeys) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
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

          if (response.ok && message?.trim()) {
            await count("chats");
            return res.json({
              message: message.trim()
            });
          }

          lastError =
            data.error?.message || "Gemini returned an empty response.";

          console.error("Gemini request failed:", {
            status: response.status,
            model
          });

          // Retry only temporary server overloads.
          if (
            response.status !== 429 &&
            response.status < 500
          ) {
            break;
          }

          if (attempt === 0) {
            await new Promise(resolve =>
              setTimeout(resolve, 1000)
            );
          }
        } catch (error) {
          lastError = error.message;
          break;
        }
      }
    }

    await count("errors");

    return res.status(502).json({
      error: lastError
    });

  } catch (error) {
    console.error("Chat endpoint error:", error.message);

    await count("errors");

    return res.status(500).json({
      error: "Internal AI server error."
    });
  }
}
