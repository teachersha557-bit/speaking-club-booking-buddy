-- 0005: limited-use promo codes (e.g. RM7 off for two new students).
-- A promo code counts only PAID students. Unpaid bookings can still enter it, so it is never "used up" by someone who has not paid.
create table if not exists public.promo_codes (
  code text primary key check (code ~ '^SHA-[A-Z0-9]{5}$'),
  discount numeric(10,2) not null check (discount > 0),
  max_paid_uses int not null check (max_paid_uses > 0),
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);
alter table public.promo_codes enable row level security;
revoke all on public.promo_codes from anon, authenticated;
grant all on public.promo_codes to service_role;

create or replace function public.create_booking(
  _ref text, _name text, _email text, _whatsapp text, _consent boolean,
  _start_month int, _months int, _code text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  _sid uuid; _bid uuid; _cohort text; _pkg packages; _block_ids uuid[]; _full int[] := '{}';
  _ex record; _promo record; _ref_sid uuid; _ref_row students; _list numeric; _friend numeric := 0; _credit numeric := 0;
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

  -- Friend discount. Two kinds of code:
  --  * a promo code (table promo_codes): fixed discount, limited number of PAID students; unpaid bookings never use it up;
  --  * a student's referral code: first-time paying student with someone else's valid code.
  if _code_n is not null then
    select * into _promo from promo_codes where code = _code_n and active;
    if found then
      if exists (select 1 from bookings where student_id = _sid and status in ('confirmed', 'needs_resolution')) then
        return jsonb_build_object('ok', false, 'error', 'CODE_NOT_ELIGIBLE');
      end if;
      if (select count(distinct x.student_id) from bookings x
          where x.referral_code_used = _code_n and x.status = 'confirmed' and x.payment_status = 'paid') >= _promo.max_paid_uses then
        return jsonb_build_object('ok', false, 'error', 'INVALID_CODE');
      end if;
      _friend := _promo.discount;
    else
      select * into _ref_row from students where referral_code = _code_n;
      if not found then return jsonb_build_object('ok', false, 'error', 'INVALID_CODE'); end if;
      if _ref_row.id = _sid or lower(_ref_row.email) = lower(_email)
         or (_ref_row.whatsapp is not null and _ref_row.whatsapp = _whatsapp) then
        return jsonb_build_object('ok', false, 'error', 'SELF_REFERRAL');
      end if;
      if exists (select 1 from bookings where student_id = _sid and status in ('confirmed', 'needs_resolution')) then
        return jsonb_build_object('ok', false, 'error', 'CODE_NOT_ELIGIBLE');
      end if;
      _friend := 7; _ref_sid := _ref_row.id;
    end if;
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

  -- Promo code limit: only the first N PAID students keep the discount. Anyone later is flagged for the teacher.
  if b.friend_discount > 0 and b.referral_code_used is not null
     and exists (select 1 from promo_codes where code = b.referral_code_used) then
    perform pg_advisory_xact_lock(hashtext('promo:' || b.referral_code_used));
    if (select count(distinct x.student_id) from bookings x
        where x.referral_code_used = b.referral_code_used and x.status = 'confirmed' and x.payment_status = 'paid'
          and x.id <> _bid and x.student_id <> b.student_id)
       >= (select max_paid_uses from promo_codes where code = b.referral_code_used) then
      update bookings set payment_status = 'paid', status = 'needs_resolution',
        resolution_note = 'Paid with promo code ' || b.referral_code_used || ' after it was already used up (RM'
                          || b.friend_discount || ' short)' where id = _bid;
      return 'needs_resolution';
    end if;
  end if;

  update bookings set status = 'confirmed', payment_status = 'paid', confirmed_at = now(), hold_expires_at = null where id = _bid;
  update student_credits set used_at = now(), reserved_booking_id = _bid where reserved_booking_id = _bid and used_at is null;
  update students set referral_code = public.gen_referral_code() where id = b.student_id and referral_code is null;

  -- Reward the referrer once, for the friend's first confirmed booking.
  if b.referred_by is not null and b.friend_discount > 0
     and not exists (select 1 from bookings x where x.student_id = b.student_id and x.id <> _bid and x.status = 'confirmed') then
    insert into student_credits(student_id, amount, source_booking_id, expires_at, note)
    values (b.referred_by, 7, _bid, now() + interval '1 month', 'Referral: ' || b.reference)
    on conflict (source_booking_id) do nothing;
  end if;
  return 'confirmed';
end $$;

revoke execute on function public.create_booking, public.confirm_booking from public, anon, authenticated;
grant execute on function public.create_booking, public.confirm_booking to service_role;
