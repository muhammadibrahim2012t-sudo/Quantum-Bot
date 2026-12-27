
import { count } from "./_redis.js";

const prompts = {
  analysis: "Describe this image in detail. Explain objects, scenes and diagrams.",
  caption: "Write one short caption for this image.",
  ocr: "Extract all visible text from this image."
};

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

    const { type, image } = req.body || {};

    if (!prompts[type] || typeof image !== "string" || !image) {
      return res.status(400).json({
        error: "No valid image received."
      });
    }

    const imageUrl = image.startsWith("data:")
      ? image
      : `data:image/jpeg;base64,${image}`;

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
            max_completion_tokens: 700,
            messages: [{
              role: "user",
              content: [
                {
                  type: "text",
                  text: prompts[type]
                },
                {
                  type: "image_url",
                  image_url: {
                    url: imageUrl
                  }
                }
              ]
            }]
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

      console.error("Grok vision error:", {
        status: response.status,
        message: data.error?.message || "Empty response"
      });

      return res.status(502).json({
        error: data.error?.message || "Image analysis failed."
      });
    }

    await count("chats");

    return res.json({
      message: message.trim()
    });

  } catch (error) {
    console.error("Grok vision server error:", error.message);

    await count("errors");

    return res.status(
      error.name === "AbortError" ? 504 : 500
    ).json({
      error: error.name === "AbortError"
        ? "Image analysis timed out."
        : "Image analysis failed."
    });
  }
}
