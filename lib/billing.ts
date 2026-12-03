import { addDaysStr, latestPct } from '@/lib/weekly-plan'

type BillingOrderFields = { billing_date?: string | null; created_at?: string | null; doc_no?: string | number | null }

/**
 * Chronological order of two bills. Bills are dated by day, so two bills for
 * one job can share a billing_date; ties fall back to when each was created
 * and then to the document number, so "the latest bill" never depends on the
 * order the database happened to return rows in.
 */
export function compareBillingChrono(a: BillingOrderFields, b: BillingOrderFields): number {
  const t = (v: string | null | undefined) => (v ? new Date(v).getTime() || 0 : 0)
  const byDate = t(a.billing_date || a.created_at) - t(b.billing_date || b.created_at)
  if (byDate !== 0) return byDate
  const byCreated = t(a.created_at) - t(b.created_at)
  if (byCreated !== 0) return byCreated
  return (Number(a.doc_no) || 0) - (Number(b.doc_no) || 0)
}

export type BillingRequestType = 'progress' | 'extra_work'
export type BillingAdjustmentType = 'addition' | 'deduction'

export type BillingJobInput = {
  id: string
  progress_percent?: number | null
  request_amount: number
}

export type BillingAdjustmentInput = {
  type: BillingAdjustmentType
  description: string
  plot_name?: string
  unit: string
  quantity: number
  unit_price: number
}

export type BillingPayload = {
  project_id: string
  contractor_id: string
  plot_id?: string | null
  billing_date: string
  note?: string
  type?: BillingRequestType
  selected_jobs?: BillingJobInput[]
  adjustments?: BillingAdjustmentInput[]
  total_work_amount?: number
  total_add_amount?: number
  total_deduct_amount?: number
  net_amount?: number
  wht_percent?: number
  retention_percent?: number
  attachment_urls?: string[] | null
  reason_for_dc?: string | null
}

type ValidatedBillingPayload = BillingPayload & {
  type: BillingRequestType
  selected_jobs: BillingJobInput[]
  adjustments: BillingAdjustmentInput[]
  total_work_amount: number
  total_add_amount: number
  total_deduct_amount: number
  net_amount: number
}

function toNumber(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function clampPercent(value: unknown) {
  const n = toNumber(value)
  if (n < 0) return 0
  if (n > 100) return 100
  return n
}

/** A job's cumulative progress is a percentage of its BOQ line: it can never be above 100 or below 0. */
export function assertProgressWithinRange(jobs: Array<{ progress_percent?: number | null }>) {
  for (const job of jobs) {
    const pct = job.progress_percent
    if (pct != null && (pct < 0 || pct > 100)) {
      throw new Error(`ความคืบหน้า ${pct}% ไม่ถูกต้อง ต้องอยู่ระหว่าง 0-100%`)
    }
  }
}

/**
 * Compute canonical billing totals from the line items. Monetary totals are
 * ALWAYS derived server-side — any totals sent by the client are ignored.
 */
export function computeBillingTotals(
  type: BillingRequestType,
  selected_jobs: BillingJobInput[],
  adjustments: BillingAdjustmentInput[]
) {
  const total_add_amount = adjustments
    .filter((adj) => adj.type === 'addition')
    .reduce((sum, adj) => sum + adj.quantity * adj.unit_price, 0)

  const total_deduct_amount = adjustments
    .filter((adj) => adj.type === 'deduction')
    .reduce((sum, adj) => sum + adj.quantity * adj.unit_price, 0)

  const total_work_amount =
    type === 'extra_work'
      ? 0
      : selected_jobs.reduce((sum, job) => sum + job.request_amount, 0)

  const net_amount = total_work_amount + total_add_amount - total_deduct_amount

  return {
    total_work_amount: toNumber(total_work_amount),
    total_add_amount: toNumber(total_add_amount),
    total_deduct_amount: toNumber(total_deduct_amount),
    net_amount: toNumber(net_amount),
  }
}

export type BillingPayoutFields = {
  type?: string | null
  total_work_amount?: number | null
  total_add_amount?: number | null
  total_deduct_amount?: number | null
  wht_percent?: number | null
  retention_percent?: number | null
  wht_applied?: boolean | null
  retention_applied?: boolean | null
  deduct_applied?: boolean | null
  // Actual withheld amounts as confirmed by the accountant at payout time.
  // These override the percentage-derived amount when present — needed for
  // cases the percent formula can't express, e.g. a DC/extra-work bill
  // (total_work_amount = 0, so retention% always computes to ฿0) that was
  // actually paid with a real-world retention withholding anyway.
  retention_amount?: number | null
  wht_amount?: number | null
}

/**
 * The actual amount transferred to a contractor, as recorded by the
 * accountant at payout time (`markBillingsAsPaidOut`) — NOT the amount a PM
 * approved. The accountant can choose per-bill whether WHT/retention/deduct
 * actually applied, so this must mirror those flags rather than assuming
 * the PM's approval-time percentages always apply.
 */
export function computeActualPayout(bill: BillingPayoutFields) {
  const work = toNumber(bill.total_work_amount)
  const add = toNumber(bill.total_add_amount)
  const deduct = toNumber(bill.total_deduct_amount)
  const retentionPercent = toNumber(bill.retention_percent)
  const whtPercent = toNumber(bill.wht_percent)

  const base = work + add
  const grossBeforeWht = base - deduct
  const retentionAmount = bill.retention_amount != null ? toNumber(bill.retention_amount) : work * (retentionPercent / 100)
  const whtAmount = bill.wht_amount != null ? toNumber(bill.wht_amount) : grossBeforeWht * (whtPercent / 100)
  const actualDeduct = bill.deduct_applied !== false ? deduct : 0
  const actualRetention = bill.retention_applied !== false ? retentionAmount : 0
  const actualWht = bill.wht_applied ? whtAmount : 0

  return toNumber(base - actualDeduct - actualRetention - actualWht)
}

export function validateBillingPayload(payload: BillingPayload): ValidatedBillingPayload {
  const project_id = String(payload.project_id || '').trim()
  const contractor_id = String(payload.contractor_id || '').trim()
  const billing_date = String(payload.billing_date || '').trim()
  const type: BillingRequestType = payload.type === 'extra_work' ? 'extra_work' : 'progress'

  if (!project_id) throw new Error('Project is required')
  if (!contractor_id) throw new Error('Contractor is required')
  if (!billing_date) throw new Error('Billing date is required')

  const selected_jobs: BillingJobInput[] = Array.isArray(payload.selected_jobs)
    ? payload.selected_jobs
        .map((job) => ({
          id: String(job.id || '').trim(),
          progress_percent: job.progress_percent == null ? null : toNumber(job.progress_percent),
          request_amount: Math.max(0, toNumber(job.request_amount)),
        }))
        .filter((job) => job.id)
    : []

  const adjustments: BillingAdjustmentInput[] = Array.isArray(payload.adjustments)
    ? payload.adjustments.map((adj) => ({
        type: adj.type === 'deduction' ? 'deduction' : 'addition',
        description: String(adj.description || '').trim(),
        plot_name: String(adj.plot_name || '').trim(),
        unit: String(adj.unit || '').trim() || 'unit',
        quantity: Math.max(0, toNumber(adj.quantity)),
        unit_price: Math.max(0, toNumber(adj.unit_price)),
      }))
    : []

  assertProgressWithinRange(selected_jobs)

  if (type === 'progress' && selected_jobs.length === 0 && adjustments.length === 0) {
    throw new Error('At least one job or adjustment is required')
  }

  if (type === 'extra_work' && adjustments.length === 0) {
    throw new Error('Extra work request must include at least one adjustment')
  }

  // SECURITY: always recompute totals server-side; ignore client-sent values.
  const totals = computeBillingTotals(type, selected_jobs, adjustments)

  return {
    ...payload,
    project_id,
    contractor_id,
    billing_date,
    type,
    selected_jobs,
    adjustments,
    wht_percent: payload.wht_percent == null ? undefined : clampPercent(payload.wht_percent),
    retention_percent:
      payload.retention_percent == null ? undefined : clampPercent(payload.retention_percent),
    ...totals,
  }
}

/** Site progress recorded on the weekly plan for one job: cumulative %, and the day it was recorded for. */
export type RecordedProgress = { pct: number; asOf: string }

/** A claim this many percentage points above the recorded progress gets a warning. */
export const PROGRESS_CLAIM_TOLERANCE = 5
/** A recorded figure older than this many days is flagged as stale. */
export const PROGRESS_STALE_DAYS = 14

export type ClaimCheck = { none: boolean; over: boolean; stale: boolean; gap: number; ageDays: number }

/** Compares a claimed cumulative % with the recorded site progress. Warns only - never blocks a request. */
export function checkClaimAgainstRecorded(claimed: number | null, recorded: RecordedProgress | undefined, today: string): ClaimCheck {
  if (!recorded) return { none: true, over: false, stale: false, gap: 0, ageDays: 0 }
  const gap = claimed == null ? 0 : claimed - recorded.pct
  const ageDays = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${recorded.asOf}T00:00:00Z`)) / 86400000)
  return { none: false, over: claimed != null && gap > PROGRESS_CLAIM_TOLERANCE, stale: ageDays > PROGRESS_STALE_DAYS, gap, ageDays }
}

/** Latest recorded progress per job from weekly-plan rows (each with its ACTUAL Mon..Sun row). */
export function latestRecordedByJob(
  rows: { job_assignment_id: string | null; week_start: string; actual_pct: (number | null)[] | null }[]
): Record<string, RecordedProgress> {
  const out: Record<string, RecordedProgress> = {}
  for (const row of rows) {
    if (!row.job_assignment_id) continue
    const latest = latestPct((row.actual_pct || []).map((v) => (v == null ? null : Number(v))))
    if (!latest) continue
    const asOf = addDaysStr(row.week_start, latest.day)
    const cur = out[row.job_assignment_id]
    if (!cur || asOf > cur.asOf) out[row.job_assignment_id] = { pct: latest.value, asOf }
  }
  return out
}

/**
 * What a progress line should be worth at the CURRENT job price:
 * BOQ value x percent - already paid. A pending request stores a snapshot
 * amount from the day it was sent; when the admin later corrects the job's
 * price that snapshot goes stale. Returns the stored amount unchanged when
 * it already matches within the rounding slack of a 2-decimal percent (so
 * requests keyed in by amount are not nudged by a few satang), or when the
 * line has no percent to derive from.
 */
export function currentProgressAmount(storedAmount: number, totalBoq: number, paid: number, percent: number | null | undefined) {
  if (percent == null || !Number.isFinite(Number(percent))) return storedAmount
  const fresh = Math.max(0, (totalBoq * Number(percent)) / 100 - paid)
  const slack = Math.max(1, totalBoq * 0.00005 + 0.01)
  return Math.abs(fresh - storedAmount) <= slack ? storedAmount : fresh
}
