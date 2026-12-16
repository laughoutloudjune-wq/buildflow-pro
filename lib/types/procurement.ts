import type { MaterialType } from '@/lib/types/materials'
import type { FulfillmentSummary } from '@/lib/procurement/allocationTrace'

export type SupplierType = 'company' | 'individual'

export type SupplierInput = {
  name: string
  supplier_type?: SupplierType
  contact_name?: string
  phone?: string
  email?: string
  address?: string
  tax_id?: string
  branch_code?: string
  payment_terms?: string
}

export type Supplier = {
  id: string
  name: string
  supplier_type: SupplierType
  contact_name: string | null
  phone: string | null
  email: string | null
  address: string | null
  tax_id: string | null
  branch_code: string | null
  payment_terms: string | null
  is_active: boolean
  created_at: string
  /** Populated only where the caller asks for them (the PO form). Absent or
   * empty means this supplier has no branches and the picker stays hidden. */
  supplier_branches?: SupplierBranch[]
}

/** One branch (สาขา) of a supplier. Same juristic person and tax id as its
 * parent - what differs is the revenue-department branch code and the address
 * the tax invoice must carry. A supplier with no branch rows is a plain
 * single-location vendor and behaves exactly as before. */
export type SupplierBranch = {
  id: string
  supplier_id: string
  /** '00000' is สำนักงานใหญ่; anything else is สาขาที่ NNNNN. Text, because the
   * leading zeros are significant. */
  branch_code: string
  name: string
  address: string | null
  phone: string | null
  contact_name: string | null
  is_active: boolean
  created_at: string
}

export type SupplierBranchInput = {
  supplier_id: string
  branch_code: string
  name: string
  address?: string
  phone?: string
  contact_name?: string
}

export type Company = {
  id: string
  name: string
  tax_id: string | null
  address: string | null
  phone: string | null
  logo_url: string | null
  signature_url: string | null
  is_active: boolean
  created_at: string
}

export type PurchaseRequestStatus = 'pending_review' | 'approved' | 'rejected' | 'ordered' | 'received' | 'cancelled'

/** Why a quantity was closed out by hand rather than by a PO raised from the
 * request: 'ordered' - it was bought, just not through a linked PO (different
 * brand, or a standalone PO); 'cancelled' - it isn't being bought at all. */
export type SettlementReason = 'ordered' | 'cancelled'

/** One human decision that some quantity on a request line is handled, so it
 * should stop counting as outstanding. Kept as its own row (rather than only
 * decrementing quantity_requested, the way po_create does) so it can be undone
 * and shows who closed it and why. */
export type PurchaseRequestItemSettlement = {
  id: string
  purchase_request_item_id: string
  quantity: number
  reason: SettlementReason
  /** Free text - may be one of our PO numbers, a supplier's own reference, or
   * nothing at all. */
  po_ref: string | null
  note: string | null
  settled_by: string
  settled_at: string
  settler?: { full_name: string | null; email: string | null } | null
}

export type PurchaseRequestPoLink = {
  id: string
  source: 'manual' | 'backfill'
  purchase_order_item_id: string
  purchase_order_items?: {
    id: string
    unit: string | null
    quantity_ordered: number
    quantity_received: number
    material_types?: { name: string; unit: string | null } | null
    purchase_orders?: { id: string; po_no: string; status: string; suppliers?: { name: string } | null } | null
  } | null
}

export type PurchaseRequestItem = {
  id: string
  purchase_request_id: string
  /** The material currently on the line: what purchasing actually ordered
   * once a PO covers it (the PO syncs it back), otherwise what was asked. */
  material_type_id: number
  /** What the foreman first asked for - history, set only once the line's
   * material was replaced by a purchase. Null if it never changed. */
  original_material_type_id: number | null
  original_material?: { name: string } | null
  /** What the requester asked for, as they wrote it. A PO never changes it:
   * whether the line is covered is `line_status`, not a subtraction. */
  quantity_requested: number
  /** open -> ordered -> arrived, or closed by hand. Derived from the PO links
   * and the "this order covers it" tick by the database. */
  line_status: 'open' | 'ordered' | 'arrived' | 'closed'
  close_reason?: string | null
  /** Why this line is not ordered yet (free text, informational). */
  pending_note?: string | null
  /** This line's own unit, when the requester means something other than the
   * material's catalog unit (e.g. counting pieces for a material catalogued
   * by the box). Null means "use material_types.unit" - true for the vast
   * majority of lines, unaffected by this field existing at all. */
  unit: string | null
  note: string | null
  /** Which BOQ job this line is for, e.g. "เทคอนกรีตฐานราก" - optional,
   * traceability only. Null for requests with no single job (office
   * supplies, common area). */
  boq_id: string | null
  /** What the line is for when no BOQ job fits (typed by the requester). */
  purpose?: string | null
  material_types?: MaterialType | null
  boq_master?: { item_name: string } | null
  purchase_request_item_settlements?: PurchaseRequestItemSettlement[]
  /** Real links to order lines made on the request or order page (or from an
   * old typed PO number). The request's status follows these orders. */
  purchase_request_po_links?: PurchaseRequestPoLink[]
  /** Every PO line raised against this request line, cancelled POs included -
   * po_cancel doesn't hand the quantity back, so these all count towards
   * reconstructing the original ask. */
  /** Every PO that fulfils this line - actual PO material, supplier, this
   * line's allocated / received / outstanding quantity and the order's
   * status - built from the allocations (buildFulfillmentLinks). Cancelled
   * orders are listed for history but not counted. */
  fulfillment?: FulfillmentSummary
  purchase_order_items?: {
    quantity_ordered: number
    unit: string | null
    /** Purchasing's answer: this order line covers the request line it came
     * from, whatever the two quantities happen to say. The only thing that
     * can close a line bought in a different unit than it was asked for -
     * see requestQuantities.ts. */
    closes_request_line: boolean
    /** The quantity this PO line draws from THIS request line. For a
     * consolidated multi-request PO line that is only this request's slice
     * of the PO line total, so it is read from the allocation (see
     * mapRequestAllocations in actions/procurement/requests.ts), never from
     * the PO line itself. */
    purchase_orders?: { id?: string; po_no: string; status?: PurchaseOrderStatus } | null
  }[]
}

export type PurchaseRequest = {
  id: string
  pr_no: number
  project_id: string
  plot_id: string | null
  plot_group_id: string | null
  status: PurchaseRequestStatus
  note: string | null
  review_note: string | null
  needed_by_date: string | null
  requested_by: string
  reviewed_by: string | null
  reviewed_at: string | null
  /** PM/Admin mark that the request was compared with its orders (never a gate). */
  pm_reviewed_by?: string | null
  pm_reviewed_at?: string | null
  pm_review_comment?: string | null
  created_at: string
  projects?: { name: string } | null
  plots?: { name: string } | null
  plot_groups?: { name: string } | null
  /** Ad-hoc multi-plot selection - populated only when neither plot_id nor
   * plot_group_id is set. */
  purchase_request_plots?: { plot_id: string; plots?: { name: string } | null }[]
  requester?: { full_name: string | null; email: string | null } | null
  reviewer?: { full_name: string | null; email: string | null } | null
  purchase_request_items?: PurchaseRequestItem[]
  /** POs already placed against this request, if any - lets the UI flag an
   * 'approved' request that's actually been partially ordered already
   * (some lines settled at 0 remaining, others still outstanding) rather
   * than never touched at all. Empty/absent for a request no PO has ever
   * referenced. */
  purchase_orders?: { po_no: string; status: PurchaseOrderStatus }[] | null
}

export type PurchaseOrderStatus = 'draft' | 'sent' | 'partially_received' | 'received' | 'paid' | 'cancelled'

export type DiscountType = 'none' | 'percent' | 'amount'
export type VatType = 'exclusive' | 'inclusive'

/** One slice of a PO line: how much of the line's quantity comes from which
 * purchase request line (and so which request's plot or batch). The PO line
 * is the supplier-facing total; these are the internal breakdown, and their
 * quantities always sum to the line's quantity_ordered. */
export type PurchaseOrderItemAllocation = {
  id: string
  purchase_order_item_id: string
  purchase_request_item_id: string
  quantity_allocated: number
  purchase_request_items?: {
    purchase_request_id: string
    purchase_requests?: {
      pr_no: number
      project_id: string
      plots?: { name: string } | null
      plot_groups?: { name: string } | null
      purchase_request_plots?: { plot_id: string; plots?: { name: string } | null }[]
    } | null
  } | null
}

export type PurchaseOrderItem = {
  id: string
  purchase_order_id: string
  material_type_id: number
  purchase_request_item_id: string | null
  quantity_ordered: number
  /** This line's own unit, when it differs from the material's catalog unit
   * (e.g. buying by the box). Null means "use material_types.unit". */
  unit: string | null
  /** Purchasing's answer: this line covers the request line it came from.
   * The system never subtracts across two different units, so for a line
   * bought in a different unit than it was asked for, this is the only
   * thing that closes it. */
  closes_request_line: boolean
  unit_price: number
  quantity_received: number
  description: string | null
  /** What the line is for (BOQ job name or typed purpose), copied from the
   * request lines it is allocated to. Internal: shown on screen and on the
   * internal print only. */
  purpose?: string | null
  discount_type: DiscountType
  discount_value: number
  discount_amount: number
  /** This line's own project/plot, when it's ordered for something other
   * than the PO's own project/plot (e.g. a low-stock top-up for a different
   * job, thrown in with the main order to the same supplier). Null on all
   * three means "inherit the PO's own project_id/plot_id/plot_group_id" -
   * the common case for every line nobody has overridden. */
  project_id: string | null
  plot_id: string | null
  plot_group_id: string | null
  /** Order-time guess at where this line will physically unload - pre-fills
   * the goods receipt's destination toggle, nothing more. Null means "not
   * decided yet"; goods_receipt_create never reads this column, only the
   * receipt's own destination/default_destination. */
  intended_destination: 'store' | 'site' | null
  material_types?: MaterialType | null
  projects?: { name: string; kind?: string | null } | null
  plots?: { name: string } | null
  plot_groups?: { name: string } | null
  /** Request lines this order line is allocated against. Empty for a
   * standalone line. */
  purchase_order_item_allocations?: PurchaseOrderItemAllocation[]
}

export type PurchaseOrder = {
  id: string
  po_no: string
  supplier_id: string
  company_id: string
  project_id: string
  plot_id: string | null
  plot_group_id: string | null
  purchase_request_id: string | null
  /** Which branch of the supplier billed this order. Null for a supplier with
   * no branches, and for every order placed before branches existed. */
  supplier_branch_id: string | null
  status: PurchaseOrderStatus
  order_date: string
  expected_delivery_date: string | null
  delivery_address: string | null
  vat_percent: number
  vat_type: VatType
  payment_terms: string | null
  discount_type: DiscountType
  discount_value: number
  discount_amount: number
  subtotal: number
  vat_amount: number
  total_amount: number
  note: string | null
  created_by: string
  created_at: string
  confirmed_at: string | null
  received_at: string | null
  received_by: string | null
  paid_at: string | null
  paid_by: string | null
  /** Common area, office supplies, machinery - purchases with no BOQ line.
   * Excluded from the BOQ control rollup when true (BOQ_CONTROL_PLAN.md 5.4). */
  is_outside_boq: boolean
  outside_boq_reason: string | null
  suppliers?: Supplier | null
  supplier_branches?: SupplierBranch | null
  companies?: Company | null
  projects?: { name: string; location: string | null; kind?: string | null } | null
  plots?: { name: string } | null
  plot_groups?: { name: string } | null
  /** Ad-hoc multi-plot selection (ordered by nothing in particular - see
   * purchase_order_plots) - populated only when neither plot_id nor
   * plot_group_id is set. */
  purchase_order_plots?: { plot_id: string; plots?: { name: string } | null }[]
  purchase_requests?: { pr_no: number } | null
  creator?: { full_name: string | null } | null
  receiver?: { full_name: string | null } | null
  payer?: { full_name: string | null } | null
  purchase_order_items?: PurchaseOrderItem[]
}

/** One slice of a consolidated PO line, as sent to po_create/po_update. */
export type PurchaseOrderAllocationInput = {
  purchase_request_item_id: string
  quantity: number
}

export type PurchaseOrderItemInput = {
  /** Existing purchase_order_item id when editing a line that's already on
   * the order - lets po_update preserve quantity_received and the
   * goods_receipt_items FK by updating that row in place instead of
   * recreating it. Omit/null for a brand-new line. */
  id?: string | null
  material_type_id: number
  purchase_request_item_id?: string | null
  /** Explicit breakdown of this line across request lines. When present the
   * server validates each slice (approved request, same project, material
   * and unit, within the outstanding quantity) and requires quantity_ordered
   * to equal their sum. Omit for a standalone line or the single-request
   * shortcut (purchase_request_item_id). */
  allocations?: PurchaseOrderAllocationInput[]
  quantity_ordered: number
  /** This line's own unit; omitted/null means the material's catalog unit. */
  unit?: string | null
  /** Purchasing ticking "this order covers the request line". Only ever
   * meaningful on a line carrying a purchase_request_item_id. */
  closes_request_line?: boolean
  unit_price: number
  description?: string
  discount_type?: DiscountType
  discount_value?: number
  /** This line's own project/plot override - see PurchaseOrderItem. Omit/
   * null on all three to inherit the PO's own scope. */
  project_id?: string | null
  plot_id?: string | null
  plot_group_id?: string | null
  /** See PurchaseOrderItem.intended_destination. Omit/null for "not decided". */
  intended_destination?: 'store' | 'site' | null
}

export type PurchaseOrderInput = {
  supplier_id: string
  /** Only suppliers that actually have branches offer one. */
  supplier_branch_id?: string | null
  company_id: string
  project_id: string
  plot_id?: string | null
  plot_group_id?: string | null
  /** Ad-hoc multi-plot selection - when non-empty, wins over plot_id/
   * plot_group_id (both are forced null server-side). */
  plot_ids?: string[]
  purchase_request_id?: string | null
  order_date?: string
  expected_delivery_date?: string | null
  delivery_address?: string | null
  vat_percent?: number
  vat_type?: VatType
  payment_terms?: string
  discount_type?: DiscountType
  discount_value?: number
  note?: string
  is_outside_boq?: boolean
  outside_boq_reason?: string | null
  items: PurchaseOrderItemInput[]
}

export type LastMaterialOrderPrice = {
  unitPrice: number
  /** The unit that price is per; null = the material's own (master) unit. */
  unit: string | null
  orderDate: string
  poNo: number
  purchaseOrderId: string
}

export type GoodsReceiptItem = {
  id: string
  goods_receipt_id: string
  purchase_order_item_id: string
  quantity_received: number
  unit_price_at_receipt: number
  /** Where this line unloaded. Null means "inherit the receipt's own
   * default_destination" - see MATERIAL_FLOW_PLAN.md Phase 1. */
  destination: 'store' | 'site' | null
  purchase_order_items?: { material_types?: { name: string; unit: string } | null } | null
}

export type GoodsReceipt = {
  id: string
  ri_no: string
  purchase_order_id: string
  delivery_note_no: string | null
  received_by: string
  received_at: string
  note: string | null
  /** Where the delivery unloaded unless a line says otherwise: 'store'
   * (today's behaviour) or 'site' (posted 'in' then immediately drawn back
   * out as 'out'/direct_to_site so it never inflates the on-hand count). */
  default_destination: 'store' | 'site'
  goods_receipt_items?: GoodsReceiptItem[]
  purchase_orders?: {
    po_no: string
    supplier_id: string
    company_id: string
    suppliers?: { name: string } | null
    companies?: { name: string } | null
  } | null
  payment_voucher_receipts?: { payment_voucher_id: string; amount: number; payment_vouchers?: { pp_no: string } | null }[]
  receiver?: { full_name: string | null } | null
}

export type PaymentMethod = 'cash' | 'bank_transfer' | 'director_loan'

export type PaymentVoucherReceipt = {
  id: string
  payment_voucher_id: string
  goods_receipt_id: string
  subtotal: number
  vat_amount: number
  amount: number
  goods_receipts?: { ri_no: string; purchase_orders?: { po_no: string } | null } | null
}

export type PaymentVoucher = {
  id: string
  pp_no: string
  supplier_id: string
  company_id: string
  payment_date: string
  payment_method: PaymentMethod
  subtotal: number
  vat_amount: number
  total_amount: number
  note: string | null
  created_by: string
  created_at: string
  suppliers?: Supplier | null
  companies?: Company | null
  payment_voucher_receipts?: PaymentVoucherReceipt[]
}
