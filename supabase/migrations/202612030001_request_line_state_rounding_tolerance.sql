-- A request line counted as fully ordered only when the ordered quantity,
-- converted to the master unit, was >= the requested quantity. Conversion
-- factors are stored rounded (1 ลัง = 24 หลอด is 0.041666666667), so
-- 2 / 0.041666666667 = 47.9999999995 and an order of exactly 2 ลัง for a
-- request of 48 หลอด left the request line "open". Compare with a tolerance of
-- 0.0001 master units (far below any real shortfall).
--
-- Only the comparison changes; everything else is the function as it was.
-- Safe to run twice. Afterwards open lines that already have an order are
-- re-checked.

create or replace function public._pri_line_state(p_pri_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (
      select 1
      from public.purchase_order_item_allocations a
      join public.purchase_order_items poi on poi.id = a.purchase_order_item_id
      join public.purchase_orders po on po.id = poi.purchase_order_id
      where a.purchase_request_item_id = p_pri_id
        and poi.closes_request_line
        and po.status in ('received', 'paid')
    ) or exists (
      select 1
      from public.purchase_request_po_links l
      join public.purchase_order_items poi on poi.id = l.purchase_order_item_id
      join public.purchase_orders po on po.id = poi.purchase_order_id
      where l.purchase_request_item_id = p_pri_id
        and po.status in ('received', 'paid')
    ) then 'arrived'
    when exists (
      select 1
      from public.purchase_order_item_allocations a
      join public.purchase_order_items poi on poi.id = a.purchase_order_item_id
      join public.purchase_orders po on po.id = poi.purchase_order_id
      where a.purchase_request_item_id = p_pri_id
        and poi.closes_request_line
        and po.status <> 'cancelled'
    ) or exists (
      select 1
      from public.purchase_request_po_links l
      join public.purchase_order_items poi on poi.id = l.purchase_order_item_id
      join public.purchase_orders po on po.id = poi.purchase_order_id
      where l.purchase_request_item_id = p_pri_id
        and po.status <> 'cancelled'
    ) then 'ordered'
    when exists (select 1 from public.purchase_order_item_allocations a2 where a2.purchase_request_item_id = p_pri_id)
      and (
        select coalesce(sum(a.quantity_allocated / coalesce(public.unit_factor(pri.material_type_id, poi.unit), 1)), 0)
        from public.purchase_order_item_allocations a
        join public.purchase_order_items poi on poi.id = a.purchase_order_item_id
        join public.purchase_orders po on po.id = poi.purchase_order_id
        join public.purchase_request_items pri on pri.id = a.purchase_request_item_id
        where a.purchase_request_item_id = p_pri_id
          and po.status <> 'cancelled'
      ) >= (
        select pri.quantity_requested / coalesce(public.unit_factor(pri.material_type_id, pri.unit), 1) - 0.0001
        from public.purchase_request_items pri
        where pri.id = p_pri_id
      )
    then case
      when not exists (
        select 1
        from public.purchase_order_item_allocations a
        join public.purchase_order_items poi on poi.id = a.purchase_order_item_id
        join public.purchase_orders po on po.id = poi.purchase_order_id
        where a.purchase_request_item_id = p_pri_id
          and po.status not in ('cancelled', 'received', 'paid')
      ) then 'arrived'
      else 'ordered'
    end
    when exists (
      select 1 from public.purchase_request_item_settlements s where s.purchase_request_item_id = p_pri_id
    ) then 'closed'
    else 'open'
  end;
$$;

select public._pri_resync_material(pri.id)
from public.purchase_request_items pri
where pri.line_status = 'open'
  and exists (select 1 from public.purchase_order_item_allocations a where a.purchase_request_item_id = pri.id);
