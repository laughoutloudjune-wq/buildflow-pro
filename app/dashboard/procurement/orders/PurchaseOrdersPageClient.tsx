'use client'
import { useTour } from '@/components/tour/TourProvider'

import { useEffect, useMemo, useState } from 'react'
import { useUrlNumber, useUrlState, useSkipFirstEffect, useUrlString, useUrlFlag } from '@/lib/use-url-state'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { ArrowDown, ArrowUp, ArrowUpDown, Copy, Layers, Loader2, PackageCheck, Plus, Trash2 } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import Pagination, { usePagedRows } from '@/components/ui/Pagination'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageToolbar } from '@/components/ui/PageToolbar'
import { TableFrame } from '@/components/ui/TableFrame'
import { EmptyState } from '@/components/ui/EmptyState'
import ReasonDialog from '@/components/ui/ReasonDialog'
import { useToast } from '@/components/ui/Toast'
import { formatCurrency } from '@/lib/currency'
import PurchaseOrderModal from '@/components/procurement/PurchaseOrderModal'
import PurchaseOrderCreateModal from '@/components/procurement/PurchaseOrderCreateModal'
import type { PurchaseOrderFormOptions } from '@/components/procurement/PurchaseOrderForm'
import GoodsReceiptModal from '@/components/procurement/GoodsReceiptModal'
import {
  duplicatePurchaseOrders,
  deletePurchaseOrders,
} from '@/actions/procurement-actions'
import type { PurchaseOrder } from '@/lib/types/procurement'
import { PO_STATUS_LABEL as STATUS_LABEL, PO_STATUS_DOT as STATUS_DOT, PO_STATUS_TEXT as STATUS_TEXT } from '@/lib/status-labels'

/** First material line plus a count of how many more, for a quick "what's
 * in this PO" glance without opening it. Item order isn't guaranteed by the
 * schema - this is a hint, not a promise of line 1. */
function materialSummary(order: PurchaseOrder): { label: string; extra: number } {
  const items = order.purchase_order_items || []
  if (items.length === 0) return { label: '-', extra: 0 }
  return { label: items[0].material_types?.name || '-', extra: items.length - 1 }
}

const PAGE_SIZE = 25

type SortKey = 'po_no' | 'status' | 'supplier' | 'company' | 'project' | 'date' | 'total'

function SortableHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = 'left',
}: {
  label: string
  sortKey: SortKey
  activeKey: SortKey
  direction: 'asc' | 'desc'
  onSort: (key: SortKey) => void
  align?: 'left' | 'right'
}) {
  const isActive = activeKey === sortKey
  const Icon = isActive ? (direction === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown
  return (
    <th className={`px-4 py-3 ${align === 'right' ? 'text-right' : ''}`}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 hover:text-slate-700 ${isActive ? 'text-slate-800' : ''}`}
      >
        {label}
        <Icon className={`h-3 w-3 ${isActive ? 'text-indigo-600' : 'text-slate-300'}`} />
      </button>
    </th>
  )
}

export default function PurchaseOrdersPageClient({
  orders,
  options,
  initialError,
}: {
  orders: PurchaseOrder[]
  options: PurchaseOrderFormOptions
  initialError?: string | null
}) {
  useTour('po-list')
  const router = useRouter()
  const toast = useToast()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [isDuplicating, setIsDuplicating] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false)
  const [viewOrderId, setViewOrderId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  // Receiving straight from the list: the same window as on the PO page.
  const [receiveOrder, setReceiveOrder] = useState<PurchaseOrder | null>(null)

  useEffect(() => {
    if (initialError) toast.error(initialError)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialError])

  const [search, setSearch] = useUrlString('q', '')
  const [supplierFilter, setSupplierFilter] = useUrlString('supplier', '')
  const [projectFilter, setProjectFilter] = useUrlString('project', '')
  const [companyFilter, setCompanyFilter] = useUrlString('company', '')
  const [dateFrom, setDateFrom] = useUrlString('from', '')
  const [dateTo, setDateTo] = useUrlString('to', '')
  const [onlyWaiting, setOnlyWaiting] = useUrlFlag('waiting', false)
  const [sortKey, setSortKey] = useUrlState<SortKey>('sort', 'date')
  const [sortDir, setSortDir] = useUrlState<'asc' | 'desc'>('dir', 'desc', ['asc', 'desc'] as const)
  const sort = { key: sortKey, direction: sortDir }
  const setSort = (next: (prev: { key: SortKey; direction: 'asc' | 'desc' }) => { key: SortKey; direction: 'asc' | 'desc' }) => {
    const n = next(sort)
    setSortKey(n.key)
    setSortDir(n.direction)
  }
  const [page, setPage] = useUrlNumber('page', 1)
  const collator = useMemo(() => new Intl.Collator('th', { numeric: true, sensitivity: 'base' }), [])

  useSkipFirstEffect(() => {
    setPage(1)
  }, [search, supplierFilter, projectFilter, companyFilter, dateFrom, dateTo, onlyWaiting])

  function toggleSort(key: SortKey) {
    setSort((prev) => (prev.key === key ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: 'asc' }))
  }

  function clearFilters() {
    setSearch('')
    setSupplierFilter('')
    setProjectFilter('')
    setCompanyFilter('')
    setDateFrom('')
    setDateTo('')
    setOnlyWaiting(false)
  }

  const supplierOptions = useMemo(
    () => Array.from(new Set(orders.map((o) => o.suppliers?.name).filter((v): v is string => !!v))).sort((a, b) => collator.compare(a, b)),
    [orders, collator]
  )
  const projectOptions = useMemo(
    () => Array.from(new Set(orders.map((o) => o.projects?.name).filter((v): v is string => !!v))).sort((a, b) => collator.compare(a, b)),
    [orders, collator]
  )
  const companyOptions = useMemo(
    () => Array.from(new Set(orders.map((o) => o.companies?.name).filter((v): v is string => !!v))).sort((a, b) => collator.compare(a, b)),
    [orders, collator]
  )

  // Not received yet = sent and waiting for goods, or only partly received.
  // Counted over every PO (ignoring the other filters) so the number is stable.
  const waitingCount = useMemo(
    () => orders.filter((o) => o.status === 'sent' || o.status === 'partially_received').length,
    [orders]
  )

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    let result = orders

    if (onlyWaiting) result = result.filter((o) => o.status === 'sent' || o.status === 'partially_received')
    if (supplierFilter) result = result.filter((o) => o.suppliers?.name === supplierFilter)
    if (projectFilter) result = result.filter((o) => o.projects?.name === projectFilter)
    if (companyFilter) result = result.filter((o) => o.companies?.name === companyFilter)
    if (dateFrom || dateTo) {
      result = result.filter((o) => {
        const d = o.order_date
        if (!d) return false
        if (dateFrom && d < dateFrom) return false
        if (dateTo && d > dateTo) return false
        return true
      })
    }
    if (q) {
      result = result.filter((o) => {
        const materials = (o.purchase_order_items || []).map((i) => i.material_types?.name || '').join(' ')
        const haystack = `${o.po_no} ${o.suppliers?.name || ''} ${o.projects?.name || ''} ${o.companies?.name || ''} ${materials}`.toLowerCase()
        return haystack.includes(q)
      })
    }

    const dir = sort.direction === 'asc' ? 1 : -1
    return [...result].sort((a, b) => {
      switch (sort.key) {
        case 'po_no':
          return collator.compare(a.po_no, b.po_no) * dir
        case 'status':
          return collator.compare(STATUS_LABEL[a.status], STATUS_LABEL[b.status]) * dir
        case 'supplier':
          return collator.compare(a.suppliers?.name || '', b.suppliers?.name || '') * dir
        case 'company':
          return collator.compare(a.companies?.name || '', b.companies?.name || '') * dir
        case 'project':
          return collator.compare(a.projects?.name || '', b.projects?.name || '') * dir
        case 'date': {
          const da = a.order_date || ''
          const db = b.order_date || ''
          return da < db ? -dir : da > db ? dir : 0
        }
        case 'total':
          return (a.total_amount - b.total_amount) * dir
        default:
          return 0
      }
    })
  }, [orders, search, supplierFilter, projectFilter, companyFilter, dateFrom, dateTo, onlyWaiting, sort, collator])

  const { pageCount, currentPage, pagedRows } = usePagedRows(rows, page, PAGE_SIZE)

  const grandTotal = useMemo(() => rows.reduce((sum, o) => sum + o.total_amount, 0), [rows])
  const selectedTotal = useMemo(
    () => rows.filter((o) => selected.has(o.id)).reduce((sum, o) => sum + o.total_amount, 0),
    [rows, selected]
  )
  const allSelected = rows.length > 0 && rows.every((o) => selected.has(o.id))

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(rows.map((o) => o.id)))
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function handleDuplicateSelected() {
    if (selected.size === 0) return
    const ids = Array.from(selected)
    setIsDuplicating(true)
    duplicatePurchaseOrders(ids)
      .then(({ created, failed }) => {
        setSelected(new Set())
        router.refresh()
        if (created.length > 0) toast.success(`ทำสำเนาใบสั่งซื้อแล้ว ${created.length} รายการ (บันทึกเป็นร่าง)`)
        if (failed > 0) toast.error(`ทำสำเนาไม่สำเร็จ ${failed} รายการ`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'ทำสำเนาไม่สำเร็จ'))
      .finally(() => setIsDuplicating(false))
  }

  function handleDeleteSelected() {
    if (selected.size === 0) return
    setIsDeleteConfirmOpen(true)
  }

  function handleConfirmDeleteSelected(reason: string) {
    const ids = Array.from(selected)
    setIsDeleting(true)
    deletePurchaseOrders(ids, reason)
      .then(({ deleted, failed, errors }) => {
        setSelected(new Set())
        setIsDeleteConfirmOpen(false)
        router.refresh()
        if (deleted > 0) toast.success(`ลบใบสั่งซื้อแล้ว ${deleted} รายการ`)
        if (failed > 0) toast.error(`ลบไม่สำเร็จ ${failed} รายการ${errors[0] ? `: ${errors[0]}` : ''}`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'ลบไม่สำเร็จ'))
      .finally(() => setIsDeleting(false))
  }

  const dateHeader = 'วันที่สั่งซื้อ'

  return (
    <PageContainer width="wide">
      <PageHeader
        title="ใบสั่งซื้อ (PO)"
        subtitle="ใบสั่งซื้อวัสดุที่ออกให้ผู้จำหน่าย ติดตามสถานะจนถึงชำระเงิน"
        actions={
          <div className="flex items-center gap-2">
            <Link href="/dashboard/procurement/orders/combine">
              <Button variant="secondary">
                <Layers className="h-4 w-4" /> รวมคำขอซื้อ
              </Button>
            </Link>
            <Button onClick={() => setCreating(true)} data-tour="po-create">
              <Plus className="h-4 w-4" /> สร้างใบสั่งซื้อ
            </Button>
          </div>
        }
      />

      <div>
        <button
          type="button"
          onClick={() => setOnlyWaiting(!onlyWaiting)}
          aria-pressed={onlyWaiting}
          title="กดเพื่อแสดงเฉพาะใบสั่งซื้อที่ยังรับของไม่ครบ"
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
            onlyWaiting
              ? 'border-indigo-600 bg-indigo-600 text-white'
              : 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
          }`}
        >
          <PackageCheck className="h-3.5 w-3.5" />
          ยังไม่ได้รับของ <span className="font-semibold">{waitingCount}</span> ใบ
        </button>
      </div>

      <PageToolbar
        search={{ value: search, onChange: setSearch, placeholder: 'ค้นหาเลขที่ PO / ผู้จำหน่าย / โครงการ / วัสดุ' }}
        activeFilters={[
          ...(search.trim() ? [{ label: `ค้นหา "${search.trim()}"`, onRemove: () => setSearch('') }] : []),
          ...(supplierFilter ? [{ label: supplierFilter, onRemove: () => setSupplierFilter('') }] : []),
          ...(projectFilter ? [{ label: projectFilter, onRemove: () => setProjectFilter('') }] : []),
          ...(companyFilter ? [{ label: companyFilter, onRemove: () => setCompanyFilter('') }] : []),
          ...(onlyWaiting ? [{ label: 'ยังไม่ได้รับของ', onRemove: () => setOnlyWaiting(false) }] : []),
          ...(dateFrom || dateTo ? [{ label: `${dateHeader} ${dateFrom || '…'} – ${dateTo || '…'}`, onRemove: () => { setDateFrom(''); setDateTo('') } }] : []),
        ]}
        onReset={clearFilters}
      >
        <select value={supplierFilter} onChange={(e) => setSupplierFilter(e.target.value)} aria-label="ผู้จำหน่าย" className="min-w-[10rem]">
          <option value="">ทุกผู้จำหน่าย</option>
          {supplierOptions.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label="โครงการ" className="min-w-[10rem]">
          <option value="">ทุกโครงการ</option>
          {projectOptions.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        <select value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)} aria-label="บริษัทผู้ซื้อ" className="min-w-[10rem]">
          <option value="">ทุกบริษัทผู้ซื้อ</option>
          {companyOptions.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        <div className="flex items-center gap-1.5">
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label={`${dateHeader} จาก`} title={`${dateHeader} จาก`} />
          <span className="text-slate-400" aria-hidden>–</span>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label={`${dateHeader} ถึง`} title={`${dateHeader} ถึง`} />
        </div>
      </PageToolbar>

      {selected.size > 0 && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-indigo-100 bg-indigo-50/60 px-4 py-3">
          <span className="text-sm text-indigo-800">
            เลือกแล้ว <span className="font-semibold">{selected.size}</span> รายการ · ยอดรวม{' '}
            <span className="font-semibold">฿{formatCurrency(selectedTotal)}</span>
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={handleDuplicateSelected} disabled={isDuplicating}>
              {isDuplicating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />} ทำสำเนา
            </Button>
            <Button type="button" size="sm" variant="danger" onClick={handleDeleteSelected} disabled={isDeleting}>
              {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} ลบ
            </Button>
          </div>
        </Card>
      )}

      <TableFrame>
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-sm">
          <span className="text-slate-500">
            ผลลัพธ์ <span className="font-semibold text-slate-700">{rows.length}</span> รายการ
          </span>
          <span className="text-slate-500">
            ยอดรวมทั้งหมด: <span className="font-semibold text-slate-800">฿{formatCurrency(grandTotal)}</span>
          </span>
        </div>
          <table>
            <thead>
              <tr>
                <th className="w-10 px-4 py-3">
                  <input type="checkbox" checked={allSelected} onChange={toggleAll} disabled={rows.length === 0} />
                </th>
                <SortableHeader label="เลขที่ PO" sortKey="po_no" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
                <SortableHeader label="สถานะ" sortKey="status" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
                <SortableHeader label="ผู้จำหน่าย" sortKey="supplier" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
                <SortableHeader label="โครงการ" sortKey="project" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
                <th className="hidden px-3 py-3 xl:table-cell">
                  <button type="button" onClick={() => toggleSort('company')} className="inline-flex items-center gap-1 hover:text-slate-700">บริษัทผู้ซื้อ <ArrowUpDown className={`h-3 w-3 ${sort.key === 'company' ? 'text-indigo-600' : 'text-slate-300'}`} /></button>
                </th>
                <th className="hidden px-3 py-3 2xl:table-cell">วัสดุ</th>
                <SortableHeader label="วันที่" sortKey="date" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
                <SortableHeader label="ยอดรวม" sortKey="total" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="right" />
                <th className="px-4 py-3"><span className="sr-only">รับของ</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="p-0">
                    <EmptyState
                      variant={search.trim() || supplierFilter || projectFilter || companyFilter || dateFrom || dateTo || onlyWaiting ? 'no-results' : 'empty'}
                      title={search.trim() || supplierFilter || projectFilter || companyFilter || dateFrom || dateTo || onlyWaiting ? 'ไม่พบใบสั่งซื้อตามตัวกรองนี้' : 'ยังไม่มีใบสั่งซื้อ'}
                      description={search.trim() || supplierFilter || projectFilter || companyFilter || dateFrom || dateTo || onlyWaiting ? 'ลองเปลี่ยนหรือล้างตัวกรอง' : 'กด "สร้างใบสั่งซื้อ" หรือ "รวมคำขอซื้อ" เพื่อเริ่มต้น'}
                    />
                  </td>
                </tr>
              ) : (
                pagedRows.map((o) => {
                  const dateValue = o.order_date
                  const { label: materialLabel, extra: materialExtra } = materialSummary(o)
                  return (
                    <tr key={o.id} className="transition-colors hover:bg-slate-50">
                      <td className="px-4 py-1.5">
                        <input type="checkbox" checked={selected.has(o.id)} onChange={() => toggleOne(o.id)} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        <button type="button" onClick={() => setViewOrderId(o.id)} data-tour="po-open" className="font-mono font-medium text-indigo-600 hover:underline">
                          {o.po_no}
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${STATUS_TEXT[o.status]}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[o.status]}`} />
                          {STATUS_LABEL[o.status]}
                        </span>
                      </td>
                      <td className="max-w-[11rem] truncate px-3 py-1.5 text-slate-700" title={o.suppliers?.name || ''}>{o.suppliers?.name || '-'}</td>
                      <td className="max-w-[10rem] truncate px-3 py-1.5 text-slate-700" title={o.projects?.name || ''}>{o.projects?.name || '-'}</td>
                      <td className="hidden max-w-[10rem] truncate px-3 py-1.5 text-slate-500 xl:table-cell" title={o.companies?.name || ''}>{o.companies?.name || '-'}</td>
                      <td className="hidden max-w-[12rem] truncate px-3 py-1.5 text-slate-500 2xl:table-cell" title={materialLabel}>
                        {materialLabel}{materialExtra > 0 && <span className="text-xs"> +{materialExtra}</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{dateValue ? new Date(dateValue).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '-'}</td>
                      <td className="whitespace-nowrap px-4 py-1.5 text-right font-semibold text-slate-800">฿{formatCurrency(o.total_amount)}</td>
                      <td className="px-4 py-1.5 text-right">
                        {(o.status === 'sent' || o.status === 'partially_received') && (
                          <Button type="button" size="sm" variant="secondary" onClick={() => setReceiveOrder(o)}>
                            <PackageCheck className="h-3.5 w-3.5" /> รับของ
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>

        <Pagination currentPage={currentPage} pageCount={pageCount} onPageChange={setPage} />
      </TableFrame>

      <PurchaseOrderModal
        orderId={viewOrderId}
        onClose={() => {
          setViewOrderId(null)
          router.refresh()
        }}
      />

      {creating && (
        <PurchaseOrderCreateModal
          options={options}
          combined={false}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            // Show the order just saved (in the same editable window) instead
            // of closing, and refresh the list behind it.
            setCreating(false)
            setViewOrderId(id)
            router.refresh()
          }}
        />
      )}

      {receiveOrder && (
        <GoodsReceiptModal
          isOpen
          onClose={() => setReceiveOrder(null)}
          order={receiveOrder}
          onSuccess={() => {
            router.refresh()
            toast.success(`บันทึกการรับของ ${receiveOrder.po_no} แล้ว`)
          }}
        />
      )}

      <ReasonDialog
        isOpen={isDeleteConfirmOpen}
        title="ลบใบสั่งซื้อ"
        message={`ลบใบสั่งซื้อที่เลือก ${selected.size} รายการ? ใบสั่งซื้อจะหายจากรายการ แต่ระบบเก็บสำเนาไว้ในประวัติเอกสาร`}
        label="เหตุผลที่ลบ"
        required
        confirmLabel={isDeleting ? 'กำลังลบ...' : 'ลบ'}
        busy={isDeleting}
        onCancel={() => setIsDeleteConfirmOpen(false)}
        onConfirm={handleConfirmDeleteSelected}
      />
    </PageContainer>
  )
}
