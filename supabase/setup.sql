-- Teacher Sha Speaking Club: full database setup for a NEW Supabase project.
-- Paste into Supabase Dashboard > SQL Editor and run once. Generated from drizzle/migrations (0000-0004).

-- ===== drizzle/migrations/0000_migration.sql =====


create type public.app_role as enum ('admin');
create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;
create policy "own roles" on public.user_roles for select to authenticated using (user_id = auth.uid());

create table public.students (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null unique,
  whatsapp text,
  whatsapp_consent boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.class_sessions (
  id uuid primary key default gen_random_uuid(),
  class_date date not null unique,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null default 'Asia/Kuala_Lumpur',
  capacity int not null default 10,
  calendar_event_id text,
  meet_link text,
  event_status text not null default 'pending',
  event_error text,
  created_at timestamptz not null default now()
);
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  student_id uuid not null references public.students(id),
  start_date date not null,
  price numeric(10,2) not null default 49,
  payment_status text not null default 'pending',
  status text not null default 'held',
  hold_expires_at timestamptz,
  payment_link text,
  resolution_note text,
  calendar_status text not null default 'pending',
  calendar_error text,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create index on public.bookings(status);
create table public.booking_classes (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  class_id uuid not null references public.class_sessions(id),
  position int not null,
  attendee_added boolean not null default false,
  primary key (booking_id, class_id)
);
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  booking_reference text,
  amount numeric(10,2),
  subtotal numeric(10,2),
  currency text,
  status text,
  is_paid boolean not null default false,
  verification_result text,
  verified_at timestamptz,
  resolution_status text not null default 'none',
  audit jsonb,
  processed_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  student_id uuid references public.students(id),
  booking_id uuid references public.bookings(id),
  type text not null,
  class_date date,
  scheduled_for timestamptz,
  sent_at timestamptz,
  whatsapp_number text,
  status text not null default 'scheduled',
  provider_message_id text,
  error text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  unique (type, booking_id, class_date)
);
create unique index notif_provider_id on public.notifications(provider_message_id) where provider_message_id is not null;
create table public.email_logs (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references public.bookings(id),
  recipient text not null,
  email_type text not null,
  status text not null default 'pending',
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (booking_id, email_type)
);
create table public.webhook_logs (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'bcl',
  event_type text,
  order_number text,
  booking_reference text,
  status text not null default 'received',
  error text,
  payload jsonb,
  created_at timestamptz not null default now()
);
create table public.whatsapp_webhook_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id text not null unique,
  event text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_error text,
  attempts int not null default 0
);

do $$ declare t text; begin
  foreach t in array array['students','class_sessions','bookings','booking_classes','payments','notifications','email_logs','webhook_logs','whatsapp_webhook_events'] loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "admin all" on public.%I for all to authenticated using (public.has_role(auth.uid(), ''admin'')) with check (public.has_role(auth.uid(), ''admin''))', t);
  end loop;
end $$;

-- seats taken = confirmed + unexpired holds (excluding a given booking)
create or replace function public.seats_taken(_class_id uuid, _exclude uuid default null)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from booking_classes bc join bookings b on b.id = bc.booking_id
  where bc.class_id = _class_id and b.id is distinct from _exclude
    and (b.status = 'confirmed' or (b.status = 'held' and b.hold_expires_at > now()))
$$;

create or replace function public.ensure_session(_d date)
returns uuid language plpgsql security definer set search_path = public as $$
declare _id uuid; begin
  insert into class_sessions(class_date, starts_at, ends_at)
  values (_d, (_d + time '20:00') at time zone 'Asia/Kuala_Lumpur', (_d + time '21:00') at time zone 'Asia/Kuala_Lumpur')
  on conflict (class_date) do nothing;
  select id into _id from class_sessions where class_date = _d;
  return _id;
end $$;

create or replace function public.create_booking(_ref text, _name text, _email text, _whatsapp text, _consent boolean, _start date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare _sid uuid; _bid uuid; _ids uuid[] := '{}'; _cid uuid; i int; _full date[] := '{}';
begin
  if extract(isodow from _start) <> 2 then raise exception 'NOT_TUESDAY'; end if;
  insert into students(name, email, whatsapp, whatsapp_consent)
  values (_name, lower(_email), _whatsapp, _consent)
  on conflict (email) do update set name = excluded.name, whatsapp = excluded.whatsapp,
    whatsapp_consent = excluded.whatsapp_consent, active = true
  returning id into _sid;
  for i in 0..3 loop _ids := _ids || public.ensure_session(_start + i*7); end loop;
  perform 1 from class_sessions where id = any(_ids) order by class_date for update;
  for i in 1..4 loop
    if public.seats_taken(_ids[i]) >= (select capacity from class_sessions where id = _ids[i]) then
      _full := _full || (_start + (i-1)*7);
    end if;
  end loop;
  if array_length(_full,1) > 0 then
    return jsonb_build_object('ok', false, 'error', 'FULL', 'full_dates', to_jsonb(_full));
  end if;
  insert into bookings(reference, student_id, start_date, hold_expires_at)
  values (_ref, _sid, _start, now() + interval '20 minutes') returning id into _bid;
  for i in 1..4 loop insert into booking_classes(booking_id, class_id, position) values (_bid, _ids[i], i); end loop;
  return jsonb_build_object('ok', true, 'booking_id', _bid);
end $$;

-- Called after a payment is verified. Idempotent. All-or-nothing.
create or replace function public.confirm_booking(_bid uuid)
returns text language plpgsql security definer set search_path = public as $$
declare b bookings; r record;
begin
  select * into b from bookings where id = _bid for update;
  if b.status = 'confirmed' then return 'already_confirmed'; end if;
  if b.status = 'cancelled' then
    update bookings set payment_status='paid', resolution_note='Paid after cancellation' where id=_bid;
    return 'needs_resolution';
  end if;
  perform 1 from class_sessions cs join booking_classes bc on bc.class_id = cs.id
    where bc.booking_id = _bid order by cs.class_date for update of cs;
  for r in select cs.id, cs.capacity, cs.class_date from booking_classes bc join class_sessions cs on cs.id = bc.class_id where bc.booking_id = _bid loop
    if public.seats_taken(r.id, _bid) >= r.capacity then
      update bookings set payment_status='paid', status='needs_resolution',
        resolution_note = 'Paid but class on ' || r.class_date || ' is full' where id=_bid;
      return 'needs_resolution';
    end if;
  end loop;
  update bookings set status='confirmed', payment_status='paid', confirmed_at=now(), hold_expires_at=null where id=_bid;
  return 'confirmed';
end $$;

create or replace function public.expire_holds()
returns int language sql security definer set search_path = public as $$
  with u as (update bookings set status='expired' where status='held' and hold_expires_at <= now() returning 1)
  select count(*)::int from u
$$;

revoke execute on function public.create_booking, public.confirm_booking, public.expire_holds, public.ensure_session, public.seats_taken from public, anon, authenticated;
grant execute on function public.create_booking, public.confirm_booking, public.expire_holds, public.ensure_session, public.seats_taken to service_role;


-- ===== drizzle/migrations/0001_admin_email_role.sql =====

create or replace function public.grant_admin_by_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if lower(new.email) = 'teachesha557@gmail.com' then
    insert into public.user_roles(user_id, role) values (new.id, 'admin') on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_admin on auth.users;
create trigger on_auth_user_admin after insert on auth.users for each row execute function public.grant_admin_by_email();
insert into public.user_roles(user_id, role) select id, 'admin' from auth.users where lower(email) = 'teachesha557@gmail.com' on conflict do nothing;

-- ===== drizzle/migrations/0002_correct_teacher_admin_email.sql =====

CREATE OR REPLACE FUNCTION public.grant_admin_by_email() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$ BEGIN IF lower(new.email) = 'teachersha557@gmail.com' AND new.email_confirmed_at IS NOT NULL THEN INSERT INTO public.user_roles(user_id, role) VALUES (new.id, 'admin') ON CONFLICT DO NOTHING; END IF; RETURN new; END $$;

-- ===== drizzle/migrations/0003_netlify_engine.sql =====

-- 0003: Netlify-ready engine hardening.
-- Safe to run more than once.

-- ---------------------------------------------------------------------------
-- Admin access: allow-list table + grant the role once the email is confirmed
-- (covers Google sign-in AND email-code sign-in, where the email is confirmed
-- by an UPDATE after the user row is inserted).
-- ---------------------------------------------------------------------------
create table if not exists public.admin_emails (email text primary key);
alter table public.admin_emails enable row level security;
grant all on public.admin_emails to service_role;
insert into public.admin_emails(email) values ('teachersha557@gmail.com') on conflict do nothing;

create or replace function public.grant_admin_by_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.email_confirmed_at is not null
     and exists (select 1 from public.admin_emails a where a.email = lower(new.email)) then
    insert into public.user_roles(user_id, role) values (new.id, 'admin') on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_admin on auth.users;
create trigger on_auth_user_admin
  after insert or update of email_confirmed_at, email on auth.users
  for each row execute function public.grant_admin_by_email();
insert into public.user_roles(user_id, role)
  select u.id, 'admin' from auth.users u
  join public.admin_emails a on a.email = lower(u.email)
  where u.email_confirmed_at is not null
  on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Extra columns
-- ---------------------------------------------------------------------------
alter table public.bookings add column if not exists cancelled_at timestamptz;
alter table public.bookings add column if not exists payment_mode text not null default 'link';
alter table public.bookings add column if not exists last_checked_at timestamptz;
alter table public.payments add column if not exists booking_id uuid references public.bookings(id);
alter table public.class_sessions add column if not exists event_claimed_at timestamptz;
alter table public.email_logs add column if not exists attempts int not null default 0;
alter table public.email_logs add column if not exists attempted_at timestamptz;
alter table public.webhook_logs add column if not exists dedupe_key text;
create unique index if not exists webhook_logs_dedupe on public.webhook_logs(dedupe_key) where dedupe_key is not null;
create index if not exists bookings_student on public.bookings(student_id);
create index if not exists booking_classes_class on public.booking_classes(class_id);

-- ---------------------------------------------------------------------------
-- create_booking v2: same signature; adds per-student serialisation,
-- idempotent re-submit and protection against overlapping packages.
-- ---------------------------------------------------------------------------
create or replace function public.create_booking(_ref text, _name text, _email text, _whatsapp text, _consent boolean, _start date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare _sid uuid; _bid uuid; _ids uuid[] := '{}'; i int; _full date[] := '{}'; _ex record;
begin
  if extract(isodow from _start) <> 2 then raise exception 'NOT_TUESDAY'; end if;
  insert into students(name, email, whatsapp, whatsapp_consent)
  values (_name, lower(_email), _whatsapp, _consent)
  on conflict (email) do update set name = excluded.name,
    whatsapp = coalesce(excluded.whatsapp, students.whatsapp),
    whatsapp_consent = excluded.whatsapp_consent, active = true
  returning id into _sid;
  perform 1 from students where id = _sid for update;

  -- An active package for this student that shares any of the four Tuesdays?
  select b.id, b.reference, b.start_date, b.status into _ex
  from bookings b
  where b.student_id = _sid
    and (b.status in ('confirmed', 'needs_resolution') or (b.status = 'held' and b.hold_expires_at > now()))
    and abs(b.start_date - _start) < 28
  order by b.created_at desc limit 1;
  if found then
    if _ex.status = 'held' and _ex.start_date = _start then
      return jsonb_build_object('ok', true, 'booking_id', _ex.id, 'reference', _ex.reference, 'existing', true);
    end if;
    return jsonb_build_object('ok', false, 'error', 'ALREADY_BOOKED', 'reference', _ex.reference, 'status', _ex.status);
  end if;

  for i in 0..3 loop _ids := _ids || public.ensure_session(_start + i*7); end loop;
  perform 1 from class_sessions where id = any(_ids) order by class_date for update;
  for i in 1..4 loop
    if public.seats_taken(_ids[i]) >= (select capacity from class_sessions where id = _ids[i]) then
      _full := _full || (_start + (i-1)*7);
    end if;
  end loop;
  if array_length(_full, 1) > 0 then
    return jsonb_build_object('ok', false, 'error', 'FULL', 'full_dates', to_jsonb(_full));
  end if;
  insert into bookings(reference, student_id, start_date, hold_expires_at)
  values (_ref, _sid, _start, now() + interval '20 minutes') returning id into _bid;
  for i in 1..4 loop insert into booking_classes(booking_id, class_id, position) values (_bid, _ids[i], i); end loop;
  return jsonb_build_object('ok', true, 'booking_id', _bid, 'reference', _ref, 'existing', false);
end $$;

-- Public seat availability for the next N Tuesdays (no personal data).
create or replace function public.class_availability(_from date, _weeks int default 12)
returns table(class_date date, capacity int, taken int)
language sql stable security definer set search_path = public as $$
  select d::date,
         coalesce(cs.capacity, 10),
         coalesce(public.seats_taken(cs.id), 0)
  from generate_series(_from, _from + (greatest(least(_weeks, 26), 1) - 1) * 7, interval '7 days') d
  left join class_sessions cs on cs.class_date = d::date
  order by 1
$$;

revoke execute on function public.create_booking, public.class_availability from public, anon, authenticated;
grant execute on function public.create_booking, public.class_availability to service_role;


-- ===== drizzle/migrations/0004_cohort_packages.sql =====

-- 0004: monthly cohort model. Safe to run more than once.
--   * classes belong to a MONTH BLOCK (4 classes, ONE Google Meet link per block)
--   * three packages (1, 2 or 3 months) paid upfront; a booking covers 1-3 consecutive blocks
--   * capacity (10) is counted per block, because everyone in a block attends all of its classes
--   * a block closes for booking when its first class starts (8 PM Malaysia time)
--   * referral: friend gets RM10 off the first booking, referrer earns RM10 credit (stacks, expires after 1 month)

-- ---------------------------------------------------------------------------
-- Packages (prices live in the database so the site, emails and payment check agree)
-- ---------------------------------------------------------------------------
create table if not exists public.packages (
  months int primary key check (months between 1 and 3),
  classes int not null,
  per_month numeric(10,2) not null,
  total numeric(10,2) not null
);
insert into public.packages(months, classes, per_month, total) values
  (1, 4, 107, 107), (2, 8, 97, 194), (3, 12, 87, 261)
on conflict (months) do update set classes = excluded.classes, per_month = excluded.per_month, total = excluded.total;

-- ---------------------------------------------------------------------------
-- Month blocks + their classes
-- ---------------------------------------------------------------------------
create table if not exists public.class_blocks (
  id uuid primary key default gen_random_uuid(),
  cohort text not null,
  month_no int not null check (month_no between 1 and 3),
  label text not null,
  first_class_at timestamptz not null,
  capacity int not null default 10,
  calendar_event_id text,
  meet_link text,
  event_status text not null default 'pending',
  event_error text,
  event_claimed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (cohort, month_no)
);
alter table public.class_sessions add column if not exists block_id uuid references public.class_blocks(id);
create index if not exists class_sessions_block on public.class_sessions(block_id);

-- Cohort starting Tue 5 Jan 2027. March: 9 Mar replaced by Sat 27 Mar (after Hari Raya).
do $$
declare
  _cohort text := '2027-01';
  _spec jsonb := '[
    {"m":1,"label":"Januari 2027","dates":["2027-01-05","2027-01-12","2027-01-19","2027-01-26"]},
    {"m":2,"label":"Februari 2027","dates":["2027-02-02","2027-02-09","2027-02-16","2027-02-23"]},
    {"m":3,"label":"Mac 2027","dates":["2027-03-02","2027-03-16","2027-03-23","2027-03-27"]}
  ]';
  b jsonb; d text; _bid uuid;
begin
  for b in select * from jsonb_array_elements(_spec) loop
    insert into class_blocks(cohort, month_no, label, first_class_at)
    values (_cohort, (b->>'m')::int, b->>'label', ((b->'dates'->>0)::date + time '20:00') at time zone 'Asia/Kuala_Lumpur')
    on conflict (cohort, month_no) do nothing;
    select id into _bid from class_blocks where cohort = _cohort and month_no = (b->>'m')::int;
    for d in select * from jsonb_array_elements_text(b->'dates') loop
      insert into class_sessions(class_date, starts_at, ends_at, block_id)
      values (d::date, (d::date + time '20:00') at time zone 'Asia/Kuala_Lumpur', (d::date + time '21:00') at time zone 'Asia/Kuala_Lumpur', _bid)
      on conflict (class_date) do update set block_id = excluded.block_id;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Bookings: a package covering 1-3 blocks
-- ---------------------------------------------------------------------------
create table if not exists public.booking_blocks (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  block_id uuid not null references public.class_blocks(id),
  position int not null,
  attendee_added boolean not null default false,
  primary key (booking_id, block_id)
);
create index if not exists booking_blocks_block on public.booking_blocks(block_id);

alter table public.bookings add column if not exists months int not null default 1;
alter table public.bookings add column if not exists list_price numeric(10,2);
alter table public.bookings add column if not exists friend_discount numeric(10,2) not null default 0;
alter table public.bookings add column if not exists credit_applied numeric(10,2) not null default 0;
alter table public.bookings add column if not exists referral_code_used text;
alter table public.bookings add column if not exists referred_by uuid; -- student who referred (no FK, so PostgREST embeds of students stay unambiguous)
-- "price" stays the amount that must actually be paid (verified against BCL).

alter table public.students add column if not exists referral_code text;
create unique index if not exists students_referral_code on public.students(referral_code) where referral_code is not null;
alter table public.students add column if not exists marketing_opt_out boolean not null default false;

-- ---------------------------------------------------------------------------
-- Referral credit (RM10, earned when a referred friend's payment is verified)
-- ---------------------------------------------------------------------------
create table if not exists public.student_credits (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  amount numeric(10,2) not null,
  source_booking_id uuid unique references public.bookings(id),
  earned_at timestamptz not null default now(),
  expires_at timestamptz not null,
  reserved_booking_id uuid references public.bookings(id),
  used_at timestamptz,
  voided_at timestamptz,
  note text
);
create index if not exists student_credits_student on public.student_credits(student_id);

do $$ declare t text; begin
  foreach t in array array['packages','class_blocks','booking_blocks','student_credits'] loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "admin all" on public.%I', t);
    execute format('create policy "admin all" on public.%I for all to authenticated using (public.has_role(auth.uid(), ''admin'')) with check (public.has_role(auth.uid(), ''admin''))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------
-- Seats taken in a block = confirmed + unexpired holds.
create or replace function public.block_seats_taken(_block uuid, _exclude uuid default null)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from booking_blocks bb join bookings b on b.id = bb.booking_id
  where bb.block_id = _block and b.id is distinct from _exclude
    and (b.status = 'confirmed' or (b.status = 'held' and b.hold_expires_at > now()))
$$;

create or replace function public.gen_referral_code()
returns text language plpgsql as $$
declare _alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; _c text; i int;
begin
  loop
    _c := 'SHA-';
    for i in 1..5 loop _c := _c || substr(_alpha, 1 + floor(random() * length(_alpha))::int, 1); end loop;
    exit when not exists (select 1 from students where referral_code = _c);
  end loop;
  return _c;
end $$;

-- Public view of the cohort: one row per block with remaining seats and dates.
create or replace function public.block_availability()
returns table(block_id uuid, cohort text, month_no int, label text, first_class_at timestamptz, capacity int, taken int, is_open boolean, dates date[])
language sql stable security definer set search_path = public as $$
  select cb.id, cb.cohort, cb.month_no, cb.label, cb.first_class_at, cb.capacity,
         public.block_seats_taken(cb.id), cb.first_class_at > now(),
         array(select cs.class_date from class_sessions cs where cs.block_id = cb.id order by cs.class_date)
  from class_blocks cb
  where cb.cohort = (select cohort from class_blocks order by first_class_at desc limit 1)
  order by cb.month_no
$$;

drop function if exists public.create_booking(text, text, text, text, boolean, date);
drop function if exists public.class_availability(date, int);

-- create_booking v3 (package + month blocks + referral + credit).
create or replace function public.create_booking(
  _ref text, _name text, _email text, _whatsapp text, _consent boolean,
  _start_month int, _months int, _code text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  _sid uuid; _bid uuid; _cohort text; _pkg packages; _block_ids uuid[]; _full int[] := '{}';
  _ex record; _ref_sid uuid; _ref_row students; _list numeric; _friend numeric := 0; _credit numeric := 0;
  _allowed numeric; _c record; _cid uuid[] := '{}'; _min constant numeric := 10; i int;
  _code_n text := nullif(upper(trim(coalesce(_code, ''))), '');
begin
  select * into _pkg from packages where months = _months;
  if not found or _start_month not between 1 and 3 or _start_month + _months - 1 > 3 then
    return jsonb_build_object('ok', false, 'error', 'INVALID_PACKAGE');
  end if;

  -- The open cohort = cohort of the earliest block that has not started yet.
  select cohort into _cohort from class_blocks where first_class_at > now() order by first_class_at limit 1;
  if _cohort is null then return jsonb_build_object('ok', false, 'error', 'NO_COHORT'); end if;
  select array_agg(id order by month_no) into _block_ids from class_blocks
    where cohort = _cohort and month_no between _start_month and _start_month + _months - 1;
  if coalesce(array_length(_block_ids, 1), 0) <> _months then
    return jsonb_build_object('ok', false, 'error', 'INVALID_PACKAGE');
  end if;
  if exists (select 1 from class_blocks where id = _block_ids[1] and first_class_at <= now()) then
    return jsonb_build_object('ok', false, 'error', 'BLOCK_CLOSED');
  end if;

  -- New student: save the details. Existing student: only update them while they have not paid yet,
  -- so typing someone else's email into the form can never change a paid student's number or consent.
  insert into students(name, email, whatsapp, whatsapp_consent)
  values (_name, lower(_email), _whatsapp, _consent)
  on conflict (email) do nothing
  returning id into _sid;
  if _sid is null then
    select id into _sid from students where email = lower(_email);
    if not exists (select 1 from bookings where student_id = _sid and status in ('confirmed', 'needs_resolution')) then
      update students set name = _name, whatsapp = coalesce(_whatsapp, whatsapp), whatsapp_consent = _consent where id = _sid;
    end if;
    update students set active = true where id = _sid;
  end if;
  perform 1 from students where id = _sid for update;

  -- Already booked any of these months?
  select b.id, b.reference, b.status, b.months, bb.block_id into _ex
  from bookings b join booking_blocks bb on bb.booking_id = b.id
  where b.student_id = _sid and bb.block_id = any(_block_ids)
    and (b.status in ('confirmed', 'needs_resolution') or (b.status = 'held' and b.hold_expires_at > now()))
  order by b.created_at desc limit 1;
  if found then
    if _ex.status = 'held' and _ex.months = _months
       and exists (select 1 from booking_blocks where booking_id = _ex.id and block_id = _block_ids[1] and position = 1) then
      return jsonb_build_object('ok', true, 'booking_id', _ex.id, 'reference', _ex.reference, 'existing', true);
    end if;
    return jsonb_build_object('ok', false, 'error', 'ALREADY_BOOKED', 'reference', _ex.reference, 'status', _ex.status);
  end if;

  -- Capacity (10 per block). Lock the blocks in a fixed order.
  perform 1 from class_blocks where id = any(_block_ids) order by month_no for update;
  for i in 1.._months loop
    if public.block_seats_taken(_block_ids[i]) >= (select capacity from class_blocks where id = _block_ids[i]) then
      _full := _full || (_start_month + i - 1);
    end if;
  end loop;
  if array_length(_full, 1) > 0 then
    return jsonb_build_object('ok', false, 'error', 'FULL', 'full_months', to_jsonb(_full));
  end if;

  _list := _pkg.total;

  -- Friend discount: first-time paying student with someone else's valid code.
  if _code_n is not null then
    select * into _ref_row from students where referral_code = _code_n;
    if not found then return jsonb_build_object('ok', false, 'error', 'INVALID_CODE'); end if;
    if _ref_row.id = _sid or lower(_ref_row.email) = lower(_email)
       or (_ref_row.whatsapp is not null and _ref_row.whatsapp = _whatsapp) then
      return jsonb_build_object('ok', false, 'error', 'SELF_REFERRAL');
    end if;
    if exists (select 1 from bookings where student_id = _sid and status in ('confirmed', 'needs_resolution')) then
      return jsonb_build_object('ok', false, 'error', 'CODE_NOT_ELIGIBLE');
    end if;
    _friend := 10; _ref_sid := _ref_row.id;
  end if;

  -- Referral credit earned earlier (oldest first), never taking the payment below RM10.
  _allowed := greatest(0, _list - _friend - _min);
  for _c in
    select c.id, c.amount from student_credits c
    where c.student_id = _sid and c.used_at is null and c.voided_at is null and c.expires_at > now()
      and (c.reserved_booking_id is null or exists (
            select 1 from bookings rb where rb.id = c.reserved_booking_id
              and (rb.status = 'cancelled' or (rb.status = 'expired' and rb.created_at < now() - interval '1 day'))))
    order by c.expires_at, c.earned_at
  loop
    exit when _credit + _c.amount > _allowed;
    _credit := _credit + _c.amount; _cid := _cid || _c.id;
  end loop;

  insert into bookings(reference, student_id, start_date, months, price, list_price, friend_discount, credit_applied,
                       referral_code_used, referred_by, hold_expires_at)
  values (_ref, _sid,
          (select (first_class_at at time zone 'Asia/Kuala_Lumpur')::date from class_blocks where id = _block_ids[1]),
          _months, _list - _friend - _credit, _list, _friend, _credit,
          case when _friend > 0 then _code_n end, _ref_sid, now() + interval '20 minutes')
  returning id into _bid;
  for i in 1.._months loop insert into booking_blocks(booking_id, block_id, position) values (_bid, _block_ids[i], i); end loop;
  if array_length(_cid, 1) > 0 then update student_credits set reserved_booking_id = _bid where id = any(_cid); end if;
  return jsonb_build_object('ok', true, 'booking_id', _bid, 'reference', _ref, 'existing', false);
end $$;

-- confirm_booking v2: capacity per block, spend credit, issue referral code, reward referrer.
create or replace function public.confirm_booking(_bid uuid)
returns text language plpgsql security definer set search_path = public as $$
declare b bookings; r record;
begin
  select * into b from bookings where id = _bid for update;
  if b.status = 'confirmed' then return 'already_confirmed'; end if;
  if b.status = 'cancelled' then
    update bookings set payment_status = 'paid', resolution_note = 'Paid after cancellation' where id = _bid;
    return 'needs_resolution';
  end if;
  perform 1 from class_blocks cb join booking_blocks bb on bb.block_id = cb.id
    where bb.booking_id = _bid order by cb.month_no for update of cb;
  for r in select cb.id, cb.capacity, cb.label from booking_blocks bb join class_blocks cb on cb.id = bb.block_id where bb.booking_id = _bid loop
    if public.block_seats_taken(r.id, _bid) >= r.capacity then
      update bookings set payment_status = 'paid', status = 'needs_resolution',
        resolution_note = 'Paid but ' || r.label || ' is full' where id = _bid;
      return 'needs_resolution';
    end if;
  end loop;

  update bookings set status = 'confirmed', payment_status = 'paid', confirmed_at = now(), hold_expires_at = null where id = _bid;
  update student_credits set used_at = now(), reserved_booking_id = _bid where reserved_booking_id = _bid and used_at is null;
  update students set referral_code = public.gen_referral_code() where id = b.student_id and referral_code is null;

  -- Reward the referrer once, for the friend's first confirmed booking.
  if b.referred_by is not null and b.friend_discount > 0
     and not exists (select 1 from bookings x where x.student_id = b.student_id and x.id <> _bid and x.status = 'confirmed') then
    insert into student_credits(student_id, amount, source_booking_id, expires_at, note)
    values (b.referred_by, 10, _bid, now() + interval '1 month', 'Referral: ' || b.reference)
    on conflict (source_booking_id) do nothing;
  end if;
  return 'confirmed';
end $$;

revoke execute on function public.create_booking, public.confirm_booking, public.block_seats_taken, public.block_availability, public.gen_referral_code from public, anon, authenticated;
grant execute on function public.create_booking, public.confirm_booking, public.block_seats_taken, public.block_availability, public.gen_referral_code to service_role;

