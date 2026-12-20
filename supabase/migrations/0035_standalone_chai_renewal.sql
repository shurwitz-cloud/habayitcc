-- Leave all existing payment dates and rows in place. This optional anchor
-- records the start of a new coverage period separately from receipt date.
alter table public.payments add column if not exists coverage_starts_at timestamptz;

comment on column public.payments.coverage_starts_at is
  'Optional start of prepaid Chai coverage, separate from the actual paid_at. Null preserves legacy behavior.';

create or replace function public.record_standalone_chai_renewal(
  p_id uuid, p_partner_id uuid, p_email text, p_monthly numeric, p_amount numeric,
  p_paid_at timestamptz, p_method text, p_months integer, p_starts_at timestamptz,
  p_expected_ledger jsonb, p_expected_partner jsonb, p_audit jsonb
) returns text
language plpgsql security invoker set search_path = ''
as $$
declare
  partner public.chai_partners%rowtype;
begin
  if p_id is null or p_paid_at is null or p_starts_at is null or p_starts_at < p_paid_at
    or p_monthly is null or p_monthly <= 0 or p_amount is null or p_months is null
    or p_months < 1 or p_months > 36 or p_amount <> p_monthly * p_months
    or p_method is null or p_method not in ('Zelle','Cash','Check')
    or coalesce(jsonb_typeof(p_expected_ledger),'null') <> 'array'
    or coalesce(jsonb_typeof(p_expected_partner),'null') <> 'object'
    or coalesce(jsonb_typeof(p_audit),'null') <> 'object' then
    return 'invalid';
  end if;

  -- Serialize submissions on this existing partner. No partner is changed.
  select * into partner from public.chai_partners where id = p_partner_id for update;
  if not found or partner.status <> 'active' or p_email is null or lower(partner.email) <> p_email
    or partner.monthly_amount is distinct from p_monthly
    or partner.first_name is distinct from p_expected_partner->>'first_name'
    or partner.last_name is distinct from p_expected_partner->>'last_name'
    or partner.company is distinct from p_expected_partner->>'company'
    or partner.stripe_subscription_id is distinct from p_expected_partner->>'stripe_subscription_id' then
    return 'stale';
  end if;

  if exists (select from public.payments where id = p_id or (
      source_type = 'chai_partner' and source_id = p_partner_id and amount = p_amount
      and (coalesce(paid_at,created_at) at time zone 'America/New_York')::date =
          (p_paid_at at time zone 'America/New_York')::date)) then
    return 'duplicate';
  end if;

  -- Reject a stale preview if a payment row was added, removed, or edited.
  if exists (
    with expected as (
      select * from jsonb_to_recordset(p_expected_ledger) as s(id uuid, amount numeric,
        paid_at timestamptz, created_at timestamptz, status text, coverage_months integer,
        coverage_starts_at timestamptz, stripe_payment_intent_id text)
    ), actual as (
      select id, amount, paid_at, created_at, status, coverage_months, coverage_starts_at, stripe_payment_intent_id
      from public.payments where source_type = 'chai_partner' and source_id = p_partner_id
    )
    (select * from expected except select * from actual)
    union all
    (select * from actual except select * from expected)
  ) then return 'stale'; end if;

  -- Ledger record and private audit are committed together or not at all.
  insert into public.payments (id,source_type,source_id,amount,status,paid_at,payment_method,
    coverage_months,coverage_starts_at,stripe_payment_intent_id)
    values (p_id,'chai_partner',p_partner_id,p_amount,'succeeded',p_paid_at,p_method,
      p_months,p_starts_at,'manual-chai-renewal-' || lower(p_method) || '-' || p_id::text);
  insert into public.form_submissions (form_type,source_id,email,payload)
    values ('standalone_chai_renewal',p_id,p_email,p_audit);
  return 'saved';
exception when unique_violation then
  return 'duplicate';
end;
$$;

revoke all on function public.record_standalone_chai_renewal(uuid,uuid,text,numeric,numeric,timestamptz,text,integer,timestamptz,jsonb,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.record_standalone_chai_renewal(uuid,uuid,text,numeric,numeric,timestamptz,text,integer,timestamptz,jsonb,jsonb,jsonb) to service_role;
