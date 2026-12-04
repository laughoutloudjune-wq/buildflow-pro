import fs from 'fs'
import path from 'path'
import { bahtText } from '@/lib/bahtText'
import type { PurchaseOrder, PurchaseOrderItem } from '@/lib/types/procurement'
import { allocationRows } from '@/lib/procurement/allocations'
import type { SignatureSlot } from '@/lib/types/signatures'
import type { PastOrdersForMaterial } from '@/actions/procurement/boq-control'
import { isBoqCheckLineOver, type BoqCheckLine, type BoqCheckOverride } from '@/lib/procurement/boqControl'
import { PAGINATE_CSS, PAGINATE_SCRIPT } from '@/lib/pdf/paginate'

// Fonts are embedded as base64 data URIs rather than linked - Puppeteer's
// headless page has no guarantee of network access to either a third-party
// CDN or this app's own /fonts/ URL (depends on where the API route runs
// relative to the public site), so a self-contained @font-face is the only
// approach that can never silently fall back to a font with no Thai glyphs.
let cachedRegular: string | null = null
let cachedBold: string | null = null

function fontBase64(filename: string): string {
  const filePath = path.join(process.cwd(), 'public', 'fonts', filename)
  return fs.readFileSync(filePath).toString('base64')
}

function esc(value: string | null | undefined): string {
  if (!value) return ''
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function money(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// Quantities are numeric(…) in Postgres, so whole numbers arrive as 10 and
// fractional ones as 10.5 - trim the pointless trailing zeros either way.
function qty(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

function thaiDate(iso: string): string {
  return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' })
}

// Palette matches the approved "Modern Apple-style PO form" reference.
// accent was #0071e3 (blue) - on a black-and-white printer that converts to
// a faint light gray, so section labels effectively disappeared on paper.
// Dark near-black keeps the same visual weight in both color and grayscale
// printing; hierarchy still comes through via bold/uppercase/letter-spacing.
// bg and tableHead were faint off-white/gray fills that printBackground:true
// bakes into the PDF as a visible tint - flattened to pure white so printing
// uses no background ink at all.
// muted was #86868b (~52% gray, ~3.6:1 contrast on white - below the ~4.5:1
// normal-text threshold) - used for every field label (โครงการ, ที่อยู่,
// เลขประจำตัวผู้เสียภาษี, table headers, etc), so this was the other half of
// "faint in black and white" even once accent stopped being blue. Darkened
// to ~7:1 contrast, still visibly lighter than the near-black main text.
const c = {
  bg: '#ffffff',
  text: '#1d1d1f',
  muted: '#595959',
  accent: '#1d1d1f',
  cardBorder: '#f0f0f2',
  divider: '#e8e8ed',
  tableHead: '#ffffff',
}

// Only statuses that change how the document should be read get a stamp.
// A 'sent' PO is the normal case and prints clean.
const STATUS_STAMP: Partial<Record<PurchaseOrder['status'], { label: string; color: string }>> = {
  draft: { label: 'ฉบับร่าง / DRAFT', color: '#86868b' },
  cancelled: { label: 'ยกเลิก / CANCELLED', color: '#dc2626' },
  received: { label: 'รับของแล้ว', color: '#059669' },
  partially_received: { label: 'รับของบางส่วน', color: '#d97706' },
  paid: { label: 'ชำระแล้ว', color: '#7c3aed' },
}

function kv(label: string, value: string, opts: { strong?: boolean } = {}): string {
  if (!value) return ''
  return `<div class="kv"><span class="muted">${label}</span><span class="${opts.strong ? 'strong' : ''}">${value}</span></div>`
}

/** Resolves what a signature box shows for one slot. 'preparer' and
 * 'supplier' pull a real name/date from the order; a custom slot (system_key
 * null) only shows its configured label - a blank line, or a stored stamp
 * image if the slot has one. */
function slotContent(
  order: PurchaseOrder,
  slot: SignatureSlot,
  fallbackSignatureUrl?: string | null
): { name: string; dateLine: string; imageUrl: string | null } {
  if (slot.system_key === 'preparer') {
    // ผู้จัดทำ signs off on the PO being confirmed (draft -> sent), so the
    // date is that single timestamp rather than a blank to fill in by hand.
    // Still blank on a draft, which has no confirmed_at yet. The signing
    // entity is the company the PO is issued in the name of, so its own
    // signature wins over both the organization-level fallback and this
    // slot's own static image - a company's real signature is always more
    // correct than one generic stamp shared across every company.
    const dateLine = order.confirmed_at ? `วันที่ ${thaiDate(order.confirmed_at)}` : 'วันที่ ................................'
    return {
      name: esc(order.creator?.full_name) || '',
      dateLine,
      imageUrl: order.companies?.signature_url || fallbackSignatureUrl || slot.signature_url || null,
    }
  }
  if (slot.system_key === 'supplier') {
    return { name: `ในนาม ${esc(order.suppliers?.name) || ''}`, dateLine: 'วันที่ ................................', imageUrl: slot.signature_url }
  }
  return { name: '', dateLine: '', imageUrl: slot.signature_url }
}

function allocationBreakdown(item: PurchaseOrderItem): string {
  const rows = allocationRows(item.purchase_order_item_allocations)
  if (rows.length === 0) return ''
  const unit = esc(item.unit || item.material_types?.unit)
  // data-pg-lines: the one part of a row that may continue onto the next
  // page, should a line ever draw on more requests than fit on one sheet.
  return `<div class="item-alloc" data-pg-lines>${rows
    .map(
      (r) =>
        `<div class="alloc-row"><span>PR-${r.prNo ?? '?'}${r.plotLabel ? ` · ${esc(r.plotLabel)}` : ''}</span><span>${qty(r.quantity)} ${unit}</span></div>`
    )
    .join('')}</div>`
}

export type PurchaseOrderBoqCheck = {
  lines: BoqCheckLine[]
  scopeLabel: string
  isOutsideBoq: boolean
  existingOverrides: BoqCheckOverride[]
}

/** Lines that actually have a BOQ quantity to compare against. The internal
 * print leaves out everything else (June, 2026-12-04: it wasted paper). */
function boqComparableLines(boqCheck: PurchaseOrderBoqCheck | null | undefined): BoqCheckLine[] {
  if (!boqCheck || boqCheck.isOutsideBoq) return []
  return boqCheck.lines.filter((line) => line.plannedQty > 0)
}

/** A line bought for the store (stock): its own project is the store, or it
 * inherits a store PO, or it is meant to unload at the store. Stock has no
 * BOQ to compare to, so the internal print shows no trail or BOQ row for it. */
function isStoreLine(order: PurchaseOrder, item: PurchaseOrderItem): boolean {
  if (item.projects?.kind) return item.projects.kind === 'store'
  if (order.projects?.kind === 'store') return true
  return item.intended_destination === 'store'
}

/** Material ids of the lines that stay in the BOQ comparison: not for the store. */
function nonStoreMaterialIds(order: PurchaseOrder): Set<number> {
  const ids = new Set<number>()
  for (const it of order.purchase_order_items || []) {
    if (it.material_type_id != null && !isStoreLine(order, it)) ids.add(it.material_type_id as number)
  }
  return ids
}

/** Same table the on-screen BoqCheckPanel shows, so the paper being signed
 * carries the same numbers as the screen (BOQ_CONTROL_PLAN.md 9.4). Renders
 * every PO line with its BOQ quantity (internal copy only), flagging over-BOQ. */
function boqCheckBlock(
  order: PurchaseOrder,
  boqCheck: PurchaseOrderBoqCheck | null | undefined,
  outsideBoqReason: string | null,
  past: PastOrdersForMaterial[] | null | undefined
): string {
  // Nothing to compare against the BOQ (outside-BOQ PO, no plots, or no BOQ
  // quantity on any line): print no section at all.
  const keep = nonStoreMaterialIds(order)
  const comparable = boqComparableLines(boqCheck).filter((l) => keep.has(l.materialTypeId))
  if (!boqCheck || comparable.length === 0) return ''

  // Every line is listed, within budget or not: the reader of the internal
  // copy needs the planned quantity next to what is being ordered, and an
  // over-BOQ line is flagged (warning only - printing is never blocked).
  const overrideByMaterial = new Map(boqCheck.existingOverrides.map((o) => [o.materialTypeId, o]))
  // The "ordered before" figure comes from the purchase orders' own plots (same
  // as the trail above), not from the request-weighted BOQ rollup.
  const pastByMaterial = new Map((past || []).map((p) => [p.materialTypeId, p]))
  const lines = comparable.map((line) => {
    const p = pastByMaterial.get(line.materialTypeId)
    if (!p || line.unconverted) return line
    return { ...line, alreadyQty: p.totalQty, totalAfter: p.totalQty + line.thisDocQty }
  })
  const overLines = lines.filter(isBoqCheckLineOver)

  const rows = lines
    .map((line) => {
      const u = esc(line.unit)
      const scope = line.scopeLabel ? `<span style="color:${c.muted}; font-size:8px;"> · ${esc(line.scopeLabel)}</span>` : ''
      const name = `${esc(line.materialName)}${scope}`
      if (line.unconverted) {
        return `
        <tbody><tr>
          <td>${name}</td>
          <td class="right nowrap">${line.plannedQty > 0 ? `${qty(line.plannedQty)} ${u}` : '-'}</td>
          <td colspan="4" style="color:${c.muted};">เทียบ BOQ ไม่ได้ จนกว่าจะรู้หน่วย</td>
        </tr></tbody>`
      }
      if (line.plannedQty <= 0) {
        return `
        <tbody><tr>
          <td>${name}</td>
          <td class="right nowrap">-</td>
          <td class="right nowrap">${qty(line.alreadyQty)} ${u}</td>
          <td class="right nowrap">${qty(line.thisDocQty)} ${u}</td>
          <td class="right nowrap">${qty(line.totalAfter)} ${u}</td>
          <td class="right nowrap" style="color:${c.muted};">ไม่มีใน BOQ</td>
        </tr></tbody>`
      }
      const over = isBoqCheckLineOver(line)
      const diff = line.totalAfter - line.plannedQty
      const override = overrideByMaterial.get(line.materialTypeId)
      const main = `
        <tbody><tr>
          <td>${name}</td>
          <td class="right nowrap">${qty(line.plannedQty)} ${u}</td>
          <td class="right nowrap">${qty(line.alreadyQty)} ${u}</td>
          <td class="right nowrap">${qty(line.thisDocQty)} ${u}</td>
          <td class="right nowrap">${qty(line.totalAfter)} ${u}</td>
          <td class="right nowrap" style="${over ? 'color:#dc2626; font-weight:700;' : `color:${c.muted};`}">${
            over ? `เกิน +${qty(diff)} ${u}` : `เหลือ ${qty(-diff)} ${u}`
          }</td>
        </tr>`
      if (!over) return `${main}</tbody>`
      return `${main}
        <tr>
          <td colspan="6" style="font-size:8px; color:${c.muted}; padding-top:0;">
            ${
              override
                ? `<strong>อนุมัติเกิน BOQ:</strong> ${esc(override.reason)} — โดย ${esc(override.approvedBy)}, ${thaiDate(override.approvedAt)}`
                : `<span style="color:#dc2626;">ยังไม่มีการอนุมัติเกิน BOQ</span>`
            }
          </td>
        </tr>
        </tbody>`
    })
    .join('')

  const heading = overLines.length > 0 ? `เกิน BOQ ${overLines.length} รายการ` : 'เทียบกับ BOQ - ไม่เกิน'
  const accent = overLines.length > 0 ? '#dc2626' : c.muted

  return `
    <div class="table-card" style="border-left: 2.5px solid ${accent};" data-pg-container>
      <div style="padding:8px 10px 0; font-size:9px; font-weight:700; color:${accent}; text-transform:uppercase;">
        ${heading} (${esc(boqCheck.scopeLabel)})
      </div>
      <table data-pg-units>
        <thead>
          <tr>
            <th>วัสดุ</th>
            <th class="right">BOQ ตามแบบ</th>
            <th class="right">ยอดสั่งก่อนหน้า</th>
            <th class="right">ใบนี้</th>
            <th class="right">รวมทั้งหมด</th>
            <th class="right">เทียบ BOQ</th>
          </tr>
        </thead>
        ${rows}
      </table>
    </div>`
}

/** "120, 121, 122, 124" -> "120–122, 124": plot names that are numbers collapse into ranges. */
function plotRanges(names: string[]): string {
  const nums = names.map((n) => (/^\d+$/.test(n) ? Number(n) : NaN))
  if (nums.some((n) => Number.isNaN(n))) return names.join(', ')
  const sorted = Array.from(new Set(nums)).sort((x, y) => x - y)
  const parts: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i <= sorted.length; i++) {
    const n = sorted[i]
    if (n === prev + 1) {
      prev = n
      continue
    }
    parts.push(start === prev ? `${start}` : `${start}–${prev}`)
    start = n
    prev = n
  }
  return parts.join(', ')
}

/** Material trail for the internal copy: for each material on this PO, which of
 * this PO's plots have already been ordered, and on which earlier POs. Everything
 * is read from the purchase orders (their assigned plots and quantities); the
 * request a line came from shows only as its PR number. Shown whether or not the
 * material has a BOQ line. */
function pastOrdersBlock(
  order: PurchaseOrder,
  past: PastOrdersForMaterial[] | null | undefined,
  boqCheck: PurchaseOrderBoqCheck | null | undefined
): string {
  if (!past) return ''
  // Only materials that have a BOQ quantity; the rest have nothing to compare.
  const keep = nonStoreMaterialIds(order)
  const withBoq = new Set(boqComparableLines(boqCheck).map((l) => l.materialTypeId).filter((id) => keep.has(id)))
  const byMaterial = new Map(past.map((p) => [p.materialTypeId, p]))
  const thisQty = new Map<number, { qty: number; unit: string }>()
  for (const it of order.purchase_order_items || []) {
    const id = it.material_type_id as number
    const cur = thisQty.get(id) || { qty: 0, unit: it.unit || it.material_types?.unit || '' }
    cur.qty += Number(it.quantity_ordered) || 0
    thisQty.set(id, cur)
  }
  const seen = new Set<number>()
  const body = (order.purchase_order_items || [])
    .filter((it) => {
      const id = it.material_type_id
      if (id == null || seen.has(id) || !withBoq.has(id)) return false
      seen.add(id)
      return true
    })
    .map((it) => {
      const entry = byMaterial.get(it.material_type_id as number)
      const name = esc(it.material_types?.name || it.description || '-')
      const mine = thisQty.get(it.material_type_id as number)
      const u = esc(entry?.unit || mine?.unit || '')
      const plotCount = entry?.myPlots.length ?? 0
      const head = `
        <tr>
          <td colspan="3" style="background:#f5f5f7; font-weight:700;">
            ${name}
            <span style="font-weight:400; color:${c.muted};"> · ใบนี้ ${qty(mine?.qty ?? 0)} ${esc(mine?.unit || '')}${plotCount > 1 ? ` ร่วม ${plotCount} แปลง` : ''}</span>
          </td>
        </tr>`
      if (!entry || entry.myPlots.length === 0) return ''

      // Plots with the same earlier POs are one row, so eight plots read as two lines.
      const groups = new Map<string, { plots: string[]; orders: typeof entry.orders }>()
      for (const plot of entry.myPlots) {
        const orders = entry.orders.filter((o) => o.coveredPlots.includes(plot))
        const key = orders.map((o) => o.poNo).sort().join('|')
        const g = groups.get(key) || { plots: [], orders }
        g.plots.push(plot)
        groups.set(key, g)
      }
      const rows = Array.from(groups.values())
        .sort((x, y) => y.orders.length - x.orders.length)
        .map((g) => {
          if (g.orders.length === 0) {
            return `
              <tr>
                <td>แปลง ${esc(plotRanges(g.plots))}</td>
                <td class="right nowrap" style="color:${c.muted};">ยังไม่เคยสั่ง</td>
                <td></td>
              </tr>`
          }
          const total = g.orders.reduce((sum, o) => sum + (o.quantity ?? 0), 0)
          const unknown = g.orders.some((o) => o.quantity == null)
          const lines = g.orders
            .map((o) => {
              const q = o.quantity != null ? `${qty(o.quantity)} ${u}` : `${qty(o.rawQuantity)} ${esc(o.rawUnit)} (ไม่ทราบหน่วยแปลง)`
              const pr = o.prNos.length > 0 ? ` · ${o.prNos.map((n) => `PR-${n}`).join(', ')}` : ''
              const share = o.totalPlots > 1 ? ` · ร่วม ${o.totalPlots} แปลง` : ''
              return `<div class="alloc-row"><span>${esc(o.poNo)} · ${thaiDate(o.orderDate)}${share}${pr}</span><span>${q}</span></div>`
            })
            .join('')
          return `
            <tr>
              <td>แปลง ${esc(plotRanges(g.plots))}</td>
              <td class="right nowrap"><strong>${qty(total)} ${u}</strong><div style="font-size:8px; color:${c.muted};">${g.orders.length} ใบ${unknown ? ' (ไม่รวมหน่วยที่แปลงไม่ได้)' : ''}</div></td>
              <td>${lines}</td>
            </tr>`
        })
        .join('')
      return `<tbody>${head}${rows}</tbody>`
    })
    .join('')
  if (!body) return ''
  return `
    <div class="table-card" data-pg-container>
      <div style="padding:8px 10px 0; font-size:9px; font-weight:700; color:${c.muted}; text-transform:uppercase;">
        สั่งแล้วก่อนใบนี้ - รายแปลง (ตามแปลงที่ระบุในใบสั่งซื้อ)
      </div>
      <table data-pg-units>
        <thead>
          <tr><th>แปลง</th><th class="right">สั่งแล้วก่อนใบนี้</th><th>ใบสั่งซื้อเดิม</th></tr>
        </thead>
        ${body}
      </table>
    </div>`
}

export function buildPurchaseOrderHtml(
  order: PurchaseOrder,
  fallbackSignatureUrl: string | null | undefined,
  slots: SignatureSlot[],
  boqCheck?: PurchaseOrderBoqCheck | null,
  /** `showAllocations`: the internal copy. The supplier-facing PO lists one
   * consolidated line per material - which request/plot each slice came from
   * is our own bookkeeping, so it is only printed when explicitly asked for.
   * The over-BOQ check is internal too and follows the same flag. */
  options: { showAllocations?: boolean; pastOrders?: PastOrdersForMaterial[] | null } = {}
): string {
  if (!cachedRegular) cachedRegular = fontBase64('Sarabun-Regular.ttf')
  if (!cachedBold) cachedBold = fontBase64('Sarabun-Bold.ttf')

  const items = order.purchase_order_items || []

  const itemRows = items
    .map((item, index) => {
      const gross = item.unit_price * item.quantity_ordered
      const net = gross - (item.discount_amount || 0)
      const discountNote =
        item.discount_amount > 0
          ? `<div class="item-discount" data-pg-first>ส่วนลด ${
              item.discount_type === 'percent' ? `${item.discount_value}%` : ''
            } -${money(item.discount_amount)}</div>`
          : ''
      // Each row is one unbreakable unit when the PO runs over several pages.
      // data-pg-first / data-pg-cont-only only matter in the extreme case of
      // a row taller than a whole page (an internal copy whose line draws on
      // dozens of requests): its request list then continues on the next
      // page as "(ต่อ)", without repeating the figures.
      const allocations = options.showAllocations ? allocationBreakdown(item) : ''
      return `
        <tr${allocations ? ' data-pg-split' : ''}>
          <td class="idx"><span data-pg-first>${index + 1}</span></td>
          <td>
            <div class="item-name">${esc(item.material_types?.name) || '-'}<span data-pg-cont-only> (ต่อ)</span></div>
            ${item.description ? `<div class="item-desc" data-pg-first>${esc(item.description)}</div>` : ''}
            ${discountNote}
            ${options.showAllocations && item.purpose ? `<div class="item-desc" data-pg-first>สำหรับ: ${esc(item.purpose)}</div>` : ''}
            ${allocations}
          </td>
          <td class="right nowrap"><span data-pg-first>${qty(item.quantity_ordered)}</span></td>
          <td class="unit"><span data-pg-first>${esc(item.unit || item.material_types?.unit) || '-'}</span></td>
          <td class="right muted"><span data-pg-first>${money(item.unit_price)}</span></td>
          <td class="right bold"><span data-pg-first>${money(net)}</span></td>
        </tr>`
    })
    .join('')

  const logoBlock = order.companies?.logo_url
    ? `<img src="${esc(order.companies.logo_url)}" class="logo-img" />`
    : `<div class="logo-box">Logo</div>`

  const vatLine =
    order.vat_percent > 0
      ? `${order.vat_percent}% (${order.vat_type === 'inclusive' ? 'รวมภาษี' : 'แยกภาษี'})`
      : 'ไม่มี VAT'

  // Show the rate the discount was entered as, not just the resulting money -
  // "ส่วนลด 5%" is checkable by the supplier, a bare number is not.
  const discountLabel =
    order.discount_type === 'percent' ? `ส่วนลด ${order.discount_value}%` : 'ส่วนลด'
  const discountRow =
    order.discount_amount > 0
      ? `<div class="kv"><span class="muted">${discountLabel}</span><span class="discount">-${money(order.discount_amount)}</span></div>`
      : ''

  // VAT-inclusive POs store the VAT-inclusive subtotal, so the print would
  // otherwise jump from "subtotal" straight to the VAT amount. Derive the
  // pre-VAT figure from the PO's own totals (total - VAT) so every PO, old or
  // new, shows it.
  const isVatInclusive = order.vat_type === 'inclusive' && Number(order.vat_percent) > 0
  const preVatRow = isVatInclusive
    ? `<div class="kv"><span class="muted">ยอดก่อนภาษี</span><span>${money(Number(order.total_amount) - Number(order.vat_amount))}</span></div>`
    : ''

  // One <div> per line of the note so that a note longer than a whole page
  // (never seen so far) can continue on the next one instead of being cut
  // off. Each line keeps pre-wrap, so spacing typed into the note survives.
  const noteLines = (order.note || '').replace(/\s+$/, '').split('\n')
  const noteBlock = order.note
    ? `<div class="card notes" data-pg-split><div class="card-label">หมายเหตุ / เงื่อนไข<span data-pg-cont-only> (ต่อ)</span></div><div class="notes-text" data-pg-lines>${noteLines
        .map((line) => `<div>${esc(line) || '&nbsp;'}</div>`)
        .join('')}</div></div>`
    : ''

  const stamp = STATUS_STAMP[order.status]
  const stampBlock = stamp
    ? `<div class="stamp" style="color:${stamp.color};border-color:${stamp.color}">${stamp.label}</div>`
    : ''

  const supplier = order.suppliers
  const company = order.companies

  // A branch chosen on the order wins over the supplier's own single
  // branch_code: it is the สาขา that actually sold the goods, and a Thai tax
  // invoice has to name that one. Falls back to the supplier record for every
  // order placed before branches existed, and for vendors that have none.
  // สำนักงานใหญ่ is the correct designation when nothing is recorded, and also
  // what branch code '00000' means.
  const branch = order.supplier_branches
  const branchCode = branch?.branch_code || supplier?.branch_code
  const supplierBranch =
    branchCode && branchCode !== '00000' ? `สาขา ${esc(branchCode)}` : 'สำนักงานใหญ่'

  // Likewise the address and contact: the branch's own, when it has them.
  const supplierAddress = branch?.address || supplier?.address
  const supplierContact = branch?.contact_name || supplier?.contact_name
  const supplierPhone = branch?.phone || supplier?.phone

  // No longer derived from the project's location - a plain note the buyer
  // types per order, not an address the system guesses at.
  const deliveryNote = order.delivery_address || ''

  // "โครงการย่อย / แปลง": one plot, a saved batch, an ad-hoc multi-select of
  // plots, or nothing - in that precedence, matching how the form and
  // po_create/po_update resolve the same three mutually exclusive sources.
  const plotScopeLine = (() => {
    if (order.plots?.name) return esc(order.plots.name)
    if (order.plot_groups?.name) return `กลุ่ม ${esc(order.plot_groups.name)}`
    const multiPlots = order.purchase_order_plots || []
    if (multiPlots.length > 0) {
      const names = multiPlots.map((p) => p.plots?.name).filter((n): n is string => !!n)
      return esc(names.join(', '))
    }
    return ''
  })()

  const signatureBoxes = slots
    .map((slot) => {
      const { name, dateLine, imageUrl } = slotContent(order, slot, fallbackSignatureUrl)
      const image = imageUrl ? `<img src="${esc(imageUrl)}" class="signature-img" />` : '<div class="signature-spacer"></div>'
      return `
        <div class="signature-box">
          ${image}
          <div class="signature-line"></div>
          <div class="signature-label">${esc(slot.label)}</div>
          <div class="signature-name">${name}</div>
          <div class="signature-date">${dateLine}</div>
        </div>`
    })
    .join('')

  // data-paginate: the document lays itself out on A4 sheets before it is
  // printed (lib/pdf/paginate.ts) - the full header on every page, rows and
  // boxes never split, page numbers in the document's own font.
  return `<!DOCTYPE html>
<html lang="th" data-paginate>
<head>
<meta charset="utf-8" />
<style>
  @page { size: A4; margin: 0; }
  @font-face {
    font-family: 'Sarabun';
    src: url(data:font/ttf;base64,${cachedRegular}) format('truetype');
    font-weight: 400;
  }
  @font-face {
    font-family: 'Sarabun';
    src: url(data:font/ttf;base64,${cachedBold}) format('truetype');
    font-weight: 700;
  }
  * { box-sizing: border-box; }
  html, body { width: 100%; }
  /* Sizes below are in CSS px against A4's 794px print width (96px/inch),
     which is the width Chromium lays this out at for both page.pdf() and the
     PNG screenshot. 10px here is ~7.5pt on paper. Keep that reference in mind
     when adjusting: this document is typeset for paper, not for a screen. */
  body {
    margin: 0;
    font-family: 'Sarabun', -apple-system, sans-serif;
    font-size: 10px;
    color: ${c.text};
    background: ${c.bg};
    /* Sarabun's regular weight at these print sizes (7.5-10pt) draws
       hairline-thin strokes - dark in color, but thin enough that many
       printers reproduce them lightly regardless of the ink color's own
       contrast. A slight text-stroke thickens every glyph in place (no
       layout/size change) so it holds ink instead of looking faint;
       currentColor keeps each element's own color, so muted text is still
       lighter than main text, just each a bit bolder on its own. */
    -webkit-text-stroke: 0.3px currentColor;
  }
  /* One .page box per A4 sheet. lib/pdf/paginate.ts fills it with at most
     1084px of content; the min-height keeps a short page full height, and the
     strip below it holds the page number. Growing the items .table-card
     ([data-pg-grow]) into the leftover height is what pins the
     totals/signature block to the bottom of the last page instead of leaving
     a dead gap under a short item list, and draws the table frame down to the
     bottom of every page before it. */
  .page { padding: 0.42in 0.45in; display: flex; flex-direction: column; min-height: 1078px; }

  /* Header
     The right column (title + number/date pills + any status stamp) is
     always taller than the company block, so centre the two against each
     other - pinning both to the top left a dead gap under the logo. */
  .header { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  .company-block { display: flex; gap: 12px; align-items: center; }
  .logo-img { width: 62px; height: 62px; border-radius: 14px; object-fit: contain; flex-shrink: 0; background: #fff; }
  .logo-box {
    width: 62px; height: 62px; border-radius: 14px; border: 1px solid ${c.cardBorder};
    background: #fff; display: flex; align-items: center; justify-content: center;
    font-size: 8px; color: ${c.muted}; flex-shrink: 0;
  }
  .company-name { font-size: 14.5px; font-weight: 700; line-height: 1.3; }
  .company-sub { font-size: 9px; color: ${c.muted}; margin-top: 1px; line-height: 1.4; }
  .title { font-size: 19px; font-weight: 700; text-align: right; letter-spacing: -0.02em; line-height: 1.15; }
  .title-th { font-size: 10px; font-weight: 400; color: ${c.muted}; text-align: right; margin-top: 1px; }
  .doc-info { margin-top: 7px; display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
  .doc-row { display: flex; align-items: center; gap: 6px; }
  .doc-label { font-size: 8px; font-weight: 700; color: ${c.muted}; text-transform: uppercase; letter-spacing: 0.04em; }
  .doc-value {
    min-width: 92px; background: #fff; border: 1px solid ${c.cardBorder}; border-radius: 7px;
    padding: 3.5px 10px; font-size: 10px; text-align: right;
  }
  .stamp {
    margin-top: 7px; border: 1.5px solid; border-radius: 6px; padding: 3px 9px;
    font-size: 9.5px; font-weight: 700; letter-spacing: 0.04em; text-align: center;
  }

  .divider { height: 1px; background: ${c.divider}; margin: 11px 0; }

  /* Cards */
  .card-row { display: flex; gap: 10px; margin-bottom: 10px; align-items: stretch; }
  .card {
    flex: 1; min-width: 0; background: #fff; border-radius: 12px; border: 1px solid ${c.cardBorder};
    padding: 10px 12px;
  }
  .card-label {
    font-size: 9px; font-weight: 700; color: ${c.accent}; text-transform: uppercase;
    letter-spacing: 0.06em; margin-bottom: 7px;
  }
  .card-line { font-size: 11.5px; margin-bottom: 3px; line-height: 1.45; }
  .card-line.name { font-weight: 700; font-size: 12.5px; }
  .card-line.muted { font-size: 10.5px; color: ${c.muted}; }
  .kv { display: flex; justify-content: space-between; gap: 10px; font-size: 11px; margin-bottom: 4px; line-height: 1.4; }
  .kv span:last-child { text-align: right; }
  .muted { color: ${c.muted}; }
  .strong { font-weight: 700; }

  /* Delivery note strip - deliberately full width and high contrast so it
     doesn't get missed among the smaller fields above it. */
  .delivery {
    background: #fff; border: 1px solid ${c.cardBorder}; border-left: 2.5px solid ${c.accent};
    border-radius: 9px; padding: 8px 12px; margin-bottom: 10px;
    display: flex; gap: 18px; align-items: baseline;
  }
  .delivery-label {
    font-size: 8px; font-weight: 700; color: ${c.accent}; text-transform: uppercase;
    letter-spacing: 0.06em; white-space: nowrap;
  }
  .delivery-text { font-size: 10px; flex: 1; line-height: 1.45; }
  .delivery-date { font-size: 9.5px; white-space: nowrap; }

  /* Items table */
  table { width: 100%; border-collapse: collapse; }
  .table-card { background: #fff; border-radius: 12px; border: 1px solid ${c.cardBorder}; overflow: hidden; margin-bottom: 10px; }
  thead tr { background: ${c.tableHead}; }
  th {
    text-align: left; padding: 7px 10px; font-size: 8px; font-weight: 700; color: ${c.muted};
    text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1.5px solid ${c.divider};
  }
  th.right, td.right { text-align: right; }
  td { padding: 7px 10px; font-size: 10px; border-top: 1px solid ${c.cardBorder}; vertical-align: top; }
  tr { page-break-inside: avoid; }
  .idx { color: ${c.muted}; width: 26px; }
  .unit { color: ${c.muted}; font-size: 9.5px; width: 46px; }
  .item-name { font-size: 10px; }
  .item-alloc { margin-top: 3px; padding-left: 6px; border-left: 2px solid ${c.muted}; }
  .alloc-row { display: flex; justify-content: space-between; gap: 8px; font-size: 8px; color: ${c.muted}; line-height: 1.5; }
  .item-desc { font-size: 8.5px; color: ${c.muted}; margin-top: 1px; line-height: 1.4; }
  .item-discount { font-size: 8.5px; color: #dc2626; margin-top: 1px; }
  .nowrap { white-space: nowrap; }
  .bold { font-weight: 700; }
  .discount { color: #dc2626; }

  /* Totals + amount in words share a row so the spelled-out figure sits
     directly beside the numeric one it certifies. */
  .bottom-row { display: flex; gap: 10px; align-items: stretch; margin-bottom: 10px; }
  .words-card {
    flex: 1; background: #fff; border-radius: 12px; border: 1px solid ${c.cardBorder};
    padding: 10px 12px; display: flex; flex-direction: column; justify-content: center;
  }
  .words-text { font-size: 12.5px; font-weight: 700; line-height: 1.5; }
  .totals-card { width: 215px; flex-shrink: 0; background: #fff; border-radius: 12px; border: 1px solid ${c.cardBorder}; padding: 10px 12px; }
  .totals-divider { height: 1px; background: ${c.divider}; margin: 5px 0; }
  .totals-final { display: flex; justify-content: space-between; font-size: 13.5px; font-weight: 700; }

  .notes { margin-bottom: 10px; }
  .notes-text { font-size: 9.5px; color: ${c.muted}; line-height: 1.5; white-space: pre-wrap; }

  /* Signatures
     Fixed-width boxes centered as a group rather than flex:1 (which used to
     stretch each one to half the page width). flex-wrap so a customized
     document with more than 2-3 slots drops to a second row instead of
     overflowing the page width. */
  .signature-row { display: flex; flex-wrap: wrap; justify-content: center; column-gap: 28px; row-gap: 16px; margin-top: 18px; page-break-inside: avoid; }
  .signature-box { flex: 0 0 165px; text-align: center; }
  /* Height must match .signature-spacer exactly or the signed column sits
     lower than the blank ones and the three rules stop aligning. */
  .signature-img { height: 48px; object-fit: contain; object-position: bottom; margin-bottom: 3px; }
  .signature-spacer { height: 48px; margin-bottom: 3px; }
  .signature-line { height: 1px; background: #d2d2d7; margin-bottom: 5px; }
  .signature-label { font-size: 9.5px; font-weight: 700; }
  .signature-name { font-size: 8.5px; color: ${c.muted}; margin-top: 1px; min-height: 11px; }
  .signature-date { font-size: 8px; color: ${c.muted}; margin-top: 4px; }
${PAGINATE_CSS}
</style>
</head>
<body>
  <div class="sheet" data-pg-source>
  <div class="page">
    <div data-pg-top>
    <div class="header">
      <div class="company-block">
        ${logoBlock}
        <div>
          <div class="company-name">${esc(company?.name) || '-'}</div>
          ${company?.address ? `<div class="company-sub">${esc(company.address)}</div>` : ''}
          <div class="company-sub">
            ${company?.tax_id ? `เลขประจำตัวผู้เสียภาษี: ${esc(company.tax_id)}` : ''}
            ${company?.phone ? `${company?.tax_id ? ' &nbsp;·&nbsp; ' : ''}โทร. ${esc(company.phone)}` : ''}
          </div>
        </div>
      </div>
      <div>
        <div class="title">Purchase Order</div>
        <div class="title-th">ใบสั่งซื้อ</div>
        <div class="doc-info">
          <div class="doc-row"><span class="doc-label">เลขที่</span><span class="doc-value">${esc(order.po_no)}</span></div>
          <div class="doc-row"><span class="doc-label">วันที่</span><span class="doc-value">${thaiDate(order.order_date)}</span></div>
        </div>
        ${stampBlock}
      </div>
    </div>

    <div class="divider"></div>

    <div class="card-row">
      <div class="card">
        <div class="card-label">ผู้จำหน่าย / Supplier</div>
        <div class="card-line name">${esc(supplier?.name) || '-'}</div>
        <div class="card-line muted">${esc(supplierAddress) || '-'}</div>
        <div class="card-line muted">เลขประจำตัวผู้เสียภาษี: ${esc(supplier?.tax_id) || '-'} &nbsp;·&nbsp; ${supplierBranch}</div>
        <div class="card-line muted">
          ผู้ติดต่อ: ${esc(supplierContact) || '-'}${supplierPhone ? ` &nbsp;·&nbsp; โทร. ${esc(supplierPhone)}` : ''}
        </div>
      </div>
      <div class="card">
        <div class="card-label">รายละเอียดคำสั่งซื้อ</div>
        ${kv('โครงการ', esc(order.projects?.name) || '-')}
        ${kv('โครงการย่อย / แปลง', plotScopeLine || '-')}
        ${order.purchase_requests?.pr_no ? kv('อ้างอิงใบขอซื้อ', `PR-${order.purchase_requests.pr_no}`) : ''}
        ${options.showAllocations ? kv('สำเนา', 'ภายใน - แสดงที่มาจากใบขอซื้อ/แปลง') : ''}
        ${kv('ผู้ขอซื้อ', esc(order.creator?.full_name) || '-')}
        ${kv('เงื่อนไขชำระเงิน', esc(order.payment_terms) || 'ไม่ระบุ', { strong: true })}
        ${kv('ภาษีมูลค่าเพิ่ม', vatLine)}
      </div>
    </div>

    ${
      deliveryNote || order.expected_delivery_date
        ? `<div class="delivery">
             <span class="delivery-label">หมายเหตุการจัดส่ง</span>
             <span class="delivery-text">${esc(deliveryNote) || '-'}</span>
             ${
               order.expected_delivery_date
                 ? `<span class="delivery-date"><span class="muted">กำหนดส่ง</span> <strong>${thaiDate(order.expected_delivery_date)}</strong></span>`
                 : ''
             }
           </div>`
        : ''
    }
    </div>

    <div data-pg-flow>
    <div class="table-card" data-pg-container data-pg-grow>
      <table>
        <thead>
          <tr>
            <th class="idx">ลำดับ</th>
            <th>รายการ</th>
            <th class="right">จำนวน</th>
            <th class="unit">หน่วย</th>
            <th class="right">ราคา/หน่วย</th>
            <th class="right">จำนวนเงิน</th>
          </tr>
        </thead>
        <tbody data-pg-units>${itemRows}</tbody>
      </table>
    </div>

    ${options.showAllocations ? pastOrdersBlock(order, options.pastOrders, boqCheck) : ''}
    ${options.showAllocations ? boqCheckBlock(order, boqCheck, order.outside_boq_reason, options.pastOrders) : ''}

    <div class="bottom-row" data-pg-keep-with-prev>
      <div class="words-card">
        <div class="card-label">จำนวนเงินรวมทั้งสิ้น (ตัวอักษร)</div>
        <div class="words-text">${esc(bahtText(order.total_amount))}</div>
      </div>
      <div class="totals-card">
        <div class="kv"><span class="muted">รวมเป็นเงิน${isVatInclusive ? ' (รวมภาษี)' : ''}</span><span>${money(order.subtotal)}</span></div>
        ${discountRow}
        ${preVatRow}
        <div class="kv"><span class="muted">ภาษีมูลค่าเพิ่ม ${order.vat_percent > 0 ? `${order.vat_percent}%` : ''}</span><span>${money(order.vat_amount)}</span></div>
        <div class="totals-divider"></div>
        <div class="totals-final"><span>รวมทั้งสิ้น</span><span>฿${money(order.total_amount)}</span></div>
      </div>
    </div>

    ${noteBlock}

    <div class="signature-row">${signatureBoxes}</div>
    </div>
  </div>
  <div class="sheet-footer">หน้า <span data-pg-no>1</span> / <span data-pg-total>1</span></div>
  </div>
  <script>${PAGINATE_SCRIPT}</script>
</body>
</html>`
}
