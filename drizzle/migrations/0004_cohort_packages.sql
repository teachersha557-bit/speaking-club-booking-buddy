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
