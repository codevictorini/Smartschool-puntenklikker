import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const extensionByOrigin: Record<string, string> = {
  "chrome-extension://ljckdkmlkanjmldpecjahangpfnpaldh": "Smartschool Mod",
  "chrome-extension://gidgeobfhgfbofcidaaolchabbibcbbj": "PuntKlik",
};

function jsonResponse(status: number, body: Record<string, unknown>, origin?: string) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (origin && extensionByOrigin[origin]) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("Origin") || "";

  if (request.method === "OPTIONS") {
    if (!extensionByOrigin[origin]) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin",
      },
    });
  }

  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed." }, origin);
  }

  const expectedExtension = extensionByOrigin[origin];
  if (!expectedExtension) {
    return jsonResponse(403, { error: "Origin not allowed." });
  }

  const contentLength = Number(request.headers.get("Content-Length") || "0");
  if (contentLength > 2048) {
    return jsonResponse(413, { error: "Request too large." }, origin);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(400, { error: "Invalid JSON." }, origin);
  }
  if (!payload || typeof payload !== "object") {
    return jsonResponse(400, { error: "Invalid request." }, origin);
  }

  const data = payload as Record<string, unknown>;
  const extension = data.extension;
  const version = data.version;
  if (
    extension !== expectedExtension ||
    typeof version !== "string" ||
    !/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:\.\d{1,4})?$/.test(version)
  ) {
    return jsonResponse(400, { error: "Invalid install details." }, origin);
  }

  const webhookUrl = Deno.env.get("DISCORD_INSTALL_WEBHOOK_URL") || "";
  let parsedWebhook: URL;
  try {
    parsedWebhook = new URL(webhookUrl);
  } catch {
    return jsonResponse(503, { error: "Install notifications are not configured." }, origin);
  }
  if (parsedWebhook.protocol !== "https:" || parsedWebhook.hostname !== "discord.com" || !parsedWebhook.pathname.startsWith("/api/webhooks/")) {
    return jsonResponse(503, { error: "Install notifications are not configured." }, origin);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const discordResponse = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        username: "Victorini • Installaties",
        embeds: [{
          title: "Nieuwe extensie-installatie",
          description: "Er is een nieuwe installatie gemeld.",
          color: 0x171717,
          fields: [
            { name: "Extensie", value: extension, inline: true },
            { name: "Versie", value: version, inline: true },
          ],
          footer: { text: "Smartschool Mod & PuntKlik • Installatiemelding" },
          timestamp: new Date().toISOString(),
        }],
        allowed_mentions: { parse: [] },
      }),
    });
    if (!discordResponse.ok) {
      return jsonResponse(502, { error: "The notification could not be delivered." }, origin);
    }
    return jsonResponse(200, { ok: true }, origin);
  } catch {
    return jsonResponse(502, { error: "The notification could not be delivered." }, origin);
  } finally {
    clearTimeout(timeout);
  }
});
