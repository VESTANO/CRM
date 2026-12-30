begin;

-- Manual WhatsApp test activity only. No payment/invoice/accounting foreign keys.
create table public.crm_payment_receipt_tests (
  id uuid primary key,
  actor uuid not null,
  store_id uuid not null,
  phone_hash text not null check (phone_hash ~ '^[a-f0-9]{64}$'),
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  recipient_mask text not null,
  receipt_number text not null check (char_length(receipt_number) between 1 and 80),
  amount numeric(11,2) not null check (amount > 0 and amount <= 999999999.99),
  payment_date date not null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected','unknown')),
  meta_message_id text,
  error_details jsonb,
  requested_at timestamptz not null default now(),
  finished_at timestamptz,
  check (status <> 'accepted' or nullif(meta_message_id,'') is not null)
);
create unique index crm_payment_receipt_tests_once
  on public.crm_payment_receipt_tests(store_id, phone_hash, lower(receipt_number))
  where status in ('pending','accepted','unknown');
create index crm_payment_receipt_tests_activity on public.crm_payment_receipt_tests(store_id,requested_at desc);
alter table public.crm_payment_receipt_tests enable row level security;
revoke all on public.crm_payment_receipt_tests from public,anon,authenticated;
grant select,insert,update on public.crm_payment_receipt_tests to service_role;

create function public.crm_payment_receipt_test_ready() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$ select true $$;
revoke all on function public.crm_payment_receipt_test_ready() from public,anon,authenticated;
grant execute on function public.crm_payment_receipt_test_ready() to service_role;

create function public.crm_claim_payment_receipt_test(
  p_id uuid, p_actor uuid, p_store uuid, p_phone_hash text, p_payload_hash text, p_recipient_mask text,
  p_receipt_number text, p_amount numeric, p_payment_date date
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare entry public.crm_payment_receipt_tests%rowtype;
begin
  if p_id is null or p_actor is null or p_store is null or p_phone_hash is null
    or p_phone_hash !~ '^[a-f0-9]{64}$' or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$' or p_recipient_mask is null
    or p_receipt_number is null or p_receipt_number !~ '^[A-Za-z0-9][A-Za-z0-9/_ .-]{0,79}$'
    or p_amount is null or p_amount <= 0 or p_amount > 999999999.99
    or p_amount <> round(p_amount,2) or p_payment_date is null then
    raise exception 'Invalid payment receipt test.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(715408,hashtext(p_id::text));
  perform pg_advisory_xact_lock(715409,hashtext(p_store::text||p_phone_hash||lower(p_receipt_number)));
  select * into entry from public.crm_payment_receipt_tests where id=p_id;
  if found then
    if entry.actor<>p_actor or entry.store_id<>p_store or entry.phone_hash<>p_phone_hash
       or entry.payload_hash<>p_payload_hash then
      return jsonb_build_object('outcome','conflict');
    end if;
    return jsonb_build_object('outcome','replay','entry',to_jsonb(entry));
  end if;
  select * into entry from public.crm_payment_receipt_tests
    where store_id=p_store and phone_hash=p_phone_hash and lower(receipt_number)=lower(p_receipt_number)
      and status in ('pending','accepted','unknown');
  if found then
    if entry.payload_hash<>p_payload_hash then return jsonb_build_object('outcome','receipt_conflict'); end if;
    return jsonb_build_object('outcome','replay','entry',to_jsonb(entry));
  end if;
  insert into public.crm_payment_receipt_tests(id,actor,store_id,phone_hash,payload_hash,recipient_mask,receipt_number,amount,payment_date)
    values(p_id,p_actor,p_store,p_phone_hash,p_payload_hash,p_recipient_mask,p_receipt_number,p_amount,p_payment_date) returning * into entry;
  return jsonb_build_object('outcome','claimed','entry',to_jsonb(entry));
end $$;
revoke all on function public.crm_claim_payment_receipt_test(uuid,uuid,uuid,text,text,text,text,numeric,date) from public,anon,authenticated;
grant execute on function public.crm_claim_payment_receipt_test(uuid,uuid,uuid,text,text,text,text,numeric,date) to service_role;

create function public.crm_finish_payment_receipt_test(
  p_id uuid,p_actor uuid,p_store uuid,p_status text,p_message_id text,p_error jsonb
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if p_status is null or p_status not in ('accepted','rejected','unknown')
     or (p_status='accepted' and (nullif(p_message_id,'') is null or char_length(p_message_id)>512)) then
    raise exception 'Invalid receipt test outcome.' using errcode='22023';
  end if;
  update public.crm_payment_receipt_tests set status=p_status,meta_message_id=p_message_id,
    error_details=p_error,finished_at=now()
    where id=p_id and actor=p_actor and store_id=p_store and status='pending';
  return found;
end $$;
revoke all on function public.crm_finish_payment_receipt_test(uuid,uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.crm_finish_payment_receipt_test(uuid,uuid,uuid,text,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
