import { count } from "./_redis.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const messages = (req.body?.messages || []).slice(-20);
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: String(m.content ?? m.text ?? "").slice(0, 8000) }] }));
  if (!contents.length) return res.status(400).json({ error: "No message." });

  const model = process.env.GEMINI_MODEL || "gemini-flash-latest";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({ contents }),
  });
  const data = await r.json().catch(() => ({}));
  const message = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
  if (!r.ok || !message) {
    await count("errors");
    return res.status(502).json({ error: "AI request failed." });
  }
  await count("chats");
  res.json({ message });
}
