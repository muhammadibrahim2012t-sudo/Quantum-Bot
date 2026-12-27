import { count, redis } from "./_redis.js";

export default async function handler(req, res) {
  const { e } = req.query;
  if (req.method !== "POST" || !["views", "images"].includes(e)) return res.status(400).end();
  await count(e);
  if (req.query.new) await redis("INCR", "visitors");
  res.status(204).end();
}
