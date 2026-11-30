const allowedOrigin = "https://codevictorini.github.io";
const encoder = new TextEncoder();
const contactRoleId = "1576978206026760332";

function jsonResponse(origin: string, status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Content-Type": "application/json",
      "Vary": "Origin",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeDiscordMarkdown(value: string): string {
  return value.replace(/[\\*_~`|>]/g, "\\$&");
}

async function hashIp(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(ip));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (request: Request): Promise<Response> => {
  const origin = request.headers.get("origin");
  if (origin !== allowedOrigin) return new Response("Forbidden", { status: 403 });

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type",
        "Vary": "Origin",
      },
    });
  }
  if (request.method !== "POST") return jsonResponse(origin, 405, { error: "Methode niet toegestaan." });

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 4096) return jsonResponse(origin, 413, { error: "Bericht is te groot." });

  const rawBody = await request.text();
  if (encoder.encode(rawBody).byteLength > 4096) {
    return jsonResponse(origin, 413, { error: "Bericht is te groot." });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch (error) {
    console.warn("Contactaanvraag bevat geen geldige JSON.", error);
    return jsonResponse(origin, 400, { error: "Ongeldige aanvraag." });
  }
  if (!isRecord(body)) return jsonResponse(origin, 400, { error: "Ongeldige aanvraag." });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const discordUsername = typeof body.discordUsername === "string" ? body.discordUsername.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const company = typeof body.company === "string" ? body.company.trim() : "";
  if (company) return jsonResponse(origin, 400, { error: "Ongeldige aanvraag." });
  if (name.length < 2 || name.length > 80 || discordUsername.length > 80 || message.length < 5 || message.length > 1500) {
    return jsonResponse(origin, 400, { error: "Controleer je naam en bericht." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const discordWebhookUrl = Deno.env.get("DISCORD_WEBHOOK_URL");
  if (!supabaseUrl || !serviceRoleKey || !discordWebhookUrl) {
    console.error("Contactfunctie mist een vereiste serverconfiguratie.");
    return jsonResponse(origin, 500, { error: "Contact is tijdelijk niet beschikbaar." });
  }
  let webhook: URL;
  try {
    webhook = new URL(discordWebhookUrl);
  } catch {
    console.error("Discord-webhookconfiguratie is geen geldige URL.");
    return jsonResponse(origin, 500, { error: "Contact is tijdelijk niet beschikbaar." });
  }
  if (webhook.protocol !== "https:" || webhook.hostname !== "discord.com" || !webhook.pathname.startsWith("/api/webhooks/")) {
    console.error("Discord-webhookconfiguratie verwijst niet naar een Discord-webhook.");
    return jsonResponse(origin, 500, { error: "Contact is tijdelijk niet beschikbaar." });
  }

  const forwardedIp = request.headers.get("cf-connecting-ip")
    || request.headers.get("x-real-ip")
    || request.headers.get("x-forwarded-for")?.split(",")[0].trim();
  if (!forwardedIp) {
    console.error("Contactaanvraag mist een netwerkidentificatie voor rate-limiting.");
    return jsonResponse(origin, 503, { error: "Contact is tijdelijk niet beschikbaar." });
  }

  let ipHash: string;
  try {
    ipHash = await hashIp(forwardedIp, serviceRoleKey);
  } catch (error) {
    console.error("Netwerkidentificatie hashen is mislukt.", error);
    return jsonResponse(origin, 500, { error: "Contact is tijdelijk niet beschikbaar." });
  }

  let rateLimitResponse: Response;
  try {
    rateLimitResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_contact_rate_limit`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_ip_hash: ipHash }),
    });
  } catch (error) {
    console.error("De Supabase rate-limit-aanvraag is mislukt.", error);
    return jsonResponse(origin, 503, { error: "Contact is tijdelijk niet beschikbaar." });
  }
  if (!rateLimitResponse.ok) {
    console.error("Supabase rate-limit-aanvraag faalde.", rateLimitResponse.status);
    return jsonResponse(origin, 503, { error: "Contact is tijdelijk niet beschikbaar." });
  }

  let rateLimitGranted: unknown;
  try {
    rateLimitGranted = await rateLimitResponse.json();
  } catch (error) {
    console.error("Supabase gaf geen geldige rate-limit-respons terug.", error);
    return jsonResponse(origin, 503, { error: "Contact is tijdelijk niet beschikbaar." });
  }
  if (rateLimitGranted === false) {
    return jsonResponse(origin, 429, { error: "Probeer het over een minuut opnieuw." });
  }
  if (rateLimitGranted !== true) {
    console.error("Supabase gaf een onverwachte rate-limit-respons terug.");
    return jsonResponse(origin, 503, { error: "Contact is tijdelijk niet beschikbaar." });
  }

  const source = typeof body.source === "string" ? body.source : "PuntKlik";
  if (source !== "PuntKlik" && source !== "Smartschool Mod" && source !== "Portfolio") {
    return jsonResponse(origin, 400, { error: "Ongeldige aanvraag." });
  }

  const isRemovalFeedback = message.startsWith("Verwijderfeedback\n");
  const embedMessage = isRemovalFeedback
    ? message.replace(/^Verwijderfeedback\s*\n/, "").trim()
    : message;
  const shouldPingContactRole = !isRemovalFeedback;
  const embedFields = [
    { name: "Afzender", value: escapeDiscordMarkdown(name).slice(0, 1024), inline: true },
    { name: "Discord", value: discordUsername ? escapeDiscordMarkdown(discordUsername).slice(0, 1024) : "Niet opgegeven", inline: true },
    { name: "Project", value: source, inline: true },
  ];

  let discordResponse: Response;
  try {
    discordResponse = await fetch(discordWebhookUrl, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(shouldPingContactRole ? { content: `<@&${contactRoleId}>` } : {}),
        embeds: [{
          author: {
            name: `VICTORINI’S WORK  /  ${source.toUpperCase()}`,
            url: "https://codevictorini.github.io/portfolio/",
            icon_url: "https://codevictorini.github.io/portfolio/assets/favicon.png",
          },
          title: isRemovalFeedback ? "Feedback na verwijderen" : "Nieuw contactbericht",
          description: escapeDiscordMarkdown(embedMessage).slice(0, 4096),
          color: 0x171717,
          fields: embedFields,
          thumbnail: { url: "https://codevictorini.github.io/portfolio/assets/favicon.png" },
          footer: { text: isRemovalFeedback ? "Bedankt om je feedback te delen" : "Contactformulier · Victorini’s Work" },
          timestamp: new Date().toISOString(),
        }],
        allowed_mentions: {
          parse: [],
          roles: shouldPingContactRole ? [contactRoleId] : [],
        },
      }),
    });
  } catch {
    console.error("Verzenden van contactbericht naar Discord is mislukt.");
    return jsonResponse(origin, 502, { error: "Je bericht kon niet worden verstuurd." });
  }
  if (!discordResponse.ok) {
    console.error("Discord weigerde het contactbericht.", discordResponse.status);
    return jsonResponse(origin, 502, { error: "Je bericht kon niet worden verstuurd." });
  }

  return jsonResponse(origin, 200, { message: "Bericht verstuurd." });
});

