-- A purchase request line that is not ordered yet gets a free-text note saying
-- why ("waiting for price", "supplier out of stock", ...). Purely informational:
-- it never changes the line state, so nothing else reads or depends on it.
alter table public.purchase_request_items
  add column if not exists pending_note text;

-- PM/Admin set or clear the note on an approved request's line. Written as an
-- RPC (like the other line actions) so the role check lives in the database.
create or replace function public.pr_item_set_pending_note(p_item_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := public._billing_current_role();
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if v_role not in ('pm', 'admin') then
    raise exception 'Only PM/Admin can write a note on a request line' using errcode = '42501';
  end if;

  select pr.status into v_status
  from public.purchase_request_items pri
  join public.purchase_requests pr on pr.id = pri.purchase_request_id
  where pri.id = p_item_id;
  if v_status is null then
    raise exception 'Request line not found' using errcode = 'P0002';
  end if;

  update public.purchase_request_items
  set pending_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_item_id;

  return jsonb_build_object('id', p_item_id);
end;
$$;

revoke all on function public.pr_item_set_pending_note(uuid, text) from public, anon;
grant execute on function public.pr_item_set_pending_note(uuid, text) to authenticated;
