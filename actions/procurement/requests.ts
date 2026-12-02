'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { requireModuleAccess } from '@/lib/auth/route-access'
import { requireAuthRole } from '@/actions/_shared/user-role'
import { translateError as translatePrError } from '@/lib/errors'
import { isOpenLine, requestLineUnit } from '@/lib/procurement/requestQuantities'
import { allocationsToOrderLines, buildFulfillmentLinks, type RawRequestAllocation } from '@/lib/procurement/allocationTrace'
import type { PurchaseRequest, PurchaseRequestStatus, SettlementReason } from '@/lib/types/procurement'

const SELECT_WITH_RELATIONS = `
  *,
  projects (name),
  plots!purchase_requests_plot_id_fkey (name),
  plot_groups (name),
  purchase_request_plots (plot_id, plots (name)),
  requester:profiles!purchase_requests_requested_by_fkey (full_name, email),
  reviewer:profiles!purchase_requests_reviewed_by_fkey (full_name, email),
  purchase_request_items (
    *,
    material_types!purchase_request_items_material_type_id_fkey (*),
    boq_master (item_name),
    purchase_request_item_settlements (
      *,
      settler:profiles!purchase_request_item_settlements_settled_by_fkey (full_name, email)
    ),
    purchase_request_po_links (
      id, source, purchase_order_item_id,
      purchase_order_items (
        id, unit, quantity_ordered, quantity_received,
        material_types (name, unit),
        purchase_orders (id, po_no, status, suppliers (name))
      )
    ),
    purchase_order_item_allocations (
      id,
      quantity_allocated,
      purchase_order_items (
        id, unit, quantity_ordered, quantity_received, closes_request_line, material_type_id,
        material_types (name, unit),
        purchase_orders (id, po_no, status, suppliers (name))
      )
    )
  ),
  purchase_orders (po_no, status)
`

/** Rebuilds each request line's `purchase_order_items` (the shape every
 * quantity helper in lib/procurement/requestQuantities.ts reads) and its
 * `fulfillment` (every linked PO with the actual PO material, supplier and
 * this line's allocated / received / outstanding quantity) from the line's
 * allocations. The request line's own material stays what was requested. */
function mapRequestAllocations(request: PurchaseRequest): PurchaseRequest {
  return {
    ...request,
    purchase_request_items: (request.purchase_request_items || []).map((item) => {
      const raw = ((item as unknown as { purchase_order_item_allocations?: RawRequestAllocation[] }).purchase_order_item_allocations ||
        []) as RawRequestAllocation[]
      return {
        ...item,
        purchase_order_items: allocationsToOrderLines(raw),
        fulfillment: buildFulfillmentLinks(item, raw),
      }
    }),
  }
}

/** Attaches the name of each line's ORIGINAL requested material (kept as
 * history when purchasing's material replaced it) - one lookup for the whole
 * batch. A plain lookup rather than an embed, because the history column has
 * no foreign key (see 202610070001). Fulfilment links are rebuilt with it so
 * "ขอไว้" shows the original ask. */
async function withOriginalMaterials(
  supabase: Awaited<ReturnType<typeof createClient>>,
  requests: PurchaseRequest[]
): Promise<PurchaseRequest[]> {
  const ids = Array.from(
    new Set(
      requests.flatMap((r) => (r.purchase_request_items || []).map((i) => i.original_material_type_id).filter((v): v is number => v != null))
    )
  )
  if (ids.length === 0) return requests
  const { data, error } = await supabase.from('material_types').select('id, name').in('id', ids)
  if (error) throw new Error(error.message)
  const names = new Map((data || []).map((m) => [m.id as number, m.name as string]))
  return requests.map((r) => ({
    ...r,
    purchase_request_items: (r.purchase_request_items || []).map((item) => {
      const name = item.original_material_type_id != null ? names.get(item.original_material_type_id) : undefined
      if (!name) return item
      const raw = (item as unknown as { purchase_order_item_allocations?: RawRequestAllocation[] }).purchase_order_item_allocations || []
      const withOriginal = { ...item, original_material: { name } }
      return { ...withOriginal, fulfillment: buildFulfillmentLinks(withOriginal, raw) }
    }),
  }))
}

export type PurchaseRequestFilters = {
  projectId?: string
  status?: PurchaseRequestStatus
}

export async function getPurchaseRequests(filters: PurchaseRequestFilters = {}): Promise<PurchaseRequest[]> {
  await requireModuleAccess('procurement')
  const supabase = await createClient()

  let query = supabase.from('purchase_requests').select(SELECT_WITH_RELATIONS).order('created_at', { ascending: false })
  if (filters.projectId) query = query.eq('project_id', filters.projectId)
  if (filters.status) query = query.eq('status', filters.status)

  const { data, error } = await query
  if (error) throw new Error(error.message)
  return withOriginalMaterials(supabase, ((data as unknown as PurchaseRequest[]) || []).map(mapRequestAllocations))
}

export async function getPurchaseRequestById(id: string): Promise<PurchaseRequest | null> {
  await requireModuleAccess('procurement')
  const supabase = await createClient()
  const { data, error } = await supabase.from('purchase_requests').select(SELECT_WITH_RELATIONS).eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const [request] = await withOriginalMaterials(supabase, [mapRequestAllocations(data as unknown as PurchaseRequest)])
  return request
}

/** For printing several requests as one combined PDF - one round trip for
 * the whole batch rather than one per request. Ordered by pr_no so the
 * combined document reads the same regardless of selection order. */
export async function getPurchaseRequestsByIds(ids: string[]): Promise<PurchaseRequest[]> {
  await requireModuleAccess('procurement')
  if (ids.length === 0) return []
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('purchase_requests')
    .select(SELECT_WITH_RELATIONS)
    .in('id', ids)
    .order('pr_no', { ascending: true })
  if (error) throw new Error(error.message)
  return withOriginalMaterials(supabase, ((data as unknown as PurchaseRequest[]) || []).map(mapRequestAllocations))
}

/** BOQ job options for the request form's per-line "สำหรับงาน" picker -
 * every boq_master row belonging to any of the given plots' house models,
 * deduped. Empty until a plot scope resolving to concrete plots is picked
 * (no plots -> no house model -> nothing to link to). */
export async function getBoqJobOptionsForPlots(plotIds: string[]): Promise<{ id: string; item_name: string; label: string }[]> {
  // Shared with the foreman purchase-request form (W-01) - just BOQ item
  // names, no prices, so 'foreman' is safe to let through too.
  await requireModuleAccess(['procurement', 'foreman'])
  if (plotIds.length === 0) return []
  const supabase = await createClient()

  const { data: plots, error: plotsError } = await supabase.from('plots').select('house_model_id').in('id', plotIds)
  if (plotsError) throw new Error(plotsError.message)

  const houseModelIds = Array.from(new Set((plots || []).map((p) => p.house_model_id).filter((id): id is string => Boolean(id))))
  if (houseModelIds.length === 0) return []

  const { data: jobs, error: jobsError } = await supabase
    .from('boq_master')
    .select('id, item_name, unit, house_models (name)')
    .in('house_model_id', houseModelIds)
    .order('item_name')
  if (jobsError) throw new Error(jobsError.message)

  // Plots of different house models each bring their own BOQ rows, and many
  // share a job name ("งานปูกระเบื้อง" exists in most models), so a bare name
  // list shows the same job several times. Tell them apart by house model
  // when more than one is in scope, then by unit, then by a running number
  // for the few genuine double rows inside one model.
  type JobRow = { id: string; item_name: string; unit: string | null; house_models: { name: string } | { name: string }[] | null }
  const rows = ((jobs || []) as unknown as JobRow[]).map((j) => ({
    id: j.id,
    item_name: j.item_name,
    unit: j.unit,
    model: (Array.isArray(j.house_models) ? j.house_models[0]?.name : j.house_models?.name) || '',
  }))
  const multiModel = houseModelIds.length > 1
  const withModel = rows.map((r) => ({ ...r, label: multiModel && r.model ? `${r.item_name} · ${r.model}` : r.item_name }))
  const countOf = (label: string) => withModel.filter((r) => r.label === label).length
  const withUnit = withModel.map((r) => (countOf(r.label) > 1 && r.unit ? { ...r, label: `${r.label} (${r.unit})` } : r))
  const seen = new Map<string, number>()
  return withUnit.map((r) => {
    const n = (seen.get(r.label) || 0) + 1
    seen.set(r.label, n)
    const total = withUnit.filter((x) => x.label === r.label).length
    return { id: r.id, item_name: r.item_name, label: total > 1 ? `${r.label} #${n}` : r.label }
  })
}

export async function createPurchaseRequest(input: {
  project_id: string
  plot_id?: string | null
  plot_group_id?: string | null
  /** Ad-hoc multi-plot selection - when non-empty, wins over plot_id/
   * plot_group_id (both are forced null server-side). */
  plot_ids?: string[]
  note?: string
  needed_by_date?: string
  items: { material_type_id: number; quantity_requested: number; note?: string; boq_id?: string | null; purpose?: string | null; unit?: string | null }[]
}): Promise<{ id: string; pr_no: string } | { error: string }> {
  try {
    await requireModuleAccess('procurement')
    const supabase = await createClient()

    if (!input.project_id) throw new Error('Project is required')
    const items = input.items.filter((i) => i.material_type_id && Number(i.quantity_requested) > 0)
    if (items.length === 0) throw new Error('At least one material line is required')

    const { data, error } = await supabase.rpc('pr_create', {
      p_payload: {
        project_id: input.project_id,
        plot_id: input.plot_id || null,
        plot_group_id: input.plot_group_id || null,
        plot_ids: input.plot_ids && input.plot_ids.length > 0 ? input.plot_ids : [],
        note: input.note?.trim() || null,
        needed_by_date: input.needed_by_date || null,
        items,
      },
    })

    if (error) throw new Error(error.message)
    revalidatePath('/dashboard/procurement/requests')
    return data as { id: string; pr_no: string }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'ส่งคำขอซื้อไม่สำเร็จ') }
  }
}

export async function updatePurchaseRequest(
  id: string,
  input: {
    project_id: string
    plot_id?: string | null
    plot_group_id?: string | null
    plot_ids?: string[]
    note?: string
    needed_by_date?: string
    items: { material_type_id: number; quantity_requested: number; note?: string; boq_id?: string | null; purpose?: string | null; unit?: string | null }[]
  }
): Promise<{ id: string; pr_no: string } | { error: string }> {
  try {
    await requireModuleAccess('procurement')
    const supabase = await createClient()

    if (!input.project_id) throw new Error('Project is required')
    const items = input.items.filter((i) => i.material_type_id && Number(i.quantity_requested) > 0)
    if (items.length === 0) throw new Error('At least one material line is required')

    const { data, error } = await supabase.rpc('pr_update', {
      p_id: id,
      p_payload: {
        project_id: input.project_id,
        plot_id: input.plot_id || null,
        plot_group_id: input.plot_group_id || null,
        plot_ids: input.plot_ids && input.plot_ids.length > 0 ? input.plot_ids : [],
        note: input.note?.trim() || null,
        needed_by_date: input.needed_by_date || null,
        items,
      },
    })

    if (error) throw new Error(error.message)
    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${id}`)
    return data as { id: string; pr_no: string }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'Failed to update purchase request') }
  }
}

export async function approvePurchaseRequest(id: string): Promise<{ ok: true } | { error: string }> {
  try {
    await requireAuthRole(['admin', 'pm'], 'Only PM/Admin can approve a purchase request')
    const supabase = await createClient()
    const { error } = await supabase.rpc('pr_approve', { p_id: id })
    if (error) return { error: translatePrError(error.message) }
    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${id}`)
    return { ok: true }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'อนุมัติไม่สำเร็จ') }
  }
}

/** Withdraw (the requester, while it waits for review) or cancel (PM/Admin,
 * before anything is ordered) a request. Refused by the database while an order
 * is linked, so a cancelled request never hides spend. */
export async function cancelPurchaseRequest(id: string, reason?: string): Promise<{ ok: true } | { error: string }> {
  try {
    await requireModuleAccess(['procurement', 'foreman'])
    const supabase = await createClient()
    const { error } = await supabase.rpc('pr_cancel', { p_id: id, p_reason: reason?.trim() || null })
    if (error) return { error: translatePrError(error.message) }
    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${id}`)
    revalidatePath('/dashboard/foreman/purchase-request')
    return { ok: true }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'ยกเลิกคำขอไม่สำเร็จ') }
  }
}

/** PM/Admin marks that they compared this request with what was ordered.
 * A record only: it never blocks a PO. */
export async function pmReviewPurchaseRequest(id: string, comment?: string): Promise<{ ok: true } | { error: string }> {
  try {
    await requireAuthRole(['admin', 'pm'], 'Only PM/Admin can review a purchase request against its orders')
    const supabase = await createClient()
    const { error } = await supabase.rpc('pr_pm_review', { p_id: id, p_comment: comment?.trim() || null })
    if (error) return { error: translatePrError(error.message) }
    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${id}`)
    return { ok: true }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'บันทึกการตรวจเทียบไม่สำเร็จ') }
  }
}

export async function rejectPurchaseRequest(id: string, note?: string): Promise<{ ok: true } | { error: string }> {
  try {
    await requireAuthRole(['admin', 'pm'], 'Only PM/Admin can reject a purchase request')
    const supabase = await createClient()
    const { error } = await supabase.rpc('pr_reject', { p_id: id, p_note: note?.trim() || null })
    if (error) return { error: translatePrError(error.message) }
    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${id}`)
    return { ok: true }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'ปฏิเสธไม่สำเร็จ') }
  }
}

/** Close out quantity on request lines by hand, for material that was bought
 * outside this request's PO flow (a different brand, or a PO raised
 * standalone) or that isn't being bought at all. Settled quantity stops
 * counting as outstanding exactly like a PO's would, so the request can reach
 * 'ordered' instead of hanging on lines no PO will ever reference. */
export async function settlePurchaseRequestItems(input: {
  purchase_request_id: string
  reason: SettlementReason
  po_ref?: string
  note?: string
  items: { purchase_request_item_id: string; quantity: number }[]
}): Promise<{ settled: number } | { error: string }> {
  try {
    await requireAuthRole(['admin', 'pm'], 'Only PM/Admin can settle a purchase request line')
    const supabase = await createClient()

    const items = input.items.filter((i) => i.purchase_request_item_id && Number(i.quantity) > 0)
    if (items.length === 0) throw new Error('Select at least one line to settle')

    const { data, error } = await supabase.rpc('pr_item_settle', {
      p_payload: {
        purchase_request_id: input.purchase_request_id,
        reason: input.reason,
        po_ref: input.po_ref?.trim() || null,
        note: input.note?.trim() || null,
        items,
      },
    })
    if (error) throw new Error(error.message)

    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${input.purchase_request_id}`)
    return { settled: (data as { settled: number }).settled }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'Failed to settle purchase request lines') }
  }
}

/** Give one manual settlement's quantity back to its line, re-opening the
 * request if closing that line had been what finished it off. */
export async function undoPurchaseRequestItemSettlement(
  settlementId: string,
  requestId: string
): Promise<{ ok: true } | { error: string }> {
  try {
    await requireAuthRole(['admin', 'pm'], 'Only PM/Admin can undo a settlement')
    const supabase = await createClient()

    const { error } = await supabase.rpc('pr_item_settle_undo', { p_id: settlementId })
    if (error) throw new Error(error.message)

    revalidatePath('/dashboard/procurement/requests')
    revalidatePath(`/dashboard/procurement/requests/${requestId}`)
    return { ok: true }
  } catch (error) {
    return { error: translatePrError(error instanceof Error ? error.message : 'Failed to undo settlement') }
  }
}

export async function getApprovedRequestsForOrder(projectId?: string): Promise<PurchaseRequest[]> {
  await requireModuleAccess('procurement')
  const supabase = await createClient()
  let query = supabase.from('purchase_requests').select(SELECT_WITH_RELATIONS).eq('status', 'approved').order('created_at', { ascending: false })
  if (projectId) query = query.eq('project_id', projectId)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return ((data as unknown as PurchaseRequest[]) || []).map(mapRequestAllocations)
}

/** One request line that can still be ordered, flattened for the
 * "combine requests into one PO" picker. */
export type EligibleRequestLine = {
  purchase_request_item_id: string
  purchase_request_id: string
  pr_no: number
  project_id: string
  project_name: string
  /** Display label of the request's plot / plot group / multi-plot scope. */
  plot_label: string | null
  /** Every concrete plot the request's scope resolves to (a saved group is
   * expanded to its members) - used to scope the combined order. */
  plot_ids: string[]
  material_type_id: number
  material_name: string
  /** The material's own unit - what an order line for it is placed in. */
  unit: string
  /** The unit the request line was asked in (its own override, else the
   * material's unit). Differs from `unit` when the requester asked in, say,
   * boxes for a material sold by the piece. */
  request_unit: string
  /** True when request_unit differs from unit. Such a line can't be
   * allocated (quantities are only ever summed in one unit), so it is
   * ordered as its own PO line linked to the request line, with the "this
   * order covers the request" box ticked to close it - the same treatment the
   * single-request flow gives it. */
  unit_mismatch: boolean
  /** What the foreman asked for on the line (purchase_request_items.quantity_requested), in request_unit. */
  remaining: number
  /** The material's current catalog price - the same default the single-request flow prefills. */
  unit_price: number
  requested_at: string
  /** When the site needs it, from the request header; null if none was given. */
  needed_by_date: string | null
  /** The supplier this material was last ordered from (latest sent / received /
   * paid order), or null when it was never bought. Only a suggestion: the
   * combine page uses it to group lines, the supplier stays editable. */
  last_supplier_id: string | null
  last_supplier_name: string | null
}

/** Approved request lines with something left to order, for one project (or
 * every project when none is given).
 * Lines whose request unit differs from the material's own unit are included
 * but flagged `unit_mismatch`: a PO line transacts in the material's unit and
 * a consolidated line only allocates same-unit quantities, so the caller
 * orders them as a single linked line closed by its tick box instead of
 * folding them into an allocation. Lines already closed by an order's tick
 * box are left out. */
export async function getEligibleRequestLinesForOrder(projectId?: string | null): Promise<EligibleRequestLine[]> {
  await requireModuleAccess('procurement')
  const supabase = await createClient()
  // No project = every project, for an order that buys for several sites.
  let query = supabase.from('purchase_requests').select(SELECT_WITH_RELATIONS).eq('status', 'approved')
  if (projectId) query = query.eq('project_id', projectId)
  const { data, error } = await query.order('pr_no', { ascending: true })
  if (error) throw new Error(error.message)
  const requests = ((data as unknown as PurchaseRequest[]) || []).map(mapRequestAllocations)

  const groupIds = Array.from(new Set(requests.map((r) => r.plot_group_id).filter((id): id is string => Boolean(id))))
  const groupMembers = new Map<string, string[]>()
  if (groupIds.length > 0) {
    const { data: members, error: membersError } = await supabase
      .from('plot_group_members')
      .select('group_id, plot_id')
      .in('group_id', groupIds)
    if (membersError) throw new Error(membersError.message)
    for (const m of (members || []) as { group_id: string; plot_id: string }[]) {
      groupMembers.set(m.group_id, [...(groupMembers.get(m.group_id) || []), m.plot_id])
    }
  }

  const rows: EligibleRequestLine[] = []
  for (const request of requests) {
    const plotIds = request.plot_group_id
      ? groupMembers.get(request.plot_group_id) || []
      : request.plot_id
        ? [request.plot_id]
        : (request.purchase_request_plots || []).map((p) => p.plot_id)
    const plotNames = (request.purchase_request_plots || []).map((p) => p.plots?.name).filter(Boolean)
    const plotLabel = request.plots?.name
      ? `แปลง ${request.plots.name}`
      : request.plot_groups?.name
        ? `กลุ่มแปลง ${request.plot_groups.name}`
        : plotNames.length > 0
          ? `แปลง ${plotNames.join(', ')}`
          : null

    for (const item of request.purchase_request_items || []) {
      const remaining = Number(item.quantity_requested)
      if (!isOpenLine(item)) continue
      const materialUnit = item.material_types?.unit || ''
      const requestUnit = requestLineUnit(item)
      rows.push({
        purchase_request_item_id: item.id,
        purchase_request_id: request.id,
        pr_no: request.pr_no,
        project_id: request.project_id,
        project_name: request.projects?.name || '-',
        plot_label: plotLabel,
        plot_ids: plotIds,
        material_type_id: item.material_type_id,
        material_name: item.material_types?.name || '-',
        unit: materialUnit,
        request_unit: requestUnit,
        unit_mismatch: requestUnit !== materialUnit,
        remaining,
        unit_price: Number(item.material_types?.current_price ?? 0),
        requested_at: request.created_at,
        needed_by_date: request.needed_by_date || null,
        last_supplier_id: null,
        last_supplier_name: null,
      })
    }
  }

  // Last supplier per material, from the orders that were really placed.
  const materialIds = Array.from(new Set(rows.map((r) => r.material_type_id)))
  if (materialIds.length > 0) {
    const { data: bought } = await supabase
      .from('purchase_order_items')
      .select('material_type_id, purchase_orders!inner(supplier_id, order_date, status, suppliers(name))')
      .in('material_type_id', materialIds)
      .limit(5000)
    type Bought = {
      material_type_id: number
      purchase_orders: { supplier_id: string | null; order_date: string | null; status: string; suppliers: { name: string } | { name: string }[] | null }
    }
    const last = new Map<number, { date: string; id: string; name: string }>()
    for (const row of (bought || []) as unknown as Bought[]) {
      const po = Array.isArray(row.purchase_orders) ? row.purchase_orders[0] : row.purchase_orders
      if (!po?.supplier_id || po.status === 'draft' || po.status === 'cancelled') continue
      const sup = Array.isArray(po.suppliers) ? po.suppliers[0] : po.suppliers
      const date = po.order_date || ''
      const prev = last.get(row.material_type_id)
      if (!prev || date > prev.date) last.set(row.material_type_id, { date, id: po.supplier_id, name: sup?.name || '-' })
    }
    for (const row of rows) {
      const hit = last.get(row.material_type_id)
      if (hit) {
        row.last_supplier_id = hit.id
        row.last_supplier_name = hit.name
      }
    }
  }

  // Most urgent first: the earliest needed-by date, requests with no date last.
  rows.sort((a, b) => {
    if (a.needed_by_date && b.needed_by_date) return a.needed_by_date.localeCompare(b.needed_by_date) || a.pr_no - b.pr_no
    if (a.needed_by_date) return -1
    if (b.needed_by_date) return 1
    return a.pr_no - b.pr_no
  })
  return rows
}
