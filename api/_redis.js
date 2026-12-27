const url =
  process.env.KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL;

const token =
  process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN;

export async function redis(...cmd) {
  if (!url || !token) return null;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(cmd)
    });

    if (!response.ok) return null;

    const data = await response.json();

    if (data.error) return null;

    return data.result ?? null;
  } catch (error) {
    console.error("Redis error:", error.message);
    return null;
  }
}

export const today = () =>
  new Date().toISOString().slice(0, 10);

export const count = (name) =>
  Promise.all([
    redis("INCR", name),
    redis("INCR", `${name}:${today()}`)
  ]);
