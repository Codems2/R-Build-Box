-- ===========================================================================
-- Fecha de la factura libre
--
-- Los cobros se pueden hacer un día y la factura sacarse otro, así que la
-- fecha de la factura se elige a mano (cualquier día hasta hoy) en todas las
-- formas de emitir:
--
-- · create_invoice_row deja de exigir que la fecha no sea anterior a la de la
--   última factura de su serie (decisión del box: los números pueden quedar
--   desordenados respecto a las fechas). Se sigue impidiendo una fecha futura.
--   La numeración sigue siendo correlativa y sin huecos.
--
-- · issue_invoice_from_payments(socio, fecha): la factura de las cuotas desde
--   la lista de socios admite fecha. Entran las cuotas sin facturar del mes de
--   esa fecha hasta ese mismo día.
--
-- · month_payments_status mira también el mes anterior, para poder facturar a
--   principios de mes una cuota cobrada a finales del anterior.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Alta de una factura en su serie: sin la comprobación de orden de fechas
-- ---------------------------------------------------------------------------
create or replace function public.create_invoice_row(
  p_prefix text,
  p_kind text,
  p_member_id uuid,
  p_client jsonb,
  p_issue_date date,
  p_lines jsonb,
  p_base numeric,
  p_vat numeric,
  p_total numeric
)
returns public.issued_invoices
language plpgsql
security definer set search_path = public
as $$
declare
  v_vat_rate constant numeric := 21;
  v_today date := (now() at time zone 'Europe/Madrid')::date;
  v_bill public.billing_settings%rowtype;
  v_series text := p_prefix || extract(year from p_issue_date)::int;
  v_number int;
  v_row public.issued_invoices%rowtype;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if p_prefix !~ '^[A-Z]$' or p_kind not in ('box', 'asesoria') then raise exception 'BAD_SERIES'; end if;
  if p_issue_date is null or p_issue_date > v_today then raise exception 'DATE_IN_FUTURE'; end if;

  select * into v_bill from public.billing_settings where id;
  if not found or coalesce(trim(v_bill.issuer_name), '') = '' or coalesce(trim(v_bill.issuer_nif), '') = '' then
    raise exception 'ISSUER_MISSING';
  end if;

  if p_lines is null or jsonb_array_length(p_lines) = 0 then raise exception 'NO_ITEMS'; end if;
  if p_total is null or p_total <= 0 then raise exception 'ZERO_PRICE'; end if;

  -- Numeración correlativa por serie: bloquea su contador mientras se asigna
  insert into public.invoice_series_counters as c (series, last_number)
  values (v_series, 1)
  on conflict (series) do update set last_number = c.last_number + 1
  returning last_number into v_number;

  insert into public.issued_invoices (
    series, number, code, kind, issue_date, member_id, issuer, client, lines,
    vat_rate, base, vat, total, created_by
  ) values (
    v_series, v_number, v_series || '-' || lpad(v_number::text, 5, '0'), p_kind, p_issue_date, p_member_id,
    jsonb_build_object(
      'name', trim(v_bill.issuer_name),
      'nif', upper(trim(v_bill.issuer_nif)),
      'address1', nullif(trim(coalesce(v_bill.issuer_address1, '')), ''),
      'address2', nullif(trim(coalesce(v_bill.issuer_address2, '')), '')
    ),
    p_client,
    p_lines,
    v_vat_rate, p_base, p_vat, p_total, auth.uid()
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.create_invoice_row(text, text, uuid, jsonb, date, jsonb, numeric, numeric, numeric)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Factura de las cuotas de un socio con la fecha elegida (por defecto, hoy)
-- ---------------------------------------------------------------------------
drop function if exists public.issue_invoice_from_payments(uuid);

create or replace function public.issue_invoice_from_payments(
  p_member_id uuid,
  p_issue_date date default null
)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Madrid')::date;
  v_date date := coalesce(p_issue_date, (now() at time zone 'Europe/Madrid')::date);
  v_vat constant numeric := 21;
  v_prof public.profiles%rowtype;
  v_plan public.plans%rowtype;
  v_fee numeric;
  v_e record;
  v_ids uuid[] := '{}';
  v_lines jsonb := '[]'::jsonb;
  v_pago text;
  v_concept text;
  v_detail text;
  v_row public.issued_invoices%rowtype;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if v_date > v_today then raise exception 'DATE_IN_FUTURE'; end if;

  select * into v_prof from public.profiles where id = p_member_id;
  if not found then raise exception 'MEMBER_NOT_FOUND'; end if;
  select * into v_plan from public.plans where id = v_prof.plan_id;
  select default_monthly_fee into v_fee from public.app_settings where id;

  -- Cuotas sin facturar del mes de la fecha elegida, hasta ese día (bloqueadas:
  -- dos admins a la vez no pueden meter la misma cuota en dos facturas)
  for v_e in
    select fe.id, fe.amount, fe.entry_date
    from public.finance_entries fe
    where fe.kind = 'income'
      and fe.issued_invoice_id is null
      and fe.entry_date >= date_trunc('month', v_date)::date
      and fe.entry_date <= v_date
      and (fe.member_id = p_member_id
           or (fe.member_id is null and public.member_for_cuota(fe.concept) = p_member_id))
    order by fe.entry_date, fe.created_at
    for update
  loop
    v_ids := v_ids || v_e.id;
    v_pago := 'Pago del ' || to_char(v_e.entry_date, 'DD/MM/YYYY');

    -- Concepto según lo que paga: su plan, la cuota estándar o una cuota a secas
    if v_plan.id is not null and v_plan.monthly_price = v_e.amount then
      v_concept := public.cap_first(trim(v_plan.name));
      v_detail := concat_ws(' · ', public.cap_first(nullif(trim(coalesce(v_plan.description, '')), '')), v_pago);
    elsif v_plan.id is null and v_e.amount = v_fee then
      v_concept := 'Cuota estándar';
      v_detail := 'Cuota mensual · ' || v_pago;
    else
      v_concept := 'Cuota mensual';
      v_detail := v_pago;
    end if;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'concept', v_concept,
      'detail', v_detail,
      'quantity', 1,
      'unit_price', round(v_e.amount / (1 + v_vat / 100), 4),
      'unit_price_with_vat', v_e.amount,
      'vat_rate', v_vat,
      'base', round(v_e.amount / (1 + v_vat / 100), 2),
      'total', round(v_e.amount, 2)
    ));
  end loop;

  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'NO_PAYMENTS'; end if;
  if array_length(v_ids, 1) > 10 then raise exception 'TOO_MANY_ITEMS'; end if;

  v_row := public.create_issued_invoice(p_member_id, v_date, v_lines);

  update public.finance_entries
  set issued_invoice_id = v_row.id, member_id = p_member_id
  where id = any (v_ids);

  return row_to_json(v_row);
end;
$$;

revoke all on function public.issue_invoice_from_payments(uuid, date) from public;
grant execute on function public.issue_invoice_from_payments(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- Cuotas de cada socio pendientes de facturar: este mes y el anterior
-- ---------------------------------------------------------------------------
create or replace function public.month_payments_status()
returns table (member_id uuid, pending jsonb, invoiced jsonb)
language plpgsql
stable
security definer set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Madrid')::date;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;

  return query
  select f.mid,
         coalesce(
           jsonb_agg(
             jsonb_build_object('id', f.id, 'entry_date', f.entry_date, 'amount', f.amount, 'concept', f.concept)
             order by f.entry_date, f.created_at
           ) filter (where f.issued_invoice_id is null),
           '[]'::jsonb
         ),
         coalesce(jsonb_agg(distinct i.code) filter (where i.code is not null), '[]'::jsonb)
  from (
    select fe.id, fe.amount, fe.concept, fe.entry_date, fe.created_at, fe.issued_invoice_id,
           coalesce(fe.member_id, public.member_for_cuota(fe.concept)) as mid
    from public.finance_entries fe
    where fe.kind = 'income'
      and fe.entry_date >= (date_trunc('month', v_today) - interval '1 month')::date
      and fe.entry_date <= v_today
  ) f
  left join public.issued_invoices i on i.id = f.issued_invoice_id
  where f.mid is not null
  group by f.mid;
end;
$$;

revoke all on function public.month_payments_status() from public;
grant execute on function public.month_payments_status() to authenticated;
