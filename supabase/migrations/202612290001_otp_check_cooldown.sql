begin;

-- The OTP and recipient are stored only as keyed hashes. These service-only
-- functions serialize claims and verification attempts across Edge instances.
create table public.crm_otp_check_claims (
  id uuid primary key,
  actor uuid not null,
  store_id uuid not null,
  phone_hash text not null,
  otp_hash text not null,
  requested_at timestamptz not null default now(),
  accepted_at timestamptz,
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  attempts smallint not null default 0 check (attempts between 0 and 3),
  verified_at timestamptz
);
create index crm_otp_check_actor_time on public.crm_otp_check_claims(actor, requested_at desc);
create index crm_otp_check_phone_time on public.crm_otp_check_claims(phone_hash, requested_at desc);
alter table public.crm_otp_check_claims enable row level security;
revoke all on public.crm_otp_check_claims from public, anon, authenticated;
grant select, insert, update on public.crm_otp_check_claims to service_role;

create function public.crm_otp_check_ready() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$ select true $$;
revoke all on function public.crm_otp_check_ready() from public,anon,authenticated;
grant execute on function public.crm_otp_check_ready() to service_role;

create function public.crm_create_otp_check(
  p_id uuid, p_actor uuid, p_store uuid, p_phone_hash text, p_otp_hash text
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if p_id is null or p_actor is null or p_store is null
     or p_phone_hash is null or p_phone_hash !~ '^[a-f0-9]{64}$'
     or p_otp_hash is null or p_otp_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid OTP check claim.' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(715406, hashtext(p_phone_hash));
  perform pg_advisory_xact_lock(715407, hashtext(p_actor::text));
  if exists (select 1 from public.crm_otp_check_claims
             where phone_hash=p_phone_hash and requested_at>now()-interval '60 seconds')
     or exists (select 1 from public.crm_otp_check_claims
                where actor=p_actor and requested_at>now()-interval '60 seconds')
     or (select count(*) from public.crm_otp_check_claims
         where actor=p_actor and requested_at>now()-interval '1 day')>=10 then
    return false;
  end if;

  update public.crm_otp_check_claims set expires_at=now()
    where actor=p_actor and store_id=p_store and phone_hash=p_phone_hash
      and verified_at is null and expires_at>now();
  insert into public.crm_otp_check_claims(id,actor,store_id,phone_hash,otp_hash)
    values(p_id,p_actor,p_store,p_phone_hash,p_otp_hash);
  return true;
end $$;
revoke all on function public.crm_create_otp_check(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.crm_create_otp_check(uuid,uuid,uuid,text,text) to service_role;

create function public.crm_accept_otp_check(p_id uuid, p_actor uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  update public.crm_otp_check_claims
    set accepted_at=now(), expires_at=now()+interval '5 minutes'
    where id=p_id and actor=p_actor and accepted_at is null and verified_at is null;
  return found;
end $$;
revoke all on function public.crm_accept_otp_check(uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_accept_otp_check(uuid,uuid) to service_role;

create function public.crm_verify_otp_check(
  p_id uuid, p_actor uuid, p_store uuid, p_otp_hash text
) returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare entry public.crm_otp_check_claims%rowtype;
begin
  if p_id is null or p_actor is null or p_store is null
     or p_otp_hash is null or p_otp_hash !~ '^[a-f0-9]{64}$' then
    return 'not_found';
  end if;

  select * into entry from public.crm_otp_check_claims
    where id=p_id and actor=p_actor and store_id=p_store and accepted_at is not null
    for update;
  if not found then return 'not_found'; end if;
  if entry.verified_at is not null then return 'already_used'; end if;
  if entry.expires_at<=now() then return 'expired'; end if;
  if entry.attempts>=3 then return 'locked'; end if;

  if entry.otp_hash=p_otp_hash then
    update public.crm_otp_check_claims set verified_at=now() where id=p_id;
    return 'verified';
  end if;
  update public.crm_otp_check_claims set attempts=attempts+1 where id=p_id;
  if entry.attempts>=2 then return 'locked'; end if;
  return 'invalid';
end $$;
revoke all on function public.crm_verify_otp_check(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.crm_verify_otp_check(uuid,uuid,uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
