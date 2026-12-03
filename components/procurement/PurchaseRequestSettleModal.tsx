'use client'

import { useMemo, useState, useTransition } from 'react'
import { Loader2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { settlePurchaseRequestItems } from '@/actions/procurement-actions'
import type { PurchaseRequest, SettlementReason } from '@/lib/types/procurement'

/** Closing a request line by hand ("ตัดออก"). One line at a time.
 *
 * What the number means: closing always closes the WHOLE line. The quantity is
 * only a record of how much was left unbought / bought for cash. So for
 * "ไม่ซื้อแล้ว" it is not typed at all - it comes from the POs themselves
 * (asked minus what is already on live POs, in the same unit). Only a cash buy
 * has no PO to read it from, so that box stays, pre-filled.
 *
 * Mounted only while open (see PurchaseRequestDetail) so every opening reads
 * the line's current PO coverage. */
export default function PurchaseRequestSettleModal({
  request,
  onlyItemId,
  onClose,
  onSaved,
}: {
  request: PurchaseRequest
  onlyItemId?: string
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [isPending, startTransition] = useTransition()
  const [reason, setReason] = useState<SettlementReason>('cancelled')
  const [note, setNote] = useState('')

  // One line (its own "ปิดรายการ") or every line still waiting to be ordered.
  const lines = useMemo(
    () =>
      (request.purchase_request_items || [])
        .filter((i) => i.line_status === 'open' && (!onlyItemId || i.id === onlyItemId))
        .map((i) => {
          const asked = Number(i.quantity_requested || 0)
          const unit = i.unit || i.material_types?.unit || ''
          const liveLinks = (i.fulfillment?.links || []).filter((l) => l.poStatus !== 'cancelled')
          // Subtracting is only honest when every PO line is in the request line's own unit.
          const sameUnit = liveLinks.every((l) => !l.unit || l.unit === unit)
          const onPos = sameUnit ? liveLinks.reduce((sum, l) => sum + l.allocated, 0) : 0
          const remaining = sameUnit ? Math.max(0, Math.round((asked - onPos) * 10000) / 10000) : asked
          return { item: i, asked, unit, liveLinks, sameUnit, remaining }
        }),
    [request.purchase_request_items, onlyItemId]
  )
  const single = onlyItemId ? lines[0] : undefined
  const item = single?.item
  const asked = single?.asked ?? 0
  const unit = single?.unit ?? ''
  const liveLinks = single?.liveLinks ?? []
  const sameUnit = single?.sameUnit ?? true
  const remaining = single?.remaining ?? 0
  const [cashQty, setCashQty] = useState(String(remaining))

  const cashQtyValid = Number(cashQty) > 0
  const canSubmit = lines.length > 0 && (reason === 'cancelled' || !single || cashQtyValid)

  function handleSubmit() {
    if (lines.length === 0) return
    startTransition(async () => {
      const result = await settlePurchaseRequestItems({
        purchase_request_id: request.id,
        reason,
        note,
        items: lines.map((l) => ({
          purchase_request_item_id: l.item.id,
          quantity: single && reason === 'ordered' ? Number(cashQty) : l.remaining > 0 ? l.remaining : l.asked,
        })),
      })
      if ('error' in result) {
        toast.error(result.error)
        return
      }
      onSaved()
      toast.success(reason === 'ordered' ? 'บันทึกว่าซื้อโดยไม่มี PO แล้ว ย้อนกลับได้ที่รายการนี้' : 'ตัดรายการออกแล้ว ย้อนกลับได้ที่รายการนี้')
    })
  }

  const fmt = (n: number) => n.toLocaleString('th-TH')

  return (
    <Modal isOpen onClose={onClose} title={single ? `ปิดรายการ: ${item?.material_types?.name || ''}` : 'ปิดรายการที่ยังไม่ได้สั่งทั้งหมด'} panelClassName="max-w-lg">
      {lines.length === 0 ? (
        <p className="rounded-lg bg-slate-50 p-4 text-center text-sm text-slate-500">รายการนี้ถูกจัดการไปแล้ว</p>
      ) : (
        <div className="space-y-4">
          {!single && (
            <ul className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
              {lines.map((l) => (
                <li key={l.item.id}>
                  {l.item.material_types?.name || '-'} · ยังไม่ได้สั่ง <b>{fmt(l.remaining)}</b> {l.unit}
                </li>
              ))}
            </ul>
          )}
          {single && (
          <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
            <p className="text-slate-800">
              ขอไว้ <b>{fmt(asked)}</b> {unit}
            </p>
            {liveLinks.length === 0 ? (
              <p className="text-slate-500">ยังไม่มี PO ที่ครอบคลุมรายการนี้</p>
            ) : (
              <ul className="text-slate-600">
                {liveLinks.map((l, idx) => (
                  <li key={`${l.poId}-${idx}`}>
                    อยู่ใน {l.poNo}: {fmt(l.allocated)} {l.unit || unit}
                  </li>
                ))}
              </ul>
            )}
            {sameUnit ? (
              <p className="font-medium text-slate-800">
                ยังไม่ได้สั่ง {fmt(remaining)} {unit}
              </p>
            ) : (
              <p className="text-amber-700">PO ใช้หน่วยต่างจากที่ขอ จึงคำนวณยอดที่เหลือให้ไม่ได้</p>
            )}
          </div>
          )}

          <div className="space-y-2">
            {(
              [
                { value: 'cancelled', label: 'ไม่ซื้อส่วนที่เหลือแล้ว', hint: 'ตัดรายการนี้ออก ไม่ต้องรอซื้ออีก' },
                { value: 'ordered', label: 'ซื้อเงินสด ไม่มี PO', hint: 'ซื้อของแล้วโดยไม่ได้ออกใบสั่งซื้อ (ถ้ามี PO ให้ใช้ “ผูก PO” แทน)' },
              ] as { value: SettlementReason; label: string; hint: string }[]
            ).map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${
                  reason === option.value ? 'border-indigo-400 bg-indigo-50/50' : 'border-slate-200'
                }`}
              >
                <input
                  type="radio"
                  name="settle-reason"
                  className="mt-1 h-4 w-4 shrink-0"
                  checked={reason === option.value}
                  onChange={() => setReason(option.value)}
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-800">{option.label}</div>
                  <div className="text-xs text-slate-500">{option.hint}</div>
                </div>
              </label>
            ))}
          </div>

          {reason === 'ordered' && single && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">ซื้อเงินสดไปกี่ {unit || 'หน่วย'}</label>
              <input
                type="number"
                min="0"
                step="any"
                value={cashQty}
                onChange={(e) => setCashQty(e.target.value)}
                className="w-full text-right"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              หมายเหตุ <span className="font-normal text-slate-500">(ถ้ามี)</span>
            </label>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder={reason === 'ordered' ? 'เช่น ซื้อที่ร้านใกล้ไซต์ จ่ายเงินสด' : 'เช่น หน้างานเปลี่ยนแบบ ไม่ต้องใช้แล้ว'}
              className="w-full"
            />
          </div>

          <p className="rounded-lg bg-indigo-50 p-3 text-xs text-slate-600">
            เมื่อยืนยัน: รายการนี้จะปิดทั้งรายการ (ไม่ใช่เฉพาะจำนวน) คำขอไม่ต้องรอรายการนี้อีก
            และไม่นับเป็น “ขอ” ใน BOQ ซ้ำ สต็อกและเงินไม่เปลี่ยน ย้อนกลับได้จนกว่าจะรับของ
          </p>

          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
              ยกเลิก
            </Button>
            <Button type="button" onClick={handleSubmit} disabled={!canSubmit || isPending}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'ยืนยันปิดรายการ'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
