-- Enable pg_cron, pg_net, and Supabase Vault if they are not already enabled.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists vault;
create extension if not exists supabase_vault with schema vault;

-- Add these two secrets in Supabase Vault before running this file:
--   bslpi_project_url: your Supabase project URL
--   bslpi_reminder_cron_secret: the same random value as REMINDER_CRON_SECRET
-- The cron secret must also be set as an Edge Function secret.

do $$
begin
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'bslpi_project_url' and decrypted_secret <> ''
  ) then
    raise exception 'Add the bslpi_project_url secret in Supabase Vault before scheduling';
  end if;
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'bslpi_reminder_cron_secret' and decrypted_secret <> ''
  ) then
    raise exception 'Add the bslpi_reminder_cron_secret secret in Supabase Vault before scheduling';
  end if;
end;
$$;

select cron.unschedule(jobid)
from cron.job
where jobname = 'bslpi-process-reminders';

select cron.schedule(
  'bslpi-process-reminders',
  '* * * * *',
  $job$
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'bslpi_project_url'
      ) || '/functions/v1/process-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-reminder-cron-secret', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'bslpi_reminder_cron_secret'
        )
      ),
      body := jsonb_build_object('scheduled_at', now()),
      timeout_milliseconds := 55000
    );
  $job$
);
