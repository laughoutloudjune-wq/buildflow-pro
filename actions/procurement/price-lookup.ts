'use server'

import { createClient } from '@/lib/supabase/server'
import { requireModuleAccess } from '@/lib/auth/route-access'
import { fetchAllRows } from '@/actions/_shared/fetch-all-rows'

export type PricePurchase = {
  purchaseOrderId: string
  poNo: string
  orderDate: string
  supplier: string | null
  quantity: number
  unit: string | null
  /** Price per unit as typed on the PO line. */
  unitPrice: number
  /** Price per unit after the line's own discount (same VAT basis as unitPrice). */
  netUnitPrice: number
  lineDiscount: number
  vatType: 'inclusive' | 'exclusive'
  vatPercent: number
}

export type PriceLookupMaterial = { id: number; name: string; unit: string; category: string | null }

export type PriceLookupData = {
  materials: PriceLookupMaterial[]
  /** Latest purchases per material id, newest first (at most 5 each). */
  purchases: Record<number, PricePurchase[]>
}

const KEEP = 5

type PoJoin = {
  po_no: string | number
  order_date: string
  status: string
  vat_type: string | null
  vat_percent: number | null
  suppliers: { name: string } | { name: string }[] | null
}

type Row = {
  id: string
  material_type_id: number | null
  quantity_ordered: number
  unit: string | null
  unit_price: number
  discount_amount: number | null
  purchase_order_id: string
  purchase_orders: PoJoin | PoJoin[] | null
}

/**
 * Everything the "latest price" page needs. Only orders that were really
 * placed count: drafts and cancelled orders are skipped. Prices come from the
 * PO line itself (never from a request), shown on the PO's own VAT basis.
 */
export async function getPriceLookupData(): Promise<PriceLookupData> {
  await requireModuleAccess('procurement')
  const supabase = await createClient()

  const [materials, lines] = await Promise.all([
    fetchAllRows<PriceLookupMaterial & { is_active: boolean | null; is_one_off: boolean | null }>((from, to) =>
      supabase.from('material_types').select('id, name, unit, category, is_active, is_one_off').order('id').range(from, to)
    ),
    fetchAllRows<Row>((from, to) =>
      supabase
        .from('purchase_order_items')
        .select(
          'id, material_type_id, quantity_ordered, unit, unit_price, discount_amount, purchase_order_id, purchase_orders!inner(po_no, order_date, status, vat_type, vat_percent, suppliers(name))'
        )
        .not('material_type_id', 'is', null)
        .order('id')
        .range(from, to)
    ),
  ])

  const purchases: Record<number, PricePurchase[]> = {}
  for (const row of lines) {
    const po = Array.isArray(row.purchase_orders) ? row.purchase_orders[0] : row.purchase_orders
    if (!po || row.material_type_id == null || po.status === 'draft' || po.status === 'cancelled') continue
    const supplier = Array.isArray(po.suppliers) ? po.suppliers[0] : po.suppliers
    const qty = Number(row.quantity_ordered) || 0
    const price = Number(row.unit_price) || 0
    const discount = Number(row.discount_amount) || 0
    const list = (purchases[row.material_type_id] ||= [])
    list.push({
      purchaseOrderId: row.purchase_order_id,
      poNo: String(po.po_no),
      orderDate: po.order_date,
      supplier: supplier?.name ?? null,
      quantity: qty,
      unit: row.unit?.trim() || null,
      unitPrice: price,
      netUnitPrice: qty > 0 ? Math.max(0, price - discount / qty) : price,
      lineDiscount: discount,
      vatType: po.vat_type === 'inclusive' ? 'inclusive' : 'exclusive',
      vatPercent: Number(po.vat_percent) || 0,
    })
  }
  for (const id of Object.keys(purchases)) {
    const list = purchases[Number(id)]
    list.sort((a, b) => b.orderDate.localeCompare(a.orderDate) || b.poNo.localeCompare(a.poNo, undefined, { numeric: true }))
    purchases[Number(id)] = list.slice(0, KEEP)
  }

  return {
    // One-off lines are hidden helper materials; keep them out of the search.
    materials: materials.filter((m) => m.is_active !== false && !m.is_one_off).map(({ id, name, unit, category }) => ({ id, name, unit, category })),
    purchases,
  }
}
