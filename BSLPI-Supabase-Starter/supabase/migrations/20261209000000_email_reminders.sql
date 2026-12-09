create extension if not exists pgcrypto;

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  category text check (category is null or char_length(category) <= 80),
  remind_at timestamptz not null,
  timezone text not null default 'Asia/Manila',
  status text not null default 'scheduled'
    check (status in ('scheduled', 'processing', 'sent', 'failed')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivery_version integer not null default 1 check (delivery_version > 0),
  provider_message_id text,
  last_error text,
  check ((status = 'sent') = (sent_at is not null)),
  check ((status = 'processing') = (lease_token is not null and lease_expires_at is not null))
);

create index if not exists reminders_due_idx
  on public.reminders (remind_at)
  where status in ('scheduled', 'processing');
create index if not exists reminders_user_created_idx
  on public.reminders (user_id, created_at desc);

alter table public.reminders enable row level security;
revoke all on public.reminders from public, anon;
grant select, insert, update, delete on public.reminders to authenticated;
grant all on public.reminders to service_role;

drop policy if exists "Users can view their own reminders" on public.reminders;
create policy "Users can view their own reminders"
  on public.reminders for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own reminders" on public.reminders;
create policy "Users can create their own reminders"
  on public.reminders for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own reminders" on public.reminders;
create policy "Users can update their own reminders"
  on public.reminders for update to authenticated
  using (auth.uid() = user_id and status <> 'processing')
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own reminders" on public.reminders;
create policy "Users can delete their own reminders"
  on public.reminders for delete to authenticated
  using (auth.uid() = user_id and status <> 'processing');

create table if not exists public.reminder_delivery_attempts (
  id bigint generated always as identity primary key,
  reminder_id uuid references public.reminders(id) on delete set null,
  user_id uuid references auth.users(id) on delete cascade,
  attempt_token uuid not null unique,
  result text not null check (result in ('sent', 'failed')),
  provider_message_id text,
  error_detail text,
  attempted_at timestamptz not null default now()
);

alter table public.reminder_delivery_attempts enable row level security;
revoke all on public.reminder_delivery_attempts from public, anon, authenticated;
grant all on public.reminder_delivery_attempts to service_role;

create or replace function public.protect_reminder_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.role() = 'service_role' then
    new.updated_at := now();
    return new;
  end if;

  if auth.role() is distinct from 'authenticated' then
    raise exception 'Authenticated user required';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_timezone_names tz where tz.name = new.timezone
  ) then
    raise exception 'Invalid IANA time zone';
  end if;

  if tg_op = 'INSERT' then
    new.user_id := auth.uid();
    new.status := 'scheduled';
    new.sent_at := null;
    new.attempt_count := 0;
    new.lease_token := null;
    new.lease_expires_at := null;
    new.delivery_version := 1;
    new.provider_message_id := null;
    new.last_error := null;
    new.created_at := now();
  else
    if old.status = 'processing' then
      raise exception 'Reminder is being sent; try again shortly';
    end if;

    new.id := old.id;
    new.user_id := old.user_id;
    new.status := 'scheduled';
    new.sent_at := null;
    new.attempt_count := 0;
    new.lease_token := null;
    new.lease_expires_at := null;
    new.provider_message_id := null;
    new.last_error := null;
    new.created_at := old.created_at;
    new.delivery_version := old.delivery_version + 1;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists reminders_protect_fields on public.reminders;
create trigger reminders_protect_fields
  before insert or update on public.reminders
  for each row execute function public.protect_reminder_fields();

create or replace function public.claim_due_reminders(p_batch_size integer default 50)
returns setof public.reminders
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required';
  end if;

  return query
  with due as (
    select r.id
    from public.reminders r
    where (r.status = 'scheduled' and r.remind_at <= now())
       or (r.status = 'processing' and r.lease_expires_at <= now())
    order by r.remind_at, r.created_at
    limit least(greatest(coalesce(p_batch_size, 50), 1), 200)
    for update skip locked
  ),
  claimed as (
    update public.reminders r
    set status = 'processing',
        attempt_count = r.attempt_count + 1,
        lease_token = gen_random_uuid(),
        lease_expires_at = now() + interval '10 minutes',
        updated_at = now()
    from due
    where r.id = due.id
    returning r.*
  )
  select claimed.* from claimed;
end;
$$;

create or replace function public.finish_reminder_delivery(
  p_reminder_id uuid,
  p_lease_token uuid,
  p_provider_message_id text,
  p_error text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_result text;
  v_error text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required';
  end if;

  v_result := case when p_error is null then 'sent' else 'failed' end;
  v_error := case when p_error is null then null else left(p_error, 2000) end;

  update public.reminders r
  set status = v_result,
      sent_at = case when v_result = 'sent' then now() else null end,
      provider_message_id = case when v_result = 'sent' then p_provider_message_id else null end,
      last_error = v_error,
      lease_token = null,
      lease_expires_at = null,
      updated_at = now()
  where r.id = p_reminder_id
    and r.status = 'processing'
    and r.lease_token = p_lease_token
  returning r.user_id into v_user_id;

  if not found then
    return false;
  end if;

  insert into public.reminder_delivery_attempts (
    reminder_id, user_id, attempt_token, result, provider_message_id, error_detail
  )
  values (
    p_reminder_id, v_user_id, p_lease_token, v_result,
    case when v_result = 'sent' then p_provider_message_id else null end,
    v_error
  );

  return true;
end;
$$;

revoke all on function public.protect_reminder_fields() from public, anon, authenticated;
revoke all on function public.claim_due_reminders(integer) from public, anon, authenticated;
revoke all on function public.finish_reminder_delivery(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(integer) to service_role;
grant execute on function public.finish_reminder_delivery(uuid, uuid, text, text) to service_role;
