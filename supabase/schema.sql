-- Lucca cashier — Supabase (Postgres) sync backend
-- Mirrors the Cloudflare D1 schema the live app uses today.
-- Same tables, same shapes; payload stays the JSON row the client already sends.

create table if not exists restaurants (
  id text primary key,
  code text unique not null,
  name text,
  created_at timestamptz default now()
);

create table if not exists users (
  id text primary key,
  restaurant_id text not null references restaurants(id) on delete cascade,
  username text not null,
  name text,
  role text default 'cashier',
  pin_hash text,
  pin_salt text,
  active int default 1,
  updated_at timestamptz default now()
);
create unique index if not exists users_uniq on users (restaurant_id, lower(username));

create table if not exists devices (
  id text primary key,
  restaurant_id text not null references restaurants(id) on delete cascade,
  name text,
  secret text not null,
  created_at timestamptz default now(),
  last_seen timestamptz,
  revoked int default 0
);
create index if not exists devices_rest on devices (restaurant_id);

-- append-only log; current state = highest seq per entity_id (same as D1)
create table if not exists changes (
  seq bigserial primary key,
  restaurant_id text not null,
  entity text not null,
  entity_id text not null,
  payload jsonb,
  device_id text,
  updated_at timestamptz default now(),
  op text default 'put'
);
create index if not exists changes_rest on changes (restaurant_id, seq);
create unique index if not exists changes_pay_uniq on changes (restaurant_id, entity_id) where entity = 'payments';

create table if not exists meta (k text primary key, v text);
create table if not exists ai_usage (device_id text not null, day text not null, count int default 0, primary key (device_id, day));

-- no client-side access: only the service role (the API) reads and writes
alter table restaurants enable row level security;
alter table users enable row level security;
alter table devices enable row level security;
alter table changes enable row level security;
alter table meta enable row level security;
alter table ai_usage enable row level security;

-- ---------- first device / first account ----------
create or replace function setup_restaurant(
  p_id text, p_code text, p_name text,
  p_user_id text, p_username text, p_display text, p_hash text, p_salt text,
  p_device_id text, p_device_name text, p_secret text
) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  insert into restaurants(id, code, name) values (p_id, p_code, p_name);
  insert into users(id, restaurant_id, username, name, role, pin_hash, pin_salt, active, updated_at)
    values (p_user_id, p_id, p_username, p_display, 'manager', p_hash, p_salt, 1, now());
  insert into devices(id, restaurant_id, name, secret, last_seen) values (p_device_id, p_id, p_device_name, p_secret, now());
  return jsonb_build_object('ok', true);
end $$;

-- ---------- a new device joining an existing restaurant ----------
create or replace function join_device(p_restaurant_id text, p_device_id text, p_device_name text, p_secret text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  insert into devices(id, restaurant_id, name, secret, last_seen) values (p_device_id, p_restaurant_id, p_device_name, p_secret, now());
  return jsonb_build_object('ok', true);
end $$;

-- ---------- push: same rules as the Worker ----------
create or replace function push_changes(p_restaurant_id text, p_device_id text, p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c jsonb; v_applied int := 0; v_conflicts jsonb := '[]'::jsonb; v_dupes int := 0;
  v_entity text; v_eid text; v_payload jsonb; v_op text; v_upd timestamptz;
  v_keep text; v_seq bigint; v_dup text; v_skewed int := 0; v_paid numeric; v_order_total numeric;
  v_cur jsonb; v_cur_upd timestamptz;
begin
  for c in select * from jsonb_array_elements(coalesce(p_changes, '[]'::jsonb)) loop
    v_entity := c->>'entity'; v_eid := c->>'entityId';
    continue when v_entity is null or v_eid is null;
    v_payload := coalesce(c->'payload', '{}'::jsonb);
    v_op := coalesce(c->>'op', 'put');
    v_upd := coalesce(nullif(c->>'updatedAt','')::timestamptz, now());
    -- a device whose clock runs ahead must not win every conflict forever:
    -- anything from the future is pulled back to server time and reported
    if v_upd > now() + interval '5 minutes' then
      v_upd := now();
      v_skewed := v_skewed + 1;
      -- the payload has to carry the same time, otherwise the stored row keeps a
      -- future timestamp and every later honest edit loses to it
      v_payload := jsonb_set(v_payload, '{updatedAt}', to_jsonb(v_upd));
      if v_payload ? 'at' then v_payload := jsonb_set(v_payload, '{at}', to_jsonb(v_upd)); end if;
    end if;

    -- current state of this row = the highest seq for it
    select x.payload into v_cur from (
      select distinct on (entity_id) entity_id, payload, seq from changes
      where restaurant_id = p_restaurant_id and entity = v_entity
      order by entity_id, seq desc
    ) x
    where x.entity_id = v_eid;

    if v_cur is not null then
      v_cur_upd := coalesce(nullif(v_cur->>'updatedAt','')::timestamptz,
                            nullif(v_cur->>'at','')::timestamptz,
                            nullif(v_cur->>'openedAt','')::timestamptz);

      -- a retry of a row we already have: nothing to do, nothing to report
      if v_cur = v_payload then
        v_dupes := v_dupes + 1;
        continue;
      end if;

      -- last write wins on the row's own timestamp: a device coming back with an
      -- older revision must not overwrite a newer one it never saw
      if v_cur_upd is not null and v_upd < v_cur_upd then
        v_conflicts := v_conflicts || jsonb_build_object(
          'type','stale_revision','entity',v_entity,'entityId',v_eid,
          'incoming', v_upd,'current', v_cur_upd);
        continue;
      end if;
    end if;

    -- an order opening a table that already has an unpaid open order is refused (goes back for merging)
    if v_entity = 'orders' and (v_payload->>'tableId') is not null and (v_payload->>'status') = 'open' then
      select x.payload->>'id' into v_keep from (
        select distinct on (entity_id) entity_id, payload, seq from changes
        where restaurant_id = p_restaurant_id and entity = 'orders'
        order by entity_id, seq desc
      ) x
      where x.entity_id <> v_eid
        and (x.payload->>'tableId') = (v_payload->>'tableId')
        and (x.payload->>'status') = 'open'
        and (
          coalesce((x.payload->>'total')::numeric, 0) <= 0
          or coalesce((select sum((y.payload->>'amount')::numeric) from (
               select distinct on (entity_id) entity_id, payload from changes
               where restaurant_id = p_restaurant_id and entity = 'payments'
               order by entity_id, seq desc) y
             where y.payload->>'orderId' = x.entity_id), 0) < coalesce((x.payload->>'total')::numeric, 0)
        )
      limit 1;
      if v_keep is not null then
        v_conflicts := v_conflicts || jsonb_build_object('type','table_claimed','tableId', v_payload->>'tableId','orderId', v_eid,'keepOrderId', v_keep);
        continue;
      end if;
    end if;

    -- the same money recorded twice from two devices offline: same order, same
    -- amount, same method, minutes apart. Two ids, one payment in reality.
    if v_entity = 'payments' then
      -- only when this payment would push the order past its total: a genuine
      -- split (50 then 50 on a 160 bill) stays inside it and must go through
      select coalesce(sum((y.payload->>'amount')::numeric), 0) into v_paid from (
        select distinct on (entity_id) entity_id, payload from changes
        where restaurant_id = p_restaurant_id and entity = 'payments'
        order by entity_id, seq desc
      ) y where (y.payload->>'orderId') = (v_payload->>'orderId');
      select coalesce((o.payload->>'total')::numeric, 0) into v_order_total from (
        select distinct on (entity_id) entity_id, payload from changes
        where restaurant_id = p_restaurant_id and entity = 'orders'
        order by entity_id, seq desc
      ) o where o.entity_id = (v_payload->>'orderId');

      if coalesce(v_paid, 0) + coalesce((v_payload->>'amount')::numeric, 0) > coalesce(v_order_total, 0) + 0.5 then
        select x.payload->>'id' into v_dup from (
          select distinct on (entity_id) entity_id, payload from changes
          where restaurant_id = p_restaurant_id and entity = 'payments'
          order by entity_id, seq desc
        ) x
        where (x.payload->>'orderId') = (v_payload->>'orderId')
          and abs(coalesce((x.payload->>'amount')::numeric, 0) - coalesce((v_payload->>'amount')::numeric, 0)) < 0.005
          and coalesce(x.payload->>'method','') = coalesce(v_payload->>'method','')
          and abs(extract(epoch from (coalesce(nullif(x.payload->>'paidAt','')::timestamptz, now()) - v_upd))) < 600
        limit 1;
        if v_dup is not null then
          v_conflicts := v_conflicts || jsonb_build_object('type','duplicate_payment','paymentId',v_eid,'existing',v_dup);
          continue;
        end if;
      end if;
    end if;

    if v_entity = 'payments' then
      insert into changes(restaurant_id, entity, entity_id, payload, device_id, updated_at, op)
      values (p_restaurant_id, v_entity, v_eid, v_payload, p_device_id, v_upd, v_op)
      on conflict (restaurant_id, entity_id) where entity = 'payments' do nothing;
    else
      insert into changes(restaurant_id, entity, entity_id, payload, device_id, updated_at, op)
      values (p_restaurant_id, v_entity, v_eid, v_payload, p_device_id, v_upd, v_op);
    end if;
    v_applied := v_applied + 1;
  end loop;

  select coalesce(max(seq), 0) into v_seq from changes where restaurant_id = p_restaurant_id;
  return jsonb_build_object('applied', v_applied, 'duplicates', v_dupes, 'skewed', v_skewed,
                            'conflicts', v_conflicts, 'seq', v_seq);
end $$;

-- ---------- pull: rows after a seq, plus the current head seq ----------
create or replace function pull_changes(p_restaurant_id text, p_since bigint default 0, p_limit int default 1000)
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'changes', coalesce(jsonb_agg(jsonb_build_object(
        'seq', seq, 'entity', entity, 'entity_id', entity_id,
        'payload', payload, 'updated_at', updated_at, 'op', op, 'device_id', device_id
      ) order by seq), '[]'::jsonb),
    'seq', coalesce((select max(seq) from changes where restaurant_id = p_restaurant_id), 0)
  )
  from (
    select * from changes
    where restaurant_id = p_restaurant_id and seq > p_since
    order by seq asc limit p_limit
  ) t;
$$;

-- ---------- daily AI quota ----------
create or replace function ai_take(p_device_id text, p_day text, p_limit int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_used int;
begin
  select count into v_used from ai_usage where device_id = p_device_id and day = p_day;
  v_used := coalesce(v_used, 0);
  if v_used >= p_limit then return jsonb_build_object('ok', false, 'used', v_used); end if;
  insert into ai_usage(device_id, day, count) values (p_device_id, p_day, 1)
    on conflict (device_id, day) do update set count = ai_usage.count + 1;
  return jsonb_build_object('ok', true, 'used', v_used + 1);
end $$;


-- ---------- Batman: notifications and push subscriptions ----------
create table if not exists notifications (
  id text primary key,
  restaurant_id text not null,
  rule text not null,
  severity text default 'info',
  title text not null,
  body text,
  action jsonb,
  dedupe_key text,
  created_at timestamptz default now(),
  read_at timestamptz
);
create index if not exists notifications_rest on notifications (restaurant_id, created_at desc);
create unique index if not exists notifications_dedupe on notifications (restaurant_id, dedupe_key);

create table if not exists push_subs (
  id text primary key,
  restaurant_id text not null,
  device_id text,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz default now(),
  last_ok timestamptz,
  last_error text
);
create index if not exists push_subs_rest on push_subs (restaurant_id);

alter table notifications enable row level security;
alter table push_subs enable row level security;


-- ---------- staff sign-in: name + personal code, scoped to one restaurant ----------
-- A staff member may exist in more than one restaurant with the same first name,
-- so this returns every candidate and the API decides: one match signs in, two
-- ask for the shop code. Never guess which restaurant a person belongs to.
create or replace function find_user_change_multi(p_name text)
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'restaurant_id', restaurant_id, 'entity_id', entity_id, 'payload', payload, 'op', op, 'seq', seq)), '[]'::jsonb)
  from (
    select distinct on (restaurant_id, entity_id) restaurant_id, entity_id, payload, op, seq
    from changes
    where entity = 'users' and (payload->>'name') = p_name
    order by restaurant_id, entity_id, seq desc
  ) t;
$$;
revoke all on function find_user_change_multi(text) from public, anon, authenticated;
grant execute on function find_user_change_multi(text) to service_role;

-- functions are for the API only
revoke all on function setup_restaurant(text,text,text,text,text,text,text,text,text,text,text) from public, anon, authenticated;
revoke all on function join_device(text,text,text,text) from public, anon, authenticated;
revoke all on function push_changes(text,text,jsonb) from public, anon, authenticated;
revoke all on function pull_changes(text,bigint,int) from public, anon, authenticated;
revoke all on function ai_take(text,text,int) from public, anon, authenticated;
grant execute on function setup_restaurant(text,text,text,text,text,text,text,text,text,text,text) to service_role;
grant execute on function join_device(text,text,text,text) to service_role;
grant execute on function push_changes(text,text,jsonb) to service_role;
grant execute on function pull_changes(text,bigint,int) to service_role;
grant execute on function ai_take(text,text,int) to service_role;

-- ---------- lookups used by /join, /login, /users ----------
create or replace function find_user_by_username(p_restaurant_id text, p_username text)
returns jsonb language sql security definer set search_path = public as $$
  select to_jsonb(u) from (
    select * from users
    where active = 1 and lower(username) = lower(p_username)
      and (p_restaurant_id is null or restaurant_id = p_restaurant_id)
    order by updated_at desc limit 1
  ) u;
$$;

create or replace function username_taken(p_username text, p_except_id text)
returns boolean language sql security definer set search_path = public as $$
  select exists(select 1 from users where lower(username) = lower(p_username) and id <> coalesce(p_except_id, ''));
$$;

create or replace function manager_of(p_restaurant_id text)
returns jsonb language sql security definer set search_path = public as $$
  select to_jsonb(u) from (
    select * from users where restaurant_id = p_restaurant_id and role = 'manager' order by updated_at limit 1
  ) u;
$$;

create or replace function find_user_change(p_restaurant_id text, p_name text)
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object('restaurant_id', restaurant_id, 'op', op, 'payload', payload)
  from changes
  where entity = 'users'
    and (p_restaurant_id is null or restaurant_id = p_restaurant_id)
    and lower(payload->>'name') = lower(p_name)
  order by seq desc limit 1;
$$;

create or replace function set_manager_credentials(p_user_id text, p_username text, p_hash text, p_salt text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update users set username = p_username, pin_hash = p_hash, pin_salt = p_salt, updated_at = now() where id = p_user_id;
  return jsonb_build_object('ok', true, 'id', p_user_id, 'username', p_username);
end $$;

create or replace function upsert_user(p_id text, p_restaurant_id text, p_username text, p_name text, p_role text, p_hash text, p_salt text, p_active int)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  insert into users(id, restaurant_id, username, name, role, pin_hash, pin_salt, active, updated_at)
  values (p_id, p_restaurant_id, p_username, p_name, p_role, p_hash, p_salt, p_active, now())
  on conflict (id) do update set username = excluded.username, name = excluded.name, role = excluded.role,
    pin_hash = excluded.pin_hash, pin_salt = excluded.pin_salt, active = excluded.active, updated_at = now();
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;

revoke all on function find_user_by_username(text,text) from public, anon, authenticated;
revoke all on function username_taken(text,text) from public, anon, authenticated;
revoke all on function manager_of(text) from public, anon, authenticated;
revoke all on function find_user_change(text,text) from public, anon, authenticated;
revoke all on function set_manager_credentials(text,text,text,text) from public, anon, authenticated;
revoke all on function upsert_user(text,text,text,text,text,text,text,int) from public, anon, authenticated;
grant execute on function find_user_by_username(text,text) to service_role;
grant execute on function username_taken(text,text) to service_role;
grant execute on function manager_of(text) to service_role;
grant execute on function find_user_change(text,text) to service_role;
grant execute on function set_manager_credentials(text,text,text,text) to service_role;
grant execute on function upsert_user(text,text,text,text,text,text,text,int) to service_role;

-- ---------- migration helpers (service role only) ----------
create or replace function wipe_restaurant(p_restaurant_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  delete from changes where restaurant_id = p_restaurant_id;
  delete from devices where restaurant_id = p_restaurant_id;
  delete from users where restaurant_id = p_restaurant_id;
  delete from restaurants where id = p_restaurant_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function reset_changes_seq()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  select coalesce(max(seq), 1) into v from changes;
  perform setval(pg_get_serial_sequence('changes', 'seq'), v);
  return jsonb_build_object('ok', true, 'seq', v);
end $$;

revoke all on function wipe_restaurant(text) from public, anon, authenticated;
revoke all on function reset_changes_seq() from public, anon, authenticated;
grant execute on function wipe_restaurant(text) to service_role;
grant execute on function reset_changes_seq() to service_role;
