'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Search, X } from 'lucide-react'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageHeader } from '@/components/ui/PageHeader'
import { Card } from '@/components/ui/Card'
import { highlightParts, indexMaterials, searchMaterials } from '@/lib/procurement/materialSearch'
import type { PriceLookupData, PricePurchase } from '@/actions/procurement/price-lookup'

const MAX_RESULTS = 40
const TABLE_ROWS = 5

/** Price per unit without VAT, so purchases made on different VAT bases line up. */
function exVat(p: PricePurchase) {
  return p.vatType === 'inclusive' && p.vatPercent > 0 ? p.netUnitPrice / (1 + p.vatPercent / 100) : p.netUnitPrice
}

/** Price history for one material in one unit (units are never mixed on a line). */
function PriceChart({ list, fallbackUnit }: { list: PricePurchase[]; fallbackUnit: string }) {
  const unitOf = (p: PricePurchase) => p.unit || fallbackUnit
  const units = Array.from(new Set(list.map(unitOf)))
  const [picked, setPicked] = useState<string | null>(null)
  const unit = picked && units.includes(picked) ? picked : unitOf(list[0])
  const pts = list
    .filter((p) => unitOf(p) === unit)
    .map((p) => ({ t: Date.parse(p.orderDate), v: exVat(p), p }))
    .sort((a, b) => a.t - b.t)
  const [hover, setHover] = useState<number | null>(null)

  const W = 600
  const H = 180
  const pad = { l: 56, r: 14, t: 12, b: 24 }
  const vs = pts.map((x) => x.v)
  const lo = Math.min(...vs)
  const hi = Math.max(...vs)
  const span = hi - lo || Math.max(hi * 0.1, 1)
  const yMin = Math.max(0, lo - span * 0.15)
  const yMax = hi + span * 0.15
  const t0 = pts[0].t
  const t1 = pts[pts.length - 1].t
  const x = (t: number) => pad.l + (t1 === t0 ? (W - pad.l - pad.r) / 2 : ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r))
  const y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b)
  const path = pts.map((q, i) => `${i ? 'L' : 'M'}${x(q.t).toFixed(1)},${y(q.v).toFixed(1)}`).join(' ')
  const shown = hover != null ? pts[hover] : pts[pts.length - 1]

  return (
    <div className="border-t border-slate-200 px-3 py-3">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          กราฟราคาซื้อ (ก่อน VAT, หลังส่วนลดรายการ) · {pts.length} ครั้ง
        </p>
        {units.length > 1 && (
          <div className="flex items-center gap-1 text-xs">
            <span className="text-slate-500">หน่วย:</span>
            {units.map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => {
                  setPicked(u)
                  setHover(null)
                }}
                className={`rounded-full border px-2 py-0.5 ${u === unit ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 text-slate-700'}`}
              >
                {u}
              </button>
            ))}
          </div>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="กราฟประวัติราคาซื้อ">
        {[0, 0.5, 1].map((f) => {
          const v = yMin + (yMax - yMin) * f
          return (
            <g key={f}>
              <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#e2e8f0" />
              <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="#64748b">
                {money(v)}
              </text>
            </g>
          )
        })}
        <text x={pad.l} y={H - 6} fontSize="10" fill="#64748b">
          {thaiDate(pts[0].p.orderDate)}
        </text>
        {pts.length > 1 && (
          <text x={W - pad.r} y={H - 6} textAnchor="end" fontSize="10" fill="#64748b">
            {thaiDate(pts[pts.length - 1].p.orderDate)}
          </text>
        )}
        {pts.length > 1 && <path d={path} fill="none" stroke="#4f46e5" strokeWidth="2" />}
        {pts.map((q, i) => (
          <circle
            key={i}
            cx={x(q.t)}
            cy={y(q.v)}
            r={hover === i ? 5 : 3.5}
            fill="#4f46e5"
            onMouseEnter={() => setHover(i)}
            onClick={() => setHover(i)}
            style={{ cursor: 'pointer' }}
          />
        ))}
      </svg>
      <p className="text-xs text-slate-600">
        {thaiDate(shown.p.orderDate)} · {shown.p.supplier || 'ไม่ระบุร้าน'} · PO {shown.p.poNo} ·{' '}
        <span className="font-medium">
          {money(shown.v)} บาท/{unit}
        </span>
        {shown.p.vatType === 'inclusive' && shown.p.vatPercent > 0 && <span className="text-slate-400"> (ตัด VAT ออกจาก {money(shown.p.netUnitPrice)})</span>}
      </p>
    </div>
  )
}

const money = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qtyFmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 3 })

function thaiDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' })
}

function vatLabel(p: PricePurchase) {
  if (p.vatPercent <= 0) return 'ไม่มี VAT'
  return p.vatType === 'inclusive' ? `รวม VAT ${p.vatPercent}%` : `ยังไม่รวม VAT ${p.vatPercent}%`
}

export default function PriceLookupPageClient({ data }: { data: PriceLookupData }) {
  const [query, setQuery] = useState('')
  const [onlyBought, setOnlyBought] = useState(true)
  const [openId, setOpenId] = useState<number | null>(null)

  const index = useMemo(() => indexMaterials(data.materials), [data.materials])
  const result = useMemo(() => searchMaterials(index, query), [index, query])
  const rows = useMemo(
    () => result.rows.filter((r) => !onlyBought || data.purchases[r.item.id]?.length).slice(0, MAX_RESULTS),
    [result, onlyBought, data.purchases]
  )
  const searched = query.trim().length > 0

  return (
    <PageContainer>
      <PageHeader
        title="ค้นราคาซื้อล่าสุด"
        subtitle="พิมพ์ชื่อวัสดุ ระบบจะแสดงราคาที่ซื้อล่าสุดจากใบสั่งซื้อ (PO) ที่สั่งจริง ไม่นับฉบับร่างหรือที่ยกเลิก"
      />

      <Card className="space-y-3 p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ค้นหาวัสดุ เช่น ปูนทราย, ท่อ pvc 1/2, ทีโอเอ"
            className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-9 text-sm focus:border-indigo-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="ล้างคำค้น"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={onlyBought} onChange={(e) => setOnlyBought(e.target.checked)} />
          แสดงเฉพาะวัสดุที่เคยซื้อแล้ว
        </label>
        {result.readAs && <p className="text-xs text-slate-500">ค้นหาเป็น &ldquo;{result.readAs}&rdquo; (ตัวอักษรไทยที่พิมพ์ด้วยคีย์บอร์ดอังกฤษ)</p>}
        {result.approximate && <p className="text-xs text-slate-500">บางรายการตรงโดยประมาณ (คำสะกดใกล้เคียง)</p>}
      </Card>

      {!searched ? (
        <p className="text-sm text-slate-500">พิมพ์ชื่อวัสดุเพื่อดูราคาที่ซื้อล่าสุด</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">
          {onlyBought ? 'ไม่พบวัสดุที่เคยซื้อตรงกับคำค้น (ลองเอาเครื่องหมายถูก "เฉพาะที่เคยซื้อ" ออกเพื่อดูทั้งหมด)' : 'ไม่พบวัสดุ'}
        </p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const list = data.purchases[r.item.id] || []
            const last = list[0]
            const open = openId === r.item.id
            return (
              <Card key={r.item.id} className="p-0">
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : r.item.id)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 p-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-slate-900">
                      {highlightParts(r.item.name, result.tokens).map((part, i) =>
                        part.hit ? (
                          <mark key={i} className="rounded bg-amber-100 px-0.5">
                            {part.text}
                          </mark>
                        ) : (
                          <span key={i}>{part.text}</span>
                        )
                      )}
                    </p>
                    {last ? (
                      <p className="text-xs text-slate-500">
                        {thaiDate(last.orderDate)} · {last.supplier || 'ไม่ระบุร้าน'} · PO {last.poNo}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400">ยังไม่เคยซื้อ</p>
                    )}
                  </div>
                  {last && (
                    <div className="text-right">
                      <p className="text-base font-semibold text-slate-900">
                        {money(last.netUnitPrice)} <span className="text-xs font-normal text-slate-500">บาท/{last.unit || r.item.unit}</span>
                      </p>
                      <p className="text-xs text-slate-500">{vatLabel(last)}</p>
                    </div>
                  )}
                </button>
                {open && list.length > 0 && <PriceChart key={r.item.id} list={list} fallbackUnit={r.item.unit} />}
                {open && list.length > 0 && (
                  <div className="border-t border-slate-200 px-3 py-2">
                    <p className="mb-1 text-xs text-slate-500">ซื้อล่าสุด {Math.min(list.length, TABLE_ROWS)} จาก {list.length} ครั้ง</p>
                    <table className="w-full table-fixed text-xs">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="w-[17%] py-1 font-medium">วันที่</th>
                          <th className="w-[27%] py-1 font-medium">ร้านค้า</th>
                          <th className="w-[14%] py-1 font-medium">PO</th>
                          <th className="w-[14%] py-1 text-right font-medium">จำนวน</th>
                          <th className="w-[16%] py-1 text-right font-medium">ราคา/หน่วย</th>
                          <th className="w-[12%] py-1 pl-2 font-medium">VAT</th>
                        </tr>
                      </thead>
                      <tbody>
                        {list.slice(0, TABLE_ROWS).map((p, i) => (
                          <tr key={`${p.purchaseOrderId}-${i}`} className="border-t border-slate-100 align-top">
                            <td className="py-1">{thaiDate(p.orderDate)}</td>
                            <td className="break-words py-1">{p.supplier || '-'}</td>
                            <td className="py-1">
                              <Link href={`/dashboard/procurement/orders/${p.purchaseOrderId}`} className="text-indigo-600 hover:underline">
                                {p.poNo}
                              </Link>
                            </td>
                            <td className="py-1 text-right">
                              {qtyFmt(p.quantity)} {p.unit || r.item.unit}
                            </td>
                            <td className="py-1 text-right font-medium">
                              {money(p.netUnitPrice)}
                              {p.lineDiscount > 0 && <span className="block font-normal text-slate-400">หลังส่วนลด</span>}
                            </td>
                            <td className="py-1 pl-2 text-slate-500">{p.vatPercent <= 0 ? '-' : p.vatType === 'inclusive' ? 'รวม' : 'ไม่รวม'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )
          })}
          {result.rows.length > rows.length && onlyBought === false && (
            <p className="text-xs text-slate-500">แสดง {MAX_RESULTS} รายการแรก พิมพ์เพิ่มเพื่อให้แคบลง</p>
          )}
        </div>
      )}
    </PageContainer>
  )
}
