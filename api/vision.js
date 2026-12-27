import { count } from "./_redis.js";

const prompts = {
  analysis: "Describe this image in detail: objects, scene, and explain any diagram. Plain text.",
  caption: "Write one short caption for this image.",
  ocr: "Copy out all text visible in this image. If there is none, say so.",
};

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const { type, image } = req.body || {};
  if (!prompts[type] || typeof image !== "string") return res.status(400).json({ error: "No image received." });

  const model = process.env.GEMINI_MODEL || "gemini-flash-latest";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompts[type] }, { inline_data: { mime_type: "image/jpeg", data: image } }] }] }),
  });
  const data = await r.json().catch(() => ({}));
  const message = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
  if (!r.ok || !message) {
    await count("errors");
    return res.status(502).json({ error: data.error?.message || "Couldn't read that image." });
  }
  await count("chats");
  res.json({ message });
}
