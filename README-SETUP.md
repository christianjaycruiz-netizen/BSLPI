# BSLPI Supabase integration starter

This version adds public Google sign-in and cloud synchronization for the existing BSLPI dashboard state. Notes, tasks, categories, goals, checklist, events, archives, bin and appearance settings are saved per authenticated user in Supabase. Scheduled email reminders use a separate RLS-protected table and a server-side Edge Function/Cron job.

## Step 1 — Create a Supabase project
1. Visit https://supabase.com/ and create a free project.
2. Save the database password somewhere safe.
3. Open Project Settings → API (or Data API / API Keys, depending on dashboard layout). Copy the Project URL and the `anon` / publishable key. Never use the `service_role` / secret key in browser code.

## Step 2 — Create the table and security policies
1. Open SQL Editor in your Supabase project.
2. Paste all of `supabase-setup.sql` and run it.
3. This creates one private workspace row per user and enables Row Level Security.

## Step 3 — Enable Google login
1. In Supabase Dashboard, open Authentication → Providers → Google and enable it.
2. Create OAuth credentials in Google Cloud Console: https://console.cloud.google.com/
3. In Google OAuth client settings, add the Supabase callback URL shown in Supabase's Google provider setup as an Authorized redirect URI.
4. Paste the Google Client ID and Client Secret into the Supabase Google provider settings (not into this website).
5. In Supabase Authentication → URL Configuration, add your local development URL (for example `http://localhost:5500`) and your eventual deployed site URL to the allowed redirect URLs.
6. For production, use HTTPS.

## Step 4 — Add your public Supabase browser credentials
Open `supabase-config.js` and replace the placeholders with your Supabase Project URL and anon/publishable key. These are intended for browser use; database safety comes from RLS. Do not paste any service-role key here.

## Step 5 — Run locally
Use VS Code and the Live Server extension, or run a local static server. Do not open `index.html` as a `file://` URL because OAuth redirects require an HTTP origin.

## Step 6 — Test two accounts
1. Sign in with Google account A and create a note.
2. Sign out. Sign in with Google account B. Confirm A's note is not visible.
3. Sign back in as A from another device/browser and confirm the note is retrieved from Supabase.

## Step 7 — Install the email reminder database migration
1. In Supabase Dashboard → SQL Editor, run `supabase/migrations/20261209000000_email_reminders.sql`.
2. The migration is safe to run again. It creates a separate reminders table and does not rewrite `user_workspace` or delete existing reminder data.
3. Each user's old JSON reminders remain visible in the dashboard as existing/local reminders. They are not silently converted because the old `when` value is localized text without a dependable timezone. Recreate an old reminder with a date and time to enable email delivery.

## Step 8 — Set up Resend
1. Create a Resend account at https://resend.com/ and add a domain or subdomain that you own. Resend's [current verified-domain guide](https://resend.com/docs/dashboard/domains/introduction) says normal email sending requires at least one verified sending domain; a Netlify site URL is not an email-sending domain.
2. A subdomain such as `notifications.example.com` is recommended. Add the exact DNS records Resend displays at your DNS provider, then wait for Resend to show the domain as verified.
3. Choose a sender address on that verified domain, such as `reminders@notifications.example.com`. You do not need to create a mailbox just to send, but replies will need a configured address if you later add reply handling.
4. Create a Resend API key with permission to send email. Keep it private; do not put it in this folder, Netlify, HTML, or browser JavaScript.

## Step 9 — Configure and deploy the Supabase Edge Function
On Kali Linux, install the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) using its current Linux installation instructions, then run these commands from this project directory:

```bash
supabase login
supabase link --project-ref fhbtepeiangfqinxzpjc
supabase functions deploy process-reminders
```

In Supabase Dashboard → Edge Functions → Secrets, add these values:

- `RESEND_API_KEY`: the private key from Resend.
- `REMINDER_CRON_SECRET`: a long random value used only between Supabase Cron and the function. Generate one locally with `openssl rand -hex 32`; use the same value in Vault in the next step.
- `REMINDER_FROM_EMAIL`: for example `BSLPI Reminders <reminders@notifications.example.com>`, using your verified domain.
- `BSLPI_APP_URL`: `https://bslpi.netlify.app` (change it if your deployed BSLPI URL is different).

Supabase supplies the function's project URL and server key in the Edge Function runtime. Do not copy a service-role/secret key into frontend files or Netlify. The function verifies the separate cron secret and uses the server key only inside the Edge Function.

## Step 10 — Enable the once-per-minute schedule
1. In Supabase Dashboard → Vault, create two secrets:
   - Name `bslpi_project_url`, value your project URL from `supabase-config.js`.
   - Name `bslpi_reminder_cron_secret`, value the same random string you set as `REMINDER_CRON_SECRET`.
2. Open `supabase/schedule-reminders.sql` in VS Code and run its contents in Supabase SQL Editor. It enables `pg_cron`, `pg_net`, and Vault if needed and installs/replaces a once-per-minute job.
3. Confirm the job exists by running:

```sql
select jobname, schedule, active
from cron.job
where jobname = 'bslpi-process-reminders';
```

Cron runs on Supabase servers, so reminders are processed while the user is offline, logged out, or has their device turned off. The site does not use a browser timer to send email.
Each function run claims up to 10 due reminders; a larger simultaneous backlog continues on following minute runs.

## Step 11 — Test an email reminder
1. Confirm the Resend domain is verified, all four Edge Function secrets are set, and the Cron job exists.
2. Open BSLPI, sign in, and create a reminder a few minutes in the future. Enter a title, optional details/category, date, and time.
3. Close the site or turn off the device. Wait for the scheduled time and allow up to about one minute for the Cron interval.
4. Reopen BSLPI. `Sent` means Resend accepted the email request; it does not guarantee that the recipient's mailbox placed it in the inbox. `Failed` displays the provider/function error so it is not shown as a successful send.
5. Also test editing, deleting, and a past-due reminder. Editing resets it to `Scheduled`; deleting removes it; overdue reminders are eligible on the next Cron run.

Resend idempotency keys protect a retry of the same reminder revision from duplicate sends for 24 hours. Database row locking prevents concurrent Cron runs from claiming the same reminder. As with all email providers, a remote provider and your database cannot form a perfect exactly-once transaction if a provider response is lost beyond its idempotency window.

## Step 12 — Deploy the updated frontend to Netlify
Deploy this folder using your existing Netlify workflow. Keep only the existing public Supabase URL and publishable/anon key in `supabase-config.js`; never put Resend or service-role credentials in Netlify public environment variables. Make sure the production site URL is allowed in Supabase Authentication → URL Configuration and matches `BSLPI_APP_URL`.

## Current implementation note — file attachments
The existing frontend stores attachments as base64 data URLs inside note objects. This starter preserves that behavior, so attachments currently count against the database JSON size and are not yet using Supabase Storage. Before a public launch, the attachment flow should be migrated to a private Supabase Storage bucket with per-user paths and storage RLS policies. The custom background image is also currently stored in the workspace JSON.

## Important limits and production readiness
- A free plan is suitable for development and a controlled pilot, not a guarantee that 500 concurrent users or unlimited uploads will fit free quotas. Check current Supabase quotas and usage before launch.
- This starter synchronizes a user's entire dashboard state as one JSON document. It is a first integration step; for high concurrency and scale, normalize records into separate tables and use conflict-aware updates.
- Add email verification, abuse protection, backups, privacy policy, terms, data deletion/export and monitoring before opening registration widely.
- Do not advertise the system as production-ready or promise unlimited storage.
