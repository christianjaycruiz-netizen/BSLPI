import { createClient } from "npm:@supabase/supabase-js@2";

type Reminder = {
  id: string;
  user_id: string;
  title: string;
  description: string;
  category: string | null;
  remind_at: string;
  timezone: string;
  delivery_version: number;
  lease_token: string;
};

type ResendResponse = {
  id?: string;
  message?: string;
  name?: string;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  if (leftBytes.length !== rightBytes.length) return false;
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0;
}

function serviceRoleKey(): string {
  const keyMap = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keyMap) {
    const keys = JSON.parse(keyMap) as Record<string, string>;
    if (keys.default) return keys.default;
    const firstSecretKey = Object.values(keys).find((key) => Boolean(key));
    if (firstSecretKey) return firstSecretKey;
  }
  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacyKey) return legacyKey;
  throw new Error("Supabase server secret key is unavailable");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] as string);
}

function formatScheduledTime(reminder: Reminder): string {
  const date = new Date(reminder.remind_at);
  const datePart = new Intl.DateTimeFormat("en-US", {
    timeZone: reminder.timezone,
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
  const timePart = new Intl.DateTimeFormat("en-US", {
    timeZone: reminder.timezone,
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return `${datePart} at ${timePart}`;
}

function emailMarkup(reminder: Reminder, appUrl: string, scheduled: string): { html: string; text: string } {
  const title = escapeHtml(reminder.title);
  const description = escapeHtml(reminder.description || "No additional details.");
  const formattedDescription = description.replace(/\r?\n/g, "<br>");
  const safeUrl = escapeHtml(appUrl);
  const text = [
    "BSLPI Student Productivity Dashboard",
    "",
    "Hello, Student!",
    "This is your scheduled reminder from BSLPI.",
    "",
    `Reminder: ${reminder.title}`,
    `Details: ${reminder.description || "No additional details."}`,
    `Scheduled: ${scheduled} (${reminder.timezone})`,
    "",
    "Don't forget to complete your task!",
    `Open BSLPI: ${appUrl}`,
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;padding:32px 12px;background:#f3f1fb;font-family:Arial,Helvetica,sans-serif;color:#20213a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e6e1f4;border-radius:16px;overflow:hidden">
      <tr><td style="padding:24px 28px;background:#17132d;color:#ffffff">
        <div style="font-size:12px;letter-spacing:2px;font-weight:700;color:#cbbcff">BSLPI</div>
        <div style="margin-top:5px;font-size:20px;font-weight:700">Student Productivity Dashboard</div>
      </td></tr>
      <tr><td style="padding:30px 28px">
        <p style="margin:0 0 12px;font-size:16px">Hello, Student!</p>
        <p style="margin:0 0 24px;color:#5e6076;line-height:1.6">This is your scheduled reminder from BSLPI.</p>
        <div style="padding:20px;border:1px solid #e8e2f6;border-radius:12px;background:#faf9fe">
          <div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#7652cc;font-weight:700">Reminder</div>
          <h1 style="margin:8px 0 12px;font-size:22px;line-height:1.3;color:#24213b">${title}</h1>
          <p style="margin:0;color:#55566b;line-height:1.6">${formattedDescription}</p>
          <p style="margin:18px 0 0;color:#55566b"><strong>Scheduled:</strong> ${escapeHtml(scheduled)}<br><span style="font-size:12px;color:#77788a">${escapeHtml(reminder.timezone)}</span></p>
        </div>
        ${reminder.category ? `<p style="margin:16px 0 0;color:#747286;font-size:13px"><strong>Category:</strong> ${escapeHtml(reminder.category)}</p>` : ""}
        <p style="margin:24px 0;color:#55566b;line-height:1.6">Don't forget to complete your task!</p>
        <a href="${safeUrl}" style="display:inline-block;padding:13px 20px;border-radius:9px;background:#7648ee;color:#ffffff;text-decoration:none;font-weight:700">Open BSLPI</a>
      </td></tr>
      <tr><td style="padding:17px 28px;border-top:1px solid #eeeaf6;color:#838397;font-size:12px">A friendly reminder from BSLPI. You received this because you scheduled this reminder in your account.</td></tr>
    </table>
  </body>
</html>`;
  return { html, text };
}

async function recordResult(
  supabase: ReturnType<typeof createClient>,
  reminder: Reminder,
  providerMessageId: string | null,
  error: string | null,
): Promise<void> {
  const { data, error: resultError } = await supabase.rpc("finish_reminder_delivery", {
    p_reminder_id: reminder.id,
    p_lease_token: reminder.lease_token,
    p_provider_message_id: providerMessageId,
    p_error: error,
  });
  if (resultError) throw new Error(`Could not record delivery result: ${resultError.message}`);
  if (data !== true) throw new Error("Reminder delivery lease expired before the result could be recorded");
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("REMINDER_CRON_SECRET");
  const providedSecret = request.headers.get("x-reminder-cron-secret") || "";
  if (!expectedSecret || !constantTimeEqual(providedSecret, expectedSecret)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("REMINDER_FROM_EMAIL");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const appUrl = Deno.env.get("BSLPI_APP_URL") || "https://bslpi.netlify.app";
  if (!resendApiKey || !from || !supabaseUrl) {
    console.error("Reminder email function is missing required configuration");
    return jsonResponse({ error: "Email service is not configured" }, 500);
  }
  try {
    const parsedAppUrl = new URL(appUrl);
    if (parsedAppUrl.protocol !== "https:" && parsedAppUrl.hostname !== "localhost") {
      return jsonResponse({ error: "BSLPI_APP_URL must use HTTPS" }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey(), {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: reminders, error: claimError } = await supabase
      .rpc("claim_due_reminders", { p_batch_size: 10 });
    if (claimError) {
      console.error("Could not claim due reminders:", claimError.message);
      return jsonResponse({ error: "Could not claim due reminders" }, 500);
    }

    let sent = 0;
    let failed = 0;
    for (const reminder of (reminders || []) as Reminder[]) {
      try {
        const { data: userResult, error: userError } = await supabase.auth.admin
          .getUserById(reminder.user_id);
        const recipient = userResult?.user?.email;
        if (userError || !recipient) {
          const reason = userError
            ? `Could not retrieve account email: ${userError.message}`
            : "The reminder owner has no registered email address";
          await recordResult(supabase, reminder, null, reason);
          failed += 1;
          console.error(`Reminder ${reminder.id} failed: registered email unavailable`);
          continue;
        }

        const scheduled = formatScheduledTime(reminder);
        const content = emailMarkup(reminder, parsedAppUrl.toString(), scheduled);
        const subjectTitle = reminder.title.replace(/[\r\n]+/g, " ").trim();
        const resendResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${resendApiKey}`,
            "content-type": "application/json",
            "idempotency-key": `bslpi-reminder/${reminder.id}/${reminder.delivery_version}`,
          },
          body: JSON.stringify({
            from,
            to: [recipient],
            subject: `BSLPI Reminder: ${subjectTitle}`,
            html: content.html,
            text: content.text,
            tags: [{ name: "reminder_id", value: reminder.id }],
          }),
          signal: AbortSignal.timeout(10000),
        });
        const responseText = await resendResponse.text();
        let responseData: ResendResponse = {};
        if (responseText) {
          try {
            responseData = JSON.parse(responseText) as ResendResponse;
          } catch {
            responseData = { message: responseText.slice(0, 1000) };
          }
        }

        if (!resendResponse.ok) {
          const providerError = responseData.message || responseData.name ||
            `Resend returned HTTP ${resendResponse.status}`;
          await recordResult(supabase, reminder, null, providerError);
          failed += 1;
          console.error(`Reminder ${reminder.id} failed: Resend HTTP ${resendResponse.status}`);
          continue;
        }

        await recordResult(supabase, reminder, responseData.id || null, null);
        sent += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Unexpected delivery error";
        try {
          await recordResult(supabase, reminder, null, reason);
        } catch (recordError) {
          console.error(`Could not finalize reminder ${reminder.id}:`, recordError);
        }
        failed += 1;
        console.error(`Reminder ${reminder.id} failed during processing`);
      }
    }

    return jsonResponse({ claimed: (reminders || []).length, sent, failed });
  } catch (error) {
    console.error("Reminder email function failed:", error);
    return jsonResponse({ error: "Reminder email processing failed" }, 500);
  }
});
