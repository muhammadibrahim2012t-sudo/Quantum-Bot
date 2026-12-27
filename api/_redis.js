const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

export async function redis(...cmd) {
  if (!url) return null;
  try {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(cmd) });
    return (await r.json()).result;
  } catch { return null; }
}
export const today = () => new Date().toISOString().slice(0, 10);
export const count = (name) => Promise.all([redis("INCR", name), redis("INCR", `${name}:${today()}`)]);
