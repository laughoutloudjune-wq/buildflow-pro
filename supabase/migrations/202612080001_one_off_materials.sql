-- One-off purchase lines: an item bought once on a PO without adding it to the
-- material list. Each one is a hidden material_types row (is_one_off = true,
-- is_active = false) so every screen that reads a PO line (print, receipts,
-- reports) already shows the typed name. The flag keeps it out of the
-- Settings > materials list; is_active = false keeps it out of pickers and
-- the Stock page.
alter table public.material_types
  add column if not exists is_one_off boolean not null default false;

-- A one-off item never sits in the store: whatever the receipt form says, it
-- goes straight to the plot (destination 'site'), so the in/out pair nets to
-- zero and the cost lands on the plot like any direct-to-site delivery.
create or replace function public._goods_receipt_item_one_off_site()
returns trigger
language plpgsql
as $$
begin
  if exists (
    select 1
    from public.purchase_order_items poi
    join public.material_types mt on mt.id = poi.material_type_id
    where poi.id = new.purchase_order_item_id and mt.is_one_off
  ) then
    new.destination := 'site';
  end if;
  return new;
end;
$$;

drop trigger if exists goods_receipt_items_one_off_site on public.goods_receipt_items;
create trigger goods_receipt_items_one_off_site
  before insert on public.goods_receipt_items
  for each row execute function public._goods_receipt_item_one_off_site();
