'use client'

import { buildUnitIndex, isPlaceholderUnit, suggestUnit } from '@/lib/materials/unit-suggest'
import { useEffect, useMemo, useState, useTransition } from 'react'
import { BackButton } from '@/components/ui/BackButton'
import { useUrlNumber, useSkipFirstEffect, useUrlString } from '@/lib/use-url-state'
import ActionMenu from '@/components/ui/ActionMenu'
import { Loader2, PackageCheck, PackageX, Pencil, Plus, RotateCcw, Tags, Trash2, Upload, X } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import Pagination, { usePagedRows } from '@/components/ui/Pagination'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { PageContainer } from '@/components/ui/PageContainer'
import Modal from '@/components/ui/Modal'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import { useToast } from '@/components/ui/Toast'
import { formatCurrency } from '@/lib/currency'
import {
  bulkRemoveMaterialTypes,
  bulkReactivateMaterialTypes,
  bulkSetMaterialCategory,
  bulkSetMaterialRequestable,
  bulkSetMaterialUnit,
  createMaterialType,
  removeMaterialType,
  getMaterialImages,
  getMaterialCatalog,
  reactivateMaterialType,
  updateMaterialPrice,
  updateMaterialType,
} from '@/actions/material-actions'
import MaterialImportModal from '@/components/materials/MaterialImportModal'
import MaterialPhotoField from '@/components/materials/MaterialPhotoField'
import type { MaterialCatalogRow, MaterialType } from '@/lib/types/materials'
import { TableFrame } from '@/components/ui/TableFrame'
import { categoryIcon } from '@/lib/materials/categoryIcon'

const PAGE_SIZE = 25

const ALL_CATEGORIES = 'ทั้งหมด'
const UNCATEGORIZED = 'ไม่ระบุหมวดหมู่'
const CUSTOM_CATEGORY = 'อื่นๆ (ระบุใหม่)...'

export default function MaterialTypesPageClient({
  initialMaterials,
  initialError,
}: {
  initialMaterials: MaterialCatalogRow[]
  initialError?: string | null
}) {
  const [materials, setMaterials] = useState<MaterialCatalogRow[]>(initialMaterials)
  const [isPending, startTransition] = useTransition()
  const toast = useToast()

  const [showInactive, setShowInactive] = useState(false)
  const [categoryFilter, setCategoryFilter] = useUrlString('cat', ALL_CATEGORIES)
  const [search, setSearch] = useUrlString('q', '')
  const [page, setPage] = useUrlNumber('page', 1)

  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [editingMaterial, setEditingMaterial] = useState<MaterialCatalogRow | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [unitDraft, setUnitDraft] = useState('')
  const [categoryDraft, setCategoryDraft] = useState('')
  const [isCustomCategory, setIsCustomCategory] = useState(false)
  const [priceDraft, setPriceDraft] = useState('0')
  const [reorderPointDraft, setReorderPointDraft] = useState('')
  const [leadTimeDraft, setLeadTimeDraft] = useState('')
  const [isRequestableDraft, setIsRequestableDraft] = useState(true)

  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [isBulkPending, setIsBulkPending] = useState(false)
  const [isBulkCategoryOpen, setIsBulkCategoryOpen] = useState(false)
  const [bulkCategoryDraft, setBulkCategoryDraft] = useState('')
  const [isBulkCategoryCustom, setIsBulkCategoryCustom] = useState(false)
  const [isBulkUnitOpen, setIsBulkUnitOpen] = useState(false)
  const [bulkUnitDraft, setBulkUnitDraft] = useState('')
  const [isCleanupOpen, setIsCleanupOpen] = useState(false)
  const [isBulkDeactivateConfirmOpen, setIsBulkDeactivateConfirmOpen] = useState(false)
  const [deactivateTarget, setDeactivateTarget] = useState<MaterialCatalogRow | null>(null)
  // Photos load separately so the page still works if the photo column isn't there.
  const [images, setImages] = useState<Record<number, string>>({})
  const [photoPreview, setPhotoPreview] = useState<{ url: string; name: string } | null>(null)
  useEffect(() => {
    getMaterialImages()
      .then(setImages)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (initialError) toast.error(initialError)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialError])

  // Full reload after an Excel import - unlike the single-row mutations
  // below, an import can touch an unbounded number of rows, so there's no
  // sensible local patch to apply instead.
  async function loadMaterials() {
    try {
      const data = await getMaterialCatalog(false)
      setMaterials(data)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'โหลดข้อมูลวัสดุไม่สำเร็จ')
    }
  }

  const categories = useMemo(() => {
    const set = new Set(materials.map((m) => m.category || UNCATEGORIZED))
    return [ALL_CATEGORIES, ...Array.from(set).sort((a, b) => a.localeCompare(b, 'th'))]
  }, [materials])

  // Real category values only (no "ทั้งหมด"/"ไม่ระบุหมวดหมู่" filter sentinels)
  // for the add/edit modal's dropdown - picking from what already exists
  // keeps the catalog from accumulating near-duplicate spellings of the same
  // category over time.
  const existingCategories = useMemo(() => {
    const set = new Set(materials.map((m) => m.category).filter((c): c is string => !!c && c.trim() !== ''))
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'))
  }, [materials])

  // Unit suggestion for the add/edit box: from look-alike materials already in
  // the catalog (or a pack written in the name), never a fixed list.
  const unitIndex = useMemo(() => buildUnitIndex(materials), [materials])
  const unitSuggestion = useMemo(
    () => (nameDraft.trim() ? suggestUnit(nameDraft, unitIndex) : null),
    [nameDraft, unitIndex]
  )

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return materials.filter((m) => {
      if (!showInactive && !m.is_active) return false
      const cat = m.category || UNCATEGORIZED
      if (categoryFilter !== ALL_CATEGORIES && cat !== categoryFilter) return false
      if (term && !m.name.toLowerCase().includes(term)) return false
      return true
    })
  }, [materials, showInactive, categoryFilter, search])

  const { pageCount, currentPage, pagedRows } = usePagedRows(filtered, page, PAGE_SIZE)

  // Narrowing the list should put the user back at the start of it, not on
  // whatever page number they happened to be on.
  useSkipFirstEffect(() => {
    setPage(1)
  }, [showInactive, categoryFilter, search])

  // Selection is scoped to what's currently visible - changing a filter, or
  // turning the page, while rows are selected would otherwise let a bulk
  // action silently touch rows the user can no longer see and didn't mean to
  // include. Paging clears it for the same reason a filter change does.
  useEffect(() => {
    setSelected(new Set())
  }, [showInactive, categoryFilter, search, currentPage])

  // Scoped to the page on screen, not the whole filtered set: with a paged
  // list, a header checkbox that reached across pages would select rows the
  // user cannot see - the exact thing the reset above exists to prevent.
  const pageIds = useMemo(() => pagedRows.map((m) => m.id), [pagedRows])
  const allFilteredSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id))
  const someFilteredSelected = pageIds.some((id) => selected.has(id))

  function toggleSelectAll() {
    setSelected(allFilteredSelected ? new Set() : new Set(pageIds))
  }

  function toggleSelectOne(id: number) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function openCreateModal() {
    setEditingMaterial(null)
    setNameDraft('')
    setUnitDraft('')
    setCategoryDraft('')
    setIsCustomCategory(false)
    setPriceDraft('0')
    setReorderPointDraft('')
    setLeadTimeDraft('')
    setIsRequestableDraft(true)
    setIsModalOpen(true)
  }

  function openEditModal(material: MaterialCatalogRow) {
    setEditingMaterial(material)
    setNameDraft(material.name)
    setUnitDraft(material.unit)
    setCategoryDraft(material.category || '')
    // A material saved before the catalog had this category (e.g. imported
    // under a name no longer in use) should still show its real value, even
    // though it won't be in the dropdown's known-category list.
    setIsCustomCategory(!!material.category && !existingCategories.includes(material.category))
    setPriceDraft(String(material.current_price))
    setReorderPointDraft(material.reorder_point === null ? '' : String(material.reorder_point))
    setLeadTimeDraft(material.lead_time_days === null ? '' : String(material.lead_time_days))
    setIsRequestableDraft(material.is_requestable)
    setIsModalOpen(true)
  }

  function closeModal() {
    setIsModalOpen(false)
    setEditingMaterial(null)
  }

  function handleSubmit() {
    if (!nameDraft.trim()) {
      toast.error('กรุณาใส่ชื่อวัสดุ')
      return
    }
    const price = parseFloat(priceDraft)
    if (!Number.isFinite(price) || price < 0) {
      toast.error('กรุณาใส่ราคาที่ถูกต้อง')
      return
    }
    let reorderPoint: number | null = null
    if (reorderPointDraft.trim() !== '') {
      reorderPoint = parseFloat(reorderPointDraft)
      if (!Number.isFinite(reorderPoint) || reorderPoint < 0) {
        toast.error('กรุณาใส่จุดสั่งซื้อขั้นต่ำที่ถูกต้อง หรือเว้นว่างไว้')
        return
      }
    }
    let leadTimeDays: number | null = null
    if (leadTimeDraft.trim() !== '') {
      leadTimeDays = parseInt(leadTimeDraft, 10)
      if (!Number.isFinite(leadTimeDays) || leadTimeDays < 0) {
        toast.error('กรุณาใส่ระยะเวลาสั่งของ (วัน) ที่ถูกต้อง หรือเว้นว่างไว้')
        return
      }
    }

    startTransition(async () => {
      try {
        if (editingMaterial) {
          const saved = await updateMaterialType(
            editingMaterial.id,
            nameDraft,
            unitDraft,
            categoryDraft,
            reorderPoint,
            isRequestableDraft,
            leadTimeDays
          )
          if (!saved.ok) {
            toast.error(saved.error)
            return
          }
          let updated = saved.data
          if (price !== editingMaterial.current_price) {
            updated = await updateMaterialPrice(editingMaterial.id, price)
          }
          patchMaterial(updated)
        } else {
          const result = await createMaterialType(nameDraft, unitDraft, price, categoryDraft, reorderPoint, isRequestableDraft, leadTimeDays)
          if (!result.ok) {
            toast.error(result.error)
            return
          }
          insertMaterial(result.data)
        }
        closeModal()
        toast.success('บันทึกข้อมูลวัสดุเรียบร้อยแล้ว')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'บันทึกไม่สำเร็จ')
      }
    })
  }

  // Patch/insert the one row that changed instead of refetching and
  // re-rendering the whole (potentially 1000+ row) table on every click.
  function patchMaterial(updated: MaterialType) {
    setMaterials((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))
  }

  function insertMaterial(created: MaterialType) {
    setMaterials((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, 'th')))
  }

  function patchMaterials(updated: MaterialType[]) {
    const byId = new Map(updated.map((m) => [m.id, m]))
    setMaterials((prev) => prev.map((m) => byId.get(m.id) || m))
  }

  const inactiveIds = materials.filter((m) => m.is_active === false).map((m) => m.id)

  function handleBulkDeactivate() {
    setIsBulkDeactivateConfirmOpen(true)
  }

  function runBulkRemove(ids: number[], afterDone: () => void) {
    setIsBulkPending(true)
    bulkRemoveMaterialTypes(ids)
      .then((r) => {
        const gone = new Set(r.deletedIds)
        const byId = new Map(r.deactivated.map((m) => [m.id, m]))
        setMaterials((prev) => prev.filter((m) => !gone.has(m.id)).map((m) => byId.get(m.id) || m))
        setSelected(new Set())
        afterDone()
        const parts = [`ลบแล้ว ${r.deletedIds.length} รายการ`, `ปิดใช้งานแทน ${r.deactivated.length} รายการ (เคยถูกใช้แล้ว)`]
        if (r.failed > 0) {
          toast.error(`${parts.join(' · ')} · ไม่สำเร็จ ${r.failed} รายการ: ${r.firstError}`)
        } else if (r.deactivated.length > 0) {
          toast.warning(parts.join(' · '))
        } else {
          toast.success(parts[0])
        }
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'ลบวัสดุไม่สำเร็จ'))
      .finally(() => setIsBulkPending(false))
  }

  function handleConfirmBulkDeactivate() {
    runBulkRemove(Array.from(selected), () => setIsBulkDeactivateConfirmOpen(false))
  }

  function handleConfirmCleanup() {
    runBulkRemove(inactiveIds, () => setIsCleanupOpen(false))
  }

  function handleBulkReactivate() {
    setIsBulkPending(true)
    bulkReactivateMaterialTypes(Array.from(selected))
      .then((updated) => {
        patchMaterials(updated)
        setSelected(new Set())
        toast.success(`เปิดใช้งานแล้ว ${updated.length} รายการ`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'เปิดใช้งานไม่สำเร็จ'))
      .finally(() => setIsBulkPending(false))
  }

  function handleBulkSetRequestable(isRequestable: boolean) {
    setIsBulkPending(true)
    bulkSetMaterialRequestable(Array.from(selected), isRequestable)
      .then((updated) => {
        patchMaterials(updated)
        setSelected(new Set())
        toast.success(`${isRequestable ? 'ทำเครื่องหมายว่าเบิกได้' : 'ทำเครื่องหมายว่ารับเข้าอย่างเดียว'}แล้ว ${updated.length} รายการ`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'อัปเดตไม่สำเร็จ'))
      .finally(() => setIsBulkPending(false))
  }

  function openBulkCategoryModal() {
    setBulkCategoryDraft('')
    setIsBulkCategoryCustom(false)
    setIsBulkCategoryOpen(true)
  }

  function handleBulkCategorySubmit() {
    setIsBulkPending(true)
    bulkSetMaterialCategory(Array.from(selected), bulkCategoryDraft)
      .then((updated) => {
        patchMaterials(updated)
        setIsBulkCategoryOpen(false)
        setSelected(new Set())
        toast.success(`กำหนดหมวดหมู่แล้ว ${updated.length} รายการ`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'กำหนดหมวดหมู่ไม่สำเร็จ'))
      .finally(() => setIsBulkPending(false))
  }

  function openBulkUnitModal() {
    setBulkUnitDraft('')
    setIsBulkUnitOpen(true)
  }

  function handleBulkUnitSubmit() {
    if (!bulkUnitDraft.trim()) {
      toast.error('กรุณาระบุหน่วย')
      return
    }
    setIsBulkPending(true)
    bulkSetMaterialUnit(Array.from(selected), bulkUnitDraft)
      .then((updated) => {
        patchMaterials(updated)
        setIsBulkUnitOpen(false)
        setSelected(new Set())
        toast.success(`กำหนดหน่วยแล้ว ${updated.length} รายการ`)
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : 'กำหนดหน่วยไม่สำเร็จ'))
      .finally(() => setIsBulkPending(false))
  }

  function handleConfirmDeactivate() {
    if (!deactivateTarget) return
    const material = deactivateTarget
    startTransition(async () => {
      try {
        const result = await removeMaterialType(material.id)
        if (!result.ok) {
          toast.error(result.error)
          return
        }
        setDeactivateTarget(null)
        if (result.outcome === 'deleted') {
          setMaterials((prev) => prev.filter((m) => m.id !== result.id))
          toast.success('ลบวัสดุแล้ว (ไม่เคยถูกใช้งาน)')
        } else {
          patchMaterial(result.data)
          toast.warning(result.reason)
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'ลบวัสดุไม่สำเร็จ')
      }
    })
  }

  function handleReactivate(material: MaterialCatalogRow) {
    startTransition(async () => {
      try {
        const updated = await reactivateMaterialType(material.id)
        patchMaterial(updated)
        toast.success('เปิดใช้งานวัสดุแล้ว')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'เปิดใช้งานไม่สำเร็จ')
      }
    })
  }

  // Small picture beside each name: the material's photo (tap to enlarge),
  // or its category icon when no photo has been added yet.
  function renderThumb(material: MaterialCatalogRow) {
    const url = images[material.id]
    const box = 'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-slate-400'
    if (!url) {
      const Icon = categoryIcon(material.category || '')
      return (
        <div className={box}>
          <Icon className="h-5 w-5" aria-hidden />
        </div>
      )
    }
    return (
      <button
        type="button"
        className={`${box} cursor-zoom-in`}
        aria-label={`ดูรูป ${material.name}`}
        onClick={() => setPhotoPreview({ url, name: material.name })}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- small public storage thumbnails */}
        <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
      </button>
    )
  }

  return (
    <PageContainer width="standard">
      <div>
        <BackButton fallbackHref="/dashboard/settings" label="กลับไปตั้งค่า" />
        <PageHeader
          title="รายการวัสดุ (Material Catalog)"
          subtitle="จัดการชื่อวัสดุ หน่วย หมวดหมู่ และราคาล่าสุดที่ใช้อ้างอิงเวลาบันทึกการใช้วัสดุในแต่ละงาน"
          actions={
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setIsImportOpen(true)}>
                <Upload className="h-4 w-4" />
                นำเข้าจาก Excel
              </Button>
              <Button onClick={openCreateModal}>
                <Plus className="h-4 w-4" />
                เพิ่มวัสดุใหม่
              </Button>
            </div>
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="ค้นหาชื่อวัสดุ..."
          className="w-56"
        />
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-56">
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          แสดงรายการที่ปิดใช้งานแล้ว
        </label>
        {inactiveIds.length > 0 && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setIsCleanupOpen(true)} disabled={isBulkPending}>
            <Trash2 className="h-3.5 w-3.5" />
            ล้างรายการที่ปิดใช้งาน ({inactiveIds.length})
          </Button>
        )}
        <span className="ml-auto text-sm text-slate-500">{filtered.length} รายการ</span>
      </div>

      {selected.size > 0 && (
        <Card className="flex flex-wrap items-center gap-3 border-indigo-100 bg-indigo-50/60 px-4 py-3">
          <span className="text-sm font-medium text-indigo-800">เลือกแล้ว {selected.size} รายการ</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={openBulkUnitModal} disabled={isBulkPending}>
              กำหนดหน่วย
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={openBulkCategoryModal} disabled={isBulkPending}>
              <Tags className="h-3.5 w-3.5" />
              กำหนดหมวดหมู่
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => handleBulkSetRequestable(true)} disabled={isBulkPending}>
              <PackageCheck className="h-3.5 w-3.5" />
              เบิกได้
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => handleBulkSetRequestable(false)} disabled={isBulkPending}>
              <PackageX className="h-3.5 w-3.5" />
              รับเข้าอย่างเดียว
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={handleBulkReactivate} disabled={isBulkPending}>
              <RotateCcw className="h-3.5 w-3.5" />
              เปิดใช้งาน
            </Button>
            <Button type="button" variant="danger" size="sm" onClick={handleBulkDeactivate} disabled={isBulkPending}>
              {isBulkPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              ลบ / ปิดใช้งาน
            </Button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              disabled={isBulkPending}
              className="rounded-lg p-1.5 text-indigo-400 transition hover:bg-indigo-100 hover:text-indigo-700"
              title="ล้างการเลือก"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </Card>
      )}

      <TableFrame>
        
          <table>
            <thead>
              <tr>
                <th className="w-10 px-4 py-3">
                  <input type="checkbox" checked={allFilteredSelected} ref={(el) => { if (el) el.indeterminate = someFilteredSelected && !allFilteredSelected }} onChange={toggleSelectAll} disabled={filtered.length === 0} />
                </th>
                <th className="px-4 py-3 font-semibold">ชื่อวัสดุ</th>
                <th className="px-4 py-3 font-semibold">หมวดหมู่</th>
                <th className="px-4 py-3 font-semibold">หน่วย</th>
                <th className="px-4 py-3 text-right font-semibold">ราคาล่าสุด</th>
                <th className="px-4 py-3 text-right font-semibold">จุดสั่งซื้อขั้นต่ำ</th>
                <th className="px-4 py-3 text-right font-semibold">เวลาสั่งของ (วัน)</th>
                <th className="px-4 py-3 font-semibold">อัปเดตราคาล่าสุดเมื่อ</th>
                <th className="px-4 py-3 w-[100px] text-center font-semibold">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center italic text-slate-500">
                    {materials.length === 0
                      ? 'ยังไม่มีวัสดุในระบบ กดปุ่ม "เพิ่มวัสดุใหม่" หรือ "นำเข้าจาก Excel" เพื่อเริ่มต้น'
                      : 'ไม่พบวัสดุที่ตรงกับตัวกรอง'}
                  </td>
                </tr>
              ) : (
                pagedRows.map((material) => (
                  <tr key={material.id} className={`transition-colors hover:bg-slate-50 ${!material.is_active ? 'opacity-50' : ''} ${selected.has(material.id) ? 'bg-indigo-50/50' : ''}`}>
                    <td className="px-4 py-3">
                      <input type="checkbox" checked={selected.has(material.id)} onChange={() => toggleSelectOne(material.id)} />
                    </td>
                    <td className="px-4 py-2 font-medium text-slate-800">
                      <div className="flex items-center gap-3">
                      {renderThumb(material)}
                      <div className="min-w-0">
                      {material.name}
                      {!material.is_active && (
                        <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">ปิดใช้งาน</span>
                      )}
                      {!material.is_requestable && (
                        <span
                          className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700"
                          title="รับเข้าอย่างเดียว - เบิกให้ผู้รับเหมาไม่ได้"
                        >
                          รับเข้าอย่างเดียว
                        </span>
                      )}
                      </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-500">{material.category || '-'}</td>
                    <td className="px-4 py-3 text-slate-500">{material.unit}</td>
                    <td className="px-4 py-3 text-right font-semibold text-slate-700">
                      ฿{formatCurrency(material.current_price)}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-500">
                      {material.reorder_point === null ? '-' : material.reorder_point.toLocaleString('th-TH')}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-500">
                      {material.lead_time_days === null ? '-' : material.lead_time_days.toLocaleString('th-TH')}
                    </td>
                    <td className="px-4 py-3 text-slate-500">
                      {material.price_updated_at
                        ? new Date(material.price_updated_at).toLocaleString('th-TH')
                        : '-'}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <ActionMenu
                        label={`ตัวเลือกของ ${material.name}`}
                        items={[
                          { label: 'แก้ไข', icon: <Pencil />, disabled: isPending, onClick: () => openEditModal(material) },
                          material.is_active
                            ? { label: 'ลบ / ปิดใช้งาน', icon: <Trash2 />, danger: true, disabled: isPending, onClick: () => setDeactivateTarget(material) }
                            : { label: 'เปิดใช้งานอีกครั้ง', icon: <RotateCcw />, disabled: isPending, onClick: () => handleReactivate(material) },
                        ]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        
        <Pagination currentPage={currentPage} pageCount={pageCount} onPageChange={setPage} />
      </TableFrame>

      <Modal
        isOpen={isModalOpen}
        onClose={closeModal}
        title={editingMaterial ? 'แก้ไขวัสดุ' : 'เพิ่มวัสดุใหม่'}
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">ชื่อวัสดุ</label>
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              className="w-full"
              placeholder="เช่น สีรองพื้น, ปูนซีเมนต์"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">หมวดหมู่</label>
            <select
              value={isCustomCategory ? CUSTOM_CATEGORY : categoryDraft}
              onChange={(e) => {
                if (e.target.value === CUSTOM_CATEGORY) {
                  setIsCustomCategory(true)
                  setCategoryDraft('')
                } else {
                  setIsCustomCategory(false)
                  setCategoryDraft(e.target.value)
                }
              }}
              className="w-full"
            >
              <option value="">ไม่ระบุ</option>
              {existingCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value={CUSTOM_CATEGORY}>{CUSTOM_CATEGORY}</option>
            </select>
            {isCustomCategory && (
              <input
                value={categoryDraft}
                onChange={(e) => setCategoryDraft(e.target.value)}
                className="mt-2 w-full"
                placeholder="ระบุชื่อหมวดหมู่ใหม่"
                autoFocus
              />
            )}
          </div>
          <MaterialPhotoField
            materialId={editingMaterial?.id ?? null}
            url={editingMaterial ? images[editingMaterial.id] || null : null}
            onChange={(url) => {
              if (!editingMaterial) return
              const id = editingMaterial.id
              setImages((prev) => {
                const next = { ...prev }
                if (url) next[id] = url
                else delete next[id]
                return next
              })
            }}
          />
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">หน่วย</label>
              <input
                value={unitDraft}
                onChange={(e) => setUnitDraft(e.target.value)}
                className="w-full"
                placeholder="แกลลอน / ถุง / กก."
              />
              {isPlaceholderUnit(unitDraft) && (
                <div className="mt-1 text-xs text-amber-700">
                  {unitSuggestion ? (
                    <button type="button" onClick={() => setUnitDraft(unitSuggestion.unit)} className="text-left underline">
                      แนะนำ: {unitSuggestion.unit} ({unitSuggestion.why}) — กดเพื่อใช้
                    </button>
                  ) : (
                    <span>ยังไม่ใส่หน่วยก็ได้ ระบบจะจำหน่วยจากใบสั่งซื้อครั้งแรก</span>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">ราคา/หน่วยล่าสุด (บาท)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={priceDraft}
                onChange={(e) => setPriceDraft(e.target.value)}
                className="w-full"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">จุดสั่งซื้อขั้นต่ำ (แจ้งเตือนเมื่อคงเหลือถึงจุดนี้)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={reorderPointDraft}
              onChange={(e) => setReorderPointDraft(e.target.value)}
              className="w-full"
              placeholder="เว้นว่างไว้ถ้ายังไม่ต้องการแจ้งเตือน"
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">ระยะเวลาสั่งของ (วัน)</label>
            <input
              type="number"
              step="1"
              min="0"
              value={leadTimeDraft}
              onChange={(e) => setLeadTimeDraft(e.target.value)}
              className="w-full"
              placeholder="เว้นว่างไว้ถ้ายังไม่ทราบ"
            />
            <p className="mt-1 text-xs text-slate-500">
              ใช้แจ้งเตือน PM ตอนอนุมัติคำขอซื้อว่าวัสดุนี้ต้องสั่งล่วงหน้ากี่วัน
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={isRequestableDraft}
                onChange={(e) => setIsRequestableDraft(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                อนุญาตให้เบิกวัสดุนี้ให้ผู้รับเหมาได้
                <span className="mt-0.5 block text-xs text-slate-500">
                  ปิดไว้สำหรับวัสดุที่ซื้อแล้วใช้ทันที ไม่ได้เก็บไว้เบิกทีหลัง เช่น อิฐมวลเบา หรือปูนถุง - ระบบจะยังนับยอดรับเข้าให้ตามปกติ
                  เพียงแต่ไม่มีขั้นตอนเบิกจ่ายให้ผู้รับเหมา
                </span>
              </span>
            </label>
          </div>
          {editingMaterial && (
            <p className="text-xs text-slate-500">
              การแก้ไขราคาที่นี่จะปรับ &quot;ราคาอ้างอิงล่าสุด&quot; เท่านั้น
              ไม่กระทบยอดที่บันทึกไปแล้วในประวัติการใช้วัสดุของแต่ละงาน
            </p>
          )}
          <div className="flex justify-end gap-3 border-t pt-4">
            <Button type="button" variant="secondary" onClick={closeModal}>
              ยกเลิก
            </Button>
            <Button type="button" onClick={handleSubmit} disabled={isPending}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'บันทึก'}
            </Button>
          </div>
        </div>
      </Modal>

      <MaterialImportModal isOpen={isImportOpen} onClose={() => setIsImportOpen(false)} onImported={loadMaterials} />

      <Modal isOpen={isBulkCategoryOpen} onClose={() => setIsBulkCategoryOpen(false)} title={`กำหนดหมวดหมู่ให้ ${selected.size} รายการ`}>
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">หมวดหมู่</label>
            <select
              value={isBulkCategoryCustom ? CUSTOM_CATEGORY : bulkCategoryDraft}
              onChange={(e) => {
                if (e.target.value === CUSTOM_CATEGORY) {
                  setIsBulkCategoryCustom(true)
                  setBulkCategoryDraft('')
                } else {
                  setIsBulkCategoryCustom(false)
                  setBulkCategoryDraft(e.target.value)
                }
              }}
              className="w-full"
            >
              <option value="">ไม่ระบุ</option>
              {existingCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value={CUSTOM_CATEGORY}>{CUSTOM_CATEGORY}</option>
            </select>
            {isBulkCategoryCustom && (
              <input
                value={bulkCategoryDraft}
                onChange={(e) => setBulkCategoryDraft(e.target.value)}
                className="mt-2 w-full"
                placeholder="ระบุชื่อหมวดหมู่ใหม่"
                autoFocus
              />
            )}
          </div>
          <div className="flex justify-end gap-3 border-t pt-4">
            <Button type="button" variant="secondary" onClick={() => setIsBulkCategoryOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="button" onClick={handleBulkCategorySubmit} disabled={isBulkPending}>
              {isBulkPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'บันทึก'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={isBulkUnitOpen} onClose={() => setIsBulkUnitOpen(false)} title={`กำหนดหน่วยให้ ${selected.size} รายการ`}>
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">หน่วย</label>
            <input
              value={bulkUnitDraft}
              onChange={(e) => setBulkUnitDraft(e.target.value)}
              className="w-full"
              placeholder="เช่น ถุง, ก้อน, เมตร"
              autoFocus
            />
          </div>
          <div className="flex justify-end gap-3 border-t pt-4">
            <Button type="button" variant="secondary" onClick={() => setIsBulkUnitOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="button" onClick={handleBulkUnitSubmit} disabled={isBulkPending}>
              {isBulkPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'บันทึก'}
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={isBulkDeactivateConfirmOpen}
        title="ลบวัสดุหลายรายการ"
        message={`ยืนยันลบวัสดุที่เลือก ${selected.size} รายการ? รายการที่ไม่เคยถูกใช้งานจะถูกลบถาวร รายการที่เคยถูกใช้แล้วจะถูกปิดใช้งานแทน`}
        confirmLabel={isBulkPending ? 'กำลังบันทึก...' : 'ลบ'}
        cancelLabel="ยกเลิก"
        tone="danger"
        busy={isBulkPending}
        onCancel={() => setIsBulkDeactivateConfirmOpen(false)}
        onConfirm={handleConfirmBulkDeactivate}
      />

      <ConfirmDialog
        isOpen={isCleanupOpen}
        title="ล้างรายการที่ปิดใช้งาน"
        message={`วัสดุที่ปิดใช้งานอยู่ ${inactiveIds.length} รายการ: รายการที่ไม่เคยถูกใช้งานเลยจะถูกลบถาวร ส่วนรายการที่เคยถูกใช้แล้วจะคงไว้ตามเดิม`}
        confirmLabel={isBulkPending ? 'กำลังบันทึก...' : 'ล้าง'}
        cancelLabel="ยกเลิก"
        tone="danger"
        busy={isBulkPending}
        onCancel={() => setIsCleanupOpen(false)}
        onConfirm={handleConfirmCleanup}
      />

      <ConfirmDialog
        isOpen={deactivateTarget !== null}
        title="ลบวัสดุ"
        message={deactivateTarget ? `ยืนยันลบวัสดุ "${deactivateTarget.name}"? ถ้าไม่เคยถูกใช้งานเลย ระบบจะลบถาวร (ชื่อนี้ใช้ซ้ำได้อีก) ถ้าเคยถูกใช้แล้ว ระบบจะปิดใช้งานแทนและประวัติเดิมยังอยู่ครบ` : ''}
        confirmLabel={isPending ? 'กำลังบันทึก...' : 'ลบ'}
        cancelLabel="ยกเลิก"
        tone="danger"
        busy={isPending}
        onCancel={() => setDeactivateTarget(null)}
        onConfirm={handleConfirmDeactivate}
      />
      {photoPreview && (
        <button
          type="button"
          onClick={() => setPhotoPreview(null)}
          aria-label="ปิดรูป"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-slate-900/80 p-6 text-white"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- public storage photo */}
          <img src={photoPreview.url} alt={photoPreview.name} className="max-h-[75vh] max-w-full rounded-xl object-contain" />
          <span className="text-center text-sm">{photoPreview.name}</span>
        </button>
      )}
    </PageContainer>
  )
}
