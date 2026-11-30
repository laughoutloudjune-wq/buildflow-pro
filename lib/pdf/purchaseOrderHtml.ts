import fs from 'fs'
import path from 'path'
import { bahtText } from '@/lib/bahtText'
import type { PurchaseOrder, PurchaseOrderItem } from '@/lib/types/procurement'
import { allocationRows } from '@/lib/procurement/allocations'
import type { SignatureSlot } from '@/lib/types/signatures'
import { isBoqCheckLineOver, type BoqCheckLine, type BoqCheckOverride } from '@/lib/procurement/boqControl'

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
  return `<div class="item-alloc">${rows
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

/** Same table the on-screen BoqCheckPanel shows, so the paper being signed
 * carries the same numbers as the screen (BOQ_CONTROL_PLAN.md 9.4). Renders
 * nothing when there's nothing to check (no plot scope, no BOQ lines) or
 * when everything is within budget and unremarkable - a printed PO that
 * only ever shows this section when it matters stays readable. */
function boqCheckBlock(boqCheck: PurchaseOrderBoqCheck | null | undefined, outsideBoqReason: string | null): string {
  if (!boqCheck) return ''
  if (boqCheck.isOutsideBoq) {
    return `
      <div class="table-card" style="padding:8px 10px; font-size:9.5px; color:${c.muted};">
        ใบสั่งซื้อนี้ทำเครื่องหมายว่า &quot;ซื้อนอก BOQ&quot; (พื้นที่ส่วนกลาง / ของใช้สำนักงาน / เครื่องจักร ฯลฯ) - ไม่นำมาเทียบกับ BOQ
        ${outsideBoqReason ? `<br /><strong>เหตุผล:</strong> ${esc(outsideBoqReason)}` : ''}
      </div>`
  }
  if (boqCheck.lines.length === 0) return ''

  const overrideByMaterial = new Map(boqCheck.existingOverrides.map((o) => [o.materialTypeId, o]))
  const overLines = boqCheck.lines.filter(isBoqCheckLineOver)
  if (overLines.length === 0) return ''

  const rows = overLines
    .map((line) => {
      const override = overrideByMaterial.get(line.materialTypeId)
      const diff = line.totalAfter - line.plannedQty
      return `
        <tr>
          <td>${esc(line.materialName)}</td>
          <td class="right nowrap">${qty(line.plannedQty)} ${esc(line.unit)}</td>
          <td class="right nowrap">${qty(line.alreadyQty)} ${esc(line.unit)}</td>
          <td class="right nowrap">${qty(line.thisDocQty)} ${esc(line.unit)}</td>
          <td class="right nowrap">${qty(line.totalAfter)} ${esc(line.unit)}</td>
          <td class="right nowrap" style="color:#dc2626;">+${qty(diff)} ${esc(line.unit)}</td>
        </tr>
        <tr>
          <td colspan="6" style="font-size:8px; color:${c.muted}; padding-top:0;">
            ${
              override
                ? `<strong>อนุมัติเกิน BOQ:</strong> ${esc(override.reason)} — โดย ${esc(override.approvedBy)}, ${thaiDate(override.approvedAt)}`
                : `<span style="color:#dc2626;">ยังไม่มีการอนุมัติเกิน BOQ</span>`
            }
          </td>
        </tr>`
    })
    .join('')

  return `
    <div class="table-card" style="border-left: 2.5px solid #dc2626;">
      <div style="padding:8px 10px 0; font-size:9px; font-weight:700; color:#dc2626; text-transform:uppercase;">
        เกิน BOQ ${overLines.length} รายการ (${esc(boqCheck.scopeLabel)})
      </div>
      <table>
        <thead>
          <tr>
            <th>วัสดุ</th>
            <th class="right">BOQ ตามแบบ</th>
            <th class="right">ยอดสั่งก่อนหน้า</th>
            <th class="right">ใบนี้</th>
            <th class="right">รวมทั้งหมด</th>
            <th class="right">เกิน</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`
}


// Runs inside the rendered page (headless Chromium), not in the app. Moves the
// header block, each item row and each closing block (BOQ check, totals, notes,
// signatures) onto fixed-height sheets, starting a new sheet - with the full
// header and the table header repeated - whenever the next piece would overflow.
// Pieces are never split. The renderer waits for body[data-paginated].
const PAGINATE_SCRIPT = `
(async function () {
  try {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await Promise.all(Array.prototype.map.call(document.images, function (img) {
      return img.complete ? null : new Promise(function (r) { img.onload = img.onerror = r; });
    }));
    var src = document.getElementById('src');
    var top = src.querySelector('.top');
    var thead = src.querySelector('.table-card thead');
    var rows = Array.prototype.slice.call(src.querySelectorAll('.table-card tbody tr'));
    var tail = Array.prototype.slice.call(src.querySelector('.tail').children);
    var pages = [];
    function newPage(withTable) {
      var pg = document.createElement('div');
      pg.className = 'page measuring';
      var inner = document.createElement('div');
      inner.className = 'inner';
      pg.appendChild(inner);
      inner.appendChild(top.cloneNode(true));
      var ctx = { pg: pg, inner: inner, tbody: null };
      if (withTable) {
        var card = document.createElement('div');
        card.className = 'table-card';
        var table = document.createElement('table');
        table.appendChild(thead.cloneNode(true));
        ctx.tbody = document.createElement('tbody');
        table.appendChild(ctx.tbody);
        card.appendChild(table);
        inner.appendChild(card);
      }
      document.body.appendChild(pg);
      pages.push(pg);
      return ctx;
    }
    function over(c) { return c.inner.scrollHeight > c.inner.clientHeight + 0.5; }
    var cur = newPage(true);
    rows.forEach(function (r) {
      cur.tbody.appendChild(r);
      if (over(cur) && cur.tbody.children.length > 1) {
        cur.tbody.removeChild(r);
        cur = newPage(true);
        cur.tbody.appendChild(r);
      }
    });
    tail.forEach(function (el) {
      cur.inner.appendChild(el);
      if (over(cur)) {
        cur.inner.removeChild(el);
        cur = newPage(false);
        cur.inner.appendChild(el);
      }
    });
    src.parentNode.removeChild(src);
    pages.forEach(function (pg) { pg.classList.remove('measuring'); });
    pages[pages.length - 1].classList.add('last');
  } catch (e) {
    console.error('paginate failed', e);
  }
  document.body.setAttribute('data-paginated', '1');
})();
`

export function buildPurchaseOrderHtml(
  order: PurchaseOrder,
  fallbackSignatureUrl: string | null | undefined,
  slots: SignatureSlot[],
  boqCheck?: PurchaseOrderBoqCheck | null,
  /** `showAllocations`: the internal copy. The supplier-facing PO lists one
   * consolidated line per material - which request/plot each slice came from
   * is our own bookkeeping, so it is only printed when explicitly asked for.
   * The over-BOQ check is internal too and follows the same flag. */
  options: { showAllocations?: boolean } = {}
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
          ? `<div class="item-discount">ส่วนลด ${
              item.discount_type === 'percent' ? `${item.discount_value}%` : ''
            } -${money(item.discount_amount)}</div>`
          : ''
      return `
        <tr>
          <td class="idx">${index + 1}</td>
          <td>
            <div class="item-name">${esc(item.material_types?.name) || '-'}</div>
            ${item.description ? `<div class="item-desc">${esc(item.description)}</div>` : ''}
            ${discountNote}
            ${options.showAllocations && item.purpose ? `<div class="item-desc">สำหรับ: ${esc(item.purpose)}</div>` : ''}
            ${options.showAllocations ? allocationBreakdown(item) : ''}
          </td>
          <td class="right nowrap">${qty(item.quantity_ordered)}</td>
          <td class="unit">${esc(item.unit || item.material_types?.unit) || '-'}</td>
          <td class="right muted">${money(item.unit_price)}</td>
          <td class="right bold">${money(net)}</td>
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

  const noteBlock = order.note
    ? `<div class="card notes"><div class="card-label">หมายเหตุ / เงื่อนไข</div><div class="notes-text">${esc(order.note)}</div></div>`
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

  return `<!DOCTYPE html>
<html lang="th">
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
  /* A4 at 96dpi is 1122.24px tall; the PDF route reserves 0.4in (38.4px) of
     that for the footer template, leaving ~1084px of printable page - a few
     px of safety margin below that so a PO that just barely fits doesn't
     get tipped onto an accidental blank second page. Stretching .page to
     that height and growing .table-card into the leftover space is what
     pins the totals/signature block to the bottom of the page instead of
     leaving a dead gap under a short item list. Has no effect once the
     item list is naturally taller than one page - flex-grow only adds
     space, it never forces the table shorter. */
  .page { padding: 0.42in 0.45in; height: 1078px; overflow: hidden; }
  /* Pagination is done explicitly by the script at the bottom of the document
     (see paginate()): it measures real rendered heights and fills one fixed-size
     .page at a time, repeating the full header and table header on each. This
     replaces relying on the browser's CSS fragmentation, which clipped and
     split boxes at page edges in the deployed Chromium. */
  .page .inner { height: 100%; display: flex; flex-direction: column; }
  .page.measuring .table-card { flex: none; }
  .page:not(.last) { break-after: page; page-break-after: always; }
  @media screen { .page + .page { border-top: 1px dashed #c7c7cc; } }
  #src { display: block; height: auto; overflow: visible; }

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
  .table-card { background: #fff; border-radius: 12px; border: 1px solid ${c.cardBorder}; margin-bottom: 10px; flex: 1 1 auto; }
  thead tr { background: ${c.tableHead}; }
  th {
    text-align: left; padding: 7px 10px; font-size: 8px; font-weight: 700; color: ${c.muted};
    text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1.5px solid ${c.divider};
  }
  th.right, td.right { text-align: right; }
  td { padding: 7px 10px; font-size: 10px; border-top: 1px solid ${c.cardBorder}; vertical-align: top; }
  /* Pagination: rows never split, the header row repeats on every page, and
     each card/totals/signature box stays whole but they flow on directly after the last row (no forced grouping, which left big blank gaps) - Chromium otherwise slices a
     flex box (e.g. the totals card) straight through the middle at a page
     boundary. overflow:hidden is deliberately NOT used on .table-card: it
     clips the table where it is fragmented across pages. */
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  .card, .card-row, .delivery, .bottom-row, .notes, .words-card, .totals-card, .table-card.boq { break-inside: avoid; }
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
</style>
</head>
<body>
  <div class="page" id="src">
    <div class="top">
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

    <div class="table-card">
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
        <tbody>${itemRows}</tbody>
      </table>
    </div>

    <div class="tail">
    ${options.showAllocations ? boqCheckBlock(boqCheck, order.outside_boq_reason) : ''}

    <div class="bottom-row">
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
  <script>${PAGINATE_SCRIPT}</script>
</body>
</html>`
}
