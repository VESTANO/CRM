begin;

create sequence public.crm_purchase_invoice_sequence;
create table public.crm_purchases (
  id uuid primary key,
  store_id uuid not null references public.crm_stores(id) on delete restrict,
  owner_id uuid not null references public.profiles(id) on delete restrict,
  customer_id bigint references public.crm_customer_records(id) on delete set null,
  manual_client_id bigint references public.crm_manual_clients(id) on delete set null,
  invoice_number text not null unique,
  invoice_date date not null,
  customer_name text not null check(char_length(customer_name) between 1 and 120),
  phone text not null check(phone ~ '^\+91[6-9][0-9]{9}$'),
  total_paise bigint not null check(total_paise between 0 and 99999999999),
  discount_paise bigint not null check(discount_paise>=0 and discount_paise<=total_paise),
  net_paise bigint not null check(net_paise=total_paise-discount_paise),
  paid_paise bigint not null check(paid_paise>=0 and paid_paise<=net_paise),
  balance_paise bigint not null check(balance_paise=net_paise-paid_paise),
  payment_mode text not null check(payment_mode in ('Cash','UPI','Bank Transfer','Card','Credit','Other')),
  payment_status text not null check(payment_status in ('Paid','Partially Paid','Unpaid')),
  consent_confirmed boolean not null,
  send_whatsapp boolean not null,
  request_hash text not null check(request_hash ~ '^[a-f0-9]{64}$'),
  snapshot jsonb not null,
  created_at timestamptz not null default now(),
  check(customer_id is null or manual_client_id is null),
  check(not send_whatsapp or consent_confirmed)
);
create index crm_purchases_store_history on public.crm_purchases(store_id,created_at desc,id);
create index crm_purchases_owner_history on public.crm_purchases(store_id,owner_id,created_at desc);
create table public.crm_purchase_items (
  id bigint generated always as identity primary key,
  purchase_id uuid not null references public.crm_purchases(id) on delete restrict,
  position integer not null check(position between 1 and 200),
  product_name text not null check(char_length(product_name) between 1 and 200),
  quantity numeric(12,3) not null check(quantity>0 and quantity<=1000000),
  unit_price_paise bigint not null check(unit_price_paise between 0 and 99999999999),
  total_paise bigint not null check(total_paise=round(quantity*unit_price_paise) and total_paise between 0 and 99999999999),
  unique(purchase_id,position)
);
create table public.crm_whatsapp_consents (
  store_id uuid not null references public.crm_stores(id) on delete restrict,
  phone text not null check(phone ~ '^\+91[6-9][0-9]{9}$'),
  consented boolean not null default true,
  confirmed_by uuid not null references public.profiles(id) on delete restrict,
  confirmed_at timestamptz not null default now(),
  source text not null default 'purchase_entry',
  primary key(store_id,phone)
);
create table public.crm_purchase_invoice_outbox (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.crm_purchases(id) on delete restrict,
  request_key uuid not null unique,
  requested_by uuid not null references public.profiles(id) on delete restrict,
  status text not null default 'pending' check(status in ('pending','processing','unknown','accepted','sent','delivered','read','failed')),
  meta_message_id text unique,
  error_details jsonb,
  attempt_count integer not null default 0 check(attempt_count between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  processing_at timestamptz,
  accepted_at timestamptz,
  status_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check(status not in ('accepted','sent','delivered','read') or nullif(meta_message_id,'') is not null)
);
create unique index crm_purchase_one_pending_invoice on public.crm_purchase_invoice_outbox(purchase_id) where status in ('pending','processing');
create index crm_purchase_outbox_due on public.crm_purchase_invoice_outbox(created_at) where status='pending';
create index crm_purchase_outbox_history on public.crm_purchase_invoice_outbox(purchase_id,created_at desc);
create table public.crm_purchase_invoice_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.crm_purchase_invoice_outbox(id) on delete restrict,
  message_id text not null,
  status text not null check(status in ('sent','delivered','read','failed')),
  occurred_at timestamptz not null,
  error_details jsonb,
  received_at timestamptz not null default now(),
  unique(message_id,status,occurred_at)
);

alter table public.crm_purchases enable row level security;
alter table public.crm_purchase_items enable row level security;
alter table public.crm_whatsapp_consents enable row level security;
alter table public.crm_purchase_invoice_outbox enable row level security;
alter table public.crm_purchase_invoice_events enable row level security;
revoke all on public.crm_purchases,public.crm_purchase_items,public.crm_whatsapp_consents,public.crm_purchase_invoice_outbox,public.crm_purchase_invoice_events from public,anon,authenticated;
grant select,insert on public.crm_purchases,public.crm_purchase_items to service_role;
grant select,insert,update on public.crm_whatsapp_consents,public.crm_purchase_invoice_outbox to service_role;
grant select,insert on public.crm_purchase_invoice_events to service_role;
grant usage,select on sequence public.crm_purchase_invoice_sequence,public.crm_purchase_items_id_seq,public.crm_purchase_invoice_events_id_seq to service_role;

-- Only the authenticated CRM backend can call these functions. No new browser
-- grants or product catalogue are introduced.
create function public.crm_purchase_actor(p_actor uuid,p_store uuid) returns text
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor public.profiles%rowtype;
begin
  select * into actor from public.profiles where id=p_actor and active;
  if actor.id is null or p_store is null or (actor.role<>'super_admin' and actor.store_id is distinct from p_store)
     or not exists(select 1 from public.crm_stores where id=p_store and coalesce((features->>'sales')::boolean,false)) then
    raise exception 'This purchase workspace is not accessible.' using errcode='42501';
  end if;
  return actor.role;
end $$;
create function public.crm_purchase_document(p_id uuid) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
  select p.snapshot || jsonb_build_object('id',p.id,'ownerId',p.owner_id,'createdAt',p.created_at,
    'paymentStatus',p.payment_status,'consentConfirmed',p.consent_confirmed,
    'currentConsent',coalesce((select c.consented from public.crm_whatsapp_consents c where c.store_id=p.store_id and c.phone=p.phone),false),
    'whatsapp',coalesce((select jsonb_build_object('jobId',j.id,'status',j.status,'messageId',j.meta_message_id,
      'error',j.error_details,'createdAt',j.created_at,'acceptedAt',j.accepted_at,'statusAt',j.status_at)
      from public.crm_purchase_invoice_outbox j where j.purchase_id=p.id order by j.created_at desc,j.id desc limit 1),
      jsonb_build_object('status','not_sent')),
    'deliveryAttempts',coalesce((select jsonb_agg(a.doc order by a.created_at desc) from (
      select j.created_at,jsonb_build_object('id',j.id,'status',j.status,'messageId',j.meta_message_id,'error',j.error_details,'createdAt',j.created_at,'statusAt',j.status_at) as doc
      from public.crm_purchase_invoice_outbox j where j.purchase_id=p.id order by j.created_at desc limit 20
    ) a),'[]'::jsonb)) from public.crm_purchases p where p.id=p_id
$$;
create function public.crm_get_purchase(p_actor uuid,p_store uuid,p_id uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor_role text; purchase public.crm_purchases%rowtype;
begin
  actor_role:=public.crm_purchase_actor(p_actor,p_store);
  select * into purchase from public.crm_purchases where id=p_id and store_id=p_store
    and (actor_role in ('admin','super_admin') or owner_id=p_actor);
  if not found then raise exception 'Purchase not found.' using errcode='P0002'; end if;
  return public.crm_purchase_document(p_id);
end $$;
create function public.crm_list_purchases(p_actor uuid,p_store uuid,p_page integer default 1,p_query text default '') returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor_role text; total bigint; docs jsonb; page_number integer:=greatest(1,least(coalesce(p_page,1),100000));
begin
  actor_role:=public.crm_purchase_actor(p_actor,p_store);
  if char_length(coalesce(p_query,''))>80 then raise exception 'Search is too long.' using errcode='22023'; end if;
  select count(*) into total from public.crm_purchases p where p.store_id=p_store
    and (actor_role in ('admin','super_admin') or p.owner_id=p_actor)
    and position(lower(trim(coalesce(p_query,''))) in lower(p.invoice_number||' '||p.customer_name||' '||p.phone))>0;
  select coalesce(jsonb_agg(public.crm_purchase_document(q.id) order by q.created_at desc,q.id desc),'[]'::jsonb) into docs from (
    select p.id,p.created_at from public.crm_purchases p where p.store_id=p_store
      and (actor_role in ('admin','super_admin') or p.owner_id=p_actor)
      and position(lower(trim(coalesce(p_query,''))) in lower(p.invoice_number||' '||p.customer_name||' '||p.phone))>0
    order by p.created_at desc,p.id desc limit 20 offset (page_number-1)*20
  ) q;
  return jsonb_build_object('results',docs,'total',total,'page',page_number,'pageSize',20);
end $$;

create function public.crm_create_purchase(p_actor uuid,p_store uuid,p_id uuid,p_hash text,p_values jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor_role text; existing public.crm_purchases%rowtype; item jsonb; lines jsonb:='[]'; invoice_serial text;
  total bigint:=0; line_total numeric; qty numeric; price bigint; discount bigint; paid bigint; net bigint;
  customer_name text; v_phone text; invoice_date date; mode text; invoice_number text; snapshot jsonb; idx integer:=0;
  consent boolean; send_invoice boolean; customer_id bigint; client_id bigint;
begin
  actor_role:=public.crm_purchase_actor(p_actor,p_store);
  if p_id is null or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_values)<>'object' then raise exception 'Invalid purchase request.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(715410,hashtext(p_id::text));
  select * into existing from public.crm_purchases where id=p_id;
  if found then
    if existing.owner_id<>p_actor or existing.store_id<>p_store or existing.request_hash<>p_hash then raise exception 'This submission ID was already used for another purchase.' using errcode='PT409'; end if;
    return public.crm_purchase_document(p_id)||jsonb_build_object('replayed',true);
  end if;
  customer_name:=p_values->>'customerName'; v_phone:=p_values->>'phone'; invoice_date:=(p_values->>'invoiceDate')::date; mode:=p_values->>'paymentMode';
  if customer_name is null or char_length(trim(customer_name)) not between 1 and 120 or customer_name ~ '[[:cntrl:]]'
    or v_phone is null or v_phone !~ '^\+91[6-9][0-9]{9}$' or invoice_date is null
    or mode is null or mode not in ('Cash','UPI','Bank Transfer','Card','Credit','Other')
    or jsonb_typeof(p_values->'items') is distinct from 'array' then raise exception 'Invalid customer or invoice details.' using errcode='22023'; end if;
  if jsonb_array_length(p_values->'items') not between 1 and 200 then raise exception 'Enter between one and 200 products.' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(p_values->'items') loop
    idx:=idx+1;
    if jsonb_typeof(item)<>'object' or char_length(trim(coalesce(item->>'name',''))) not between 1 and 200 or item->>'name' ~ '[[:cntrl:]]'
      or coalesce(item->>'quantity','') !~ '^[0-9]+(\.[0-9]{1,3})?$' or coalesce(item->>'unitPricePaise','') !~ '^[0-9]+$' then
      raise exception 'Invalid product details.' using errcode='22023'; end if;
    qty:=(item->>'quantity')::numeric; price:=(item->>'unitPricePaise')::bigint;
    if qty<=0 or qty>1000000 or price<0 or price>99999999999 then raise exception 'Invalid quantity or unit price.' using errcode='22023'; end if;
    line_total:=round(qty*price);
    if line_total>99999999999 or total+line_total>99999999999 then raise exception 'The invoice total is too large.' using errcode='22023'; end if;
    total:=total+line_total::bigint;
    lines:=lines||jsonb_build_array(jsonb_build_object('position',idx,'name',item->>'name','quantity',qty::text,'unitPricePaise',price,'totalPaise',line_total::bigint));
  end loop;
  if coalesce(p_values->>'discountPaise','') !~ '^[0-9]+$' or coalesce(p_values->>'paidPaise','') !~ '^[0-9]+$'
    or jsonb_typeof(p_values->'consentConfirmed') is distinct from 'boolean' or jsonb_typeof(p_values->'sendWhatsapp') is distinct from 'boolean' then
    raise exception 'Invalid payment or consent details.' using errcode='22023'; end if;
  discount:=(p_values->>'discountPaise')::bigint; paid:=(p_values->>'paidPaise')::bigint; net:=total-discount;
  if discount<0 or discount>total or paid<0 or paid>net then raise exception 'Discount or payment exceeds the invoice amount.' using errcode='22023'; end if;
  consent:=(p_values->>'consentConfirmed')::boolean; send_invoice:=(p_values->>'sendWhatsapp')::boolean;
  if send_invoice and not consent then raise exception 'Customer consent is required before sending an invoice.' using errcode='22023'; end if;
  customer_id:=nullif(p_values->>'customerId','')::bigint; client_id:=nullif(p_values->>'manualClientId','')::bigint;
  if customer_id is not null and client_id is not null then raise exception 'Link only one customer.' using errcode='22023'; end if;
  if customer_id is not null and not exists(select 1 from public.crm_customer_records r join public.crm_datasets d on d.id=r.dataset_id where r.id=customer_id and d.store_id=p_store and (actor_role in ('admin','super_admin') or d.owner_id=p_actor)) then raise exception 'Customer not accessible.' using errcode='42501'; end if;
  if client_id is not null and not exists(select 1 from public.crm_manual_clients c where c.id=client_id and c.store_id=p_store and (actor_role in ('admin','super_admin') or c.owner_id=p_actor)) then raise exception 'Customer not accessible.' using errcode='42501'; end if;
  invoice_serial:=nextval('public.crm_purchase_invoice_sequence')::text;
  invoice_number:='INV-'||to_char(invoice_date,'YYYYMMDD')||'-'||lpad(invoice_serial,greatest(8,length(invoice_serial)),'0');
  snapshot:=jsonb_build_object('customerName',customer_name,'phone',v_phone,'invoiceNumber',invoice_number,'invoiceDate',invoice_date,
    'items',lines,'totalPaise',total,'discountPaise',discount,'netPaise',net,'paidPaise',paid,'balancePaise',net-paid,'paymentMode',mode);
  insert into public.crm_purchases(id,store_id,owner_id,customer_id,manual_client_id,invoice_number,invoice_date,customer_name,phone,total_paise,discount_paise,net_paise,paid_paise,balance_paise,payment_mode,payment_status,consent_confirmed,send_whatsapp,request_hash,snapshot)
    values(p_id,p_store,p_actor,customer_id,client_id,invoice_number,invoice_date,customer_name,v_phone,total,discount,net,paid,net-paid,mode,
      case when paid=net then 'Paid' when paid=0 then 'Unpaid' else 'Partially Paid' end,consent,send_invoice,p_hash,snapshot);
  insert into public.crm_purchase_items(purchase_id,position,product_name,quantity,unit_price_paise,total_paise)
    select p_id,(x->>'position')::integer,x->>'name',(x->>'quantity')::numeric,(x->>'unitPricePaise')::bigint,(x->>'totalPaise')::bigint from jsonb_array_elements(lines) x;
  if consent then
    insert into public.crm_whatsapp_consents(store_id,phone,confirmed_by) values(p_store,v_phone,p_actor)
      on conflict(store_id,phone) do update set consented=true,confirmed_by=excluded.confirmed_by,confirmed_at=now() where not crm_whatsapp_consents.consented;
  end if;
  if send_invoice then insert into public.crm_purchase_invoice_outbox(purchase_id,request_key,requested_by) values(p_id,p_id,p_actor); end if;
  return public.crm_purchase_document(p_id)||jsonb_build_object('replayed',false);
end $$;

create function public.crm_resend_purchase_invoice(p_actor uuid,p_store uuid,p_purchase uuid,p_request uuid,p_confirmed boolean,p_consent boolean default false) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare doc jsonb; existing public.crm_purchase_invoice_outbox%rowtype; latest public.crm_purchase_invoice_outbox%rowtype; phone_number text;
begin
  doc:=public.crm_get_purchase(p_actor,p_store,p_purchase);
  if p_confirmed is distinct from true or p_request is null then raise exception 'Confirm before resending the saved invoice.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(715411,hashtext(p_purchase::text));
  select * into existing from public.crm_purchase_invoice_outbox where request_key=p_request;
  if found then
    if existing.purchase_id<>p_purchase or existing.requested_by<>p_actor then raise exception 'This resend ID was already used.' using errcode='PT409'; end if;
    return public.crm_purchase_document(p_purchase)||jsonb_build_object('replayed',true);
  end if;
  phone_number:=doc->>'phone';
  if p_consent is true then
    insert into public.crm_whatsapp_consents(store_id,phone,confirmed_by,source) values(p_store,phone_number,p_actor,'manual_invoice_resend')
      on conflict(store_id,phone) do update set consented=true,confirmed_by=excluded.confirmed_by,confirmed_at=now(),source=excluded.source where not crm_whatsapp_consents.consented;
  end if;
  if not exists(select 1 from public.crm_whatsapp_consents where store_id=p_store and phone=phone_number and consented) then raise exception 'Customer consent is not on file.' using errcode='22023'; end if;
  select * into latest from public.crm_purchase_invoice_outbox where purchase_id=p_purchase order by created_at desc,id desc limit 1;
  if found and (latest.status in ('pending','processing') or latest.created_at>now()-interval '60 seconds') then raise exception 'An invoice request is pending or was made less than 60 seconds ago.' using errcode='PT429'; end if;
  insert into public.crm_purchase_invoice_outbox(purchase_id,request_key,requested_by) values(p_purchase,p_request,p_actor);
  return public.crm_purchase_document(p_purchase)||jsonb_build_object('replayed',false);
end $$;

create function public.crm_claim_purchase_invoice_jobs(p_limit integer default 5,p_job uuid default null)
returns setof public.crm_purchase_invoice_outbox language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  -- A crashed worker may already have contacted Meta. Expiry is not permission
  -- to resend: reserve the ambiguous outcome for a confirmed manual resend.
  update public.crm_purchase_invoice_outbox set status='unknown',error_details=jsonb_build_object('message','Delivery outcome is unconfirmed after a worker interruption. Check WhatsApp before a manual resend.'),finished_at=now()
    where status='processing' and processing_at<now()-interval '2 minutes';
  return query with due as (
    select j.id from public.crm_purchase_invoice_outbox j join public.crm_purchases p on p.id=j.purchase_id
    join public.crm_stores s on s.id=p.store_id
    where j.status='pending' and j.next_attempt_at<=now() and j.attempt_count<3 and (p_job is null or j.id=p_job) and coalesce((s.features->>'sales')::boolean,false)
    order by j.created_at,j.id limit least(greatest(coalesce(p_limit,5),1),10) for update of j skip locked
  ) update public.crm_purchase_invoice_outbox j set status='processing',processing_at=now(),claim_token=gen_random_uuid(),attempt_count=j.attempt_count+1
    from due where j.id=due.id returning j.*;
end $$;
create function public.crm_finish_purchase_invoice_job(p_job uuid,p_claim uuid,p_status text,p_message_id text,p_error jsonb) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if p_status is null or p_status not in ('pending','accepted','failed','unknown') or (p_status='accepted' and (nullif(p_message_id,'') is null or char_length(p_message_id)>512)) then raise exception 'Invalid invoice delivery outcome.' using errcode='22023'; end if;
  update public.crm_purchase_invoice_outbox set
    status=case when status in ('sent','delivered','read') then status when p_status='pending' and attempt_count>=3 then 'failed' else p_status end,
    meta_message_id=coalesce(meta_message_id,p_message_id),error_details=case when status in ('delivered','read') then null else p_error end,
    accepted_at=case when p_status='accepted' then coalesce(accepted_at,now()) else accepted_at end,finished_at=now(),
    next_attempt_at=case when p_status='pending' then now()+interval '1 minute'*greatest(attempt_count,1) else next_attempt_at end
    where id=p_job and claim_token=p_claim and status in ('processing','unknown','sent','delivered','read');
  return found;
end $$;

create function public.crm_apply_purchase_invoice_status(p_message text,p_job uuid,p_recipient text,p_status text,p_at timestamptz,p_error jsonb) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare job public.crm_purchase_invoice_outbox%rowtype; expected_phone text; changed integer;
begin
  if p_message is null or char_length(p_message) not between 1 and 512 or p_status is null or p_status not in ('sent','delivered','read','failed') or p_at is null then return false; end if;
  select * into job from public.crm_purchase_invoice_outbox where meta_message_id=p_message or (p_job is not null and id=p_job and meta_message_id is null and status in ('processing','unknown')) for update;
  if not found then return false; end if;
  select replace(phone,'+','') into expected_phone from public.crm_purchases where id=job.purchase_id;
  if expected_phone is distinct from p_recipient then return false; end if;
  insert into public.crm_purchase_invoice_events(job_id,message_id,status,occurred_at,error_details) values(job.id,p_message,p_status,p_at,p_error) on conflict(message_id,status,occurred_at) do nothing;
  get diagnostics changed=row_count;
  if changed=0 then return false; end if;
  update public.crm_purchase_invoice_outbox set meta_message_id=p_message,
    status=case when status='read' then 'read' when status='delivered' and p_status<>'read' then 'delivered'
      when status_at is not null and p_at<status_at and p_status in ('sent','failed') then status
      when status='sent' and p_status='sent' then 'sent' else p_status end,
    status_at=case when status_at is null or p_at>status_at then p_at else status_at end,
    error_details=case when status in ('delivered','read') or p_status in ('delivered','read') then null else p_error end
    where id=job.id;
  return true;
end $$;

create function public.crm_purchase_invoice_ready() returns boolean language sql stable security invoker set search_path=public,pg_temp as $$ select true $$;
revoke all on function public.crm_purchase_actor(uuid,uuid),public.crm_purchase_document(uuid),public.crm_get_purchase(uuid,uuid,uuid),public.crm_list_purchases(uuid,uuid,integer,text),public.crm_create_purchase(uuid,uuid,uuid,text,jsonb),public.crm_resend_purchase_invoice(uuid,uuid,uuid,uuid,boolean,boolean),public.crm_claim_purchase_invoice_jobs(integer,uuid),public.crm_finish_purchase_invoice_job(uuid,uuid,text,text,jsonb),public.crm_apply_purchase_invoice_status(text,uuid,text,text,timestamptz,jsonb),public.crm_purchase_invoice_ready() from public,anon,authenticated;
grant execute on function public.crm_purchase_actor(uuid,uuid),public.crm_purchase_document(uuid),public.crm_get_purchase(uuid,uuid,uuid),public.crm_list_purchases(uuid,uuid,integer,text),public.crm_create_purchase(uuid,uuid,uuid,text,jsonb),public.crm_resend_purchase_invoice(uuid,uuid,uuid,uuid,boolean,boolean),public.crm_claim_purchase_invoice_jobs(integer,uuid),public.crm_finish_purchase_invoice_job(uuid,uuid,text,text,jsonb),public.crm_apply_purchase_invoice_status(text,uuid,text,text,timestamptz,jsonb),public.crm_purchase_invoice_ready() to service_role;

-- Reuse the existing CRM scheduler's Vault entries without copying credentials
-- into source, cron command text, application logs or browser configuration.
create schema if not exists crm_private;
revoke all on schema crm_private from public,anon,authenticated;
create function crm_private.invoke_purchase_invoice_dispatch() returns bigint
language plpgsql security invoker set search_path=public,extensions,pg_temp as $$
declare project_url text; service_key text; dispatch_token text; request_id bigint;
begin
  if not exists(select 1 from public.crm_purchase_invoice_outbox where status in ('pending','processing')) then return null; end if;
  select decrypted_secret into project_url from vault.decrypted_secrets where name='crm_reminder_project_url';
  select decrypted_secret into service_key from vault.decrypted_secrets where name='crm_reminder_service_key';
  select decrypted_secret into dispatch_token from vault.decrypted_secrets where name='crm_reminder_dispatch_token';
  if project_url is null or service_key is null or dispatch_token is null then return null; end if;
  select net.http_post(url:=project_url||'/functions/v1/crm-api/internal/purchase-invoice-dispatch',
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||service_key,'X-Reminder-Dispatch-Token',dispatch_token),body:='{}'::jsonb,timeout_milliseconds:=120000) into request_id;
  return request_id;
end $$;
revoke all on function crm_private.invoke_purchase_invoice_dispatch() from public,anon,authenticated,service_role;
do $purchase_cron$
begin
  if exists(select 1 from pg_extension where extname='pg_cron') and exists(select 1 from pg_extension where extname='pg_net') then
    execute $schedule$select cron.schedule('crm-purchase-invoice-dispatch','* * * * *','select crm_private.invoke_purchase_invoice_dispatch();')$schedule$;
  end if;
end $purchase_cron$;
notify pgrst,'reload schema';
commit;
