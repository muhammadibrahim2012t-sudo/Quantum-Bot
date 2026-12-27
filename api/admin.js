import { redis, today } from "./_redis.js";

export default async function handler(req, res) {
  const { ADMIN_USER, ADMIN_PASSWORD } = process.env;
  if (req.method !== "POST") return res.status(405).end();
  const tries = `fail:${String(req.headers["x-forwarded-for"] || "").split(",")[0]}`;
  if (Number(await redis("GET", tries)) >= 5) return res.status(429).json({ error: "Too many tries. Wait 15 minutes." });
  const { username, password } = req.body || {};
  if (!ADMIN_PASSWORD || username !== ADMIN_USER || password !== ADMIN_PASSWORD) {
    await redis("INCR", tries);
    await redis("EXPIRE", tries, 900);
    return res.status(401).json({ error: "Incorrect username or password." });
  }
  const d = today();
  const keys = { views: "views", viewsToday: `views:${d}`, visitors: "visitors", chats: "chats", chatsToday: `chats:${d}`, images: "images", errors: "errors" };
  const values = await redis("MGET", ...Object.values(keys));
  if (!values) return res.status(500).json({ error: "Stats database is not connected." });
  res.json(Object.fromEntries(Object.keys(keys).map((k, i) => [k, Number(values[i] || 0)])));
}
