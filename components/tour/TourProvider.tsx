'use client'

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { HelpCircle, X } from 'lucide-react'
import { TOURS, hasAnchor, type TourDef, type TourStep } from '@/lib/tours/definitions'

/**
 * In-app walkthroughs. A tour belongs to a page (its `path`), to a popup (its
 * `dialog` title), or to a screen that calls useTour('<id>') while open. The
 * first time a person sees that screen the tour starts by itself; after they
 * finish or skip it, only the "?" button (TourHelpButton) brings it back.
 * "Already seen" is kept in this browser per user, so no database change was
 * needed. See lib/tours/definitions.ts for the text and rules.
 */

type Seen = Record<string, number>
type Active = { tour: TourDef; steps: TourStep[]; index: number; newOnly: boolean }

type Ctx = {
  available: string[]
  register: (id: string) => () => void
  start: (id: string) => void
  isUnseen: (id: string) => boolean
}

const TourContext = createContext<Ctx | null>(null)

const STORAGE_PREFIX = 'buildflow.tours.v1:'
const OVERLAY_ATTR = 'data-tour-overlay'

const PATH_TOURS = Object.values(TOURS).filter((t) => t.path).map((t) => ({ id: t.id, re: new RegExp(t.path as string) }))
const DIALOG_TOURS = Object.values(TOURS).filter((t) => t.dialog).map((t) => ({ id: t.id, re: new RegExp(t.dialog as string) }))

function readSeen(userKey: string): Seen {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_PREFIX + userKey) || '{}') as Seen
  } catch {
    return {}
  }
}

function writeSeen(userKey: string, seen: Seen) {
  try {
    localStorage.setItem(STORAGE_PREFIX + userKey, JSON.stringify(seen))
  } catch {
    /* private mode or storage blocked: the tour just shows again next time */
  }
}

/** Open popups (our Modal renders role="dialog" aria-modal), oldest first. */
function openDialogs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).filter(
    (d) => !d.hasAttribute(OVERLAY_ATTR) && isShown(d)
  )
}

function dialogTitle(d: HTMLElement) {
  const id = d.getAttribute('aria-labelledby')
  const el = id ? document.getElementById(id) : null
  return (el?.textContent || d.getAttribute('aria-label') || '').trim()
}

const TEXT_CANDIDATES = 'button, a, [role="tab"], label, th, h1, h2, h3, h4, summary, legend'

function norm(t: string | null | undefined) {
  return (t || '').replace(/\s+/g, ' ').trim()
}

/** Finds what a step points at, inside the tour's popup or on the page (outside popups). */
function findTarget(step: TourStep | undefined, tour?: TourDef): HTMLElement | null {
  if (!step || !hasAnchor(step)) return null
  const dialogs = openDialogs()
  const root: ParentNode = tour?.dialog ? (dialogs[dialogs.length - 1] ?? document) : document
  // Page tours ignore what is inside popups; popup tours look only inside
  // theirs; screen tours (useTour) may be either, so they look everywhere.
  const inScope = (el: HTMLElement) =>
    !el.closest(`[${OVERLAY_ATTR}]`) && (!tour?.path || !el.closest('[role="dialog"][aria-modal="true"]'))
  let list: HTMLElement[] = []
  if (step.target) list = Array.from(root.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(step.target)}"]`))
  else if (step.selector) list = Array.from(root.querySelectorAll<HTMLElement>(step.selector))
  else if (step.text) {
    const want = norm(step.text)
    list = Array.from(root.querySelectorAll<HTMLElement>(TEXT_CANDIDATES))
      .filter((el) => norm(el.textContent).includes(want))
      // The tightest match: a button rather than the card around it.
      .sort((a, b) => norm(a.textContent).length - norm(b.textContent).length)
  }
  for (const el of list) if (inScope(el) && isShown(el)) return el
  return null
}

function isShown(el: HTMLElement) {
  if (el.closest('[inert]')) return false
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return false
  const style = getComputedStyle(el)
  return style.visibility !== 'hidden' && style.opacity !== '0'
}

function stepsFor(tour: TourDef, role: string | undefined, sinceVersion: number) {
  return tour.steps.filter(
    (s) =>
      (!s.roles || (role != null && s.roles.includes(role))) &&
      (s.since ?? 1) > sinceVersion &&
      (!hasAnchor(s) || findTarget(s, tour) != null)
  )
}

/** Titles of the popups open right now; re-read when the page's DOM changes. */
function useOpenDialogTitles() {
  const [titles, setTitles] = useState<string[]>([])
  useEffect(() => {
    let frame = 0
    const read = () => {
      frame = 0
      const next = openDialogs().map(dialogTitle)
      setTitles((prev) => (prev.length === next.length && prev.every((t, i) => t === next[i]) ? prev : next))
    }
    const observer = new MutationObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(read)
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'role', 'class'] })
    read()
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])
  return titles
}

export function TourProvider({ userKey, role, children }: { userKey: string; role?: string; children: React.ReactNode }) {
  const [registered, setRegistered] = useState<string[]>([])
  const [active, setActive] = useState<Active | null>(null)
  const [seen, setSeen] = useState<Seen>({})
  const seenLoaded = useRef(false)
  const pathname = usePathname() || ''
  const dialogTitles = useOpenDialogTitles()

  // localStorage only exists in the browser, so load after mount.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of browser storage after mount
    setSeen(readSeen(userKey))
    seenLoaded.current = true
  }, [userKey])

  const register = useCallback((id: string) => {
    setRegistered((r) => [...r.filter((x) => x !== id), id])
    return () => setRegistered((r) => r.filter((x) => x !== id))
  }, [])

  const pathTours = useMemo(() => PATH_TOURS.filter((t) => t.re.test(pathname)).map((t) => t.id), [pathname])
  const dialogTours = useMemo(() => {
    const top = dialogTitles[dialogTitles.length - 1]
    return top ? DIALOG_TOURS.filter((t) => t.re.test(top)).map((t) => t.id) : []
  }, [dialogTitles])

  // Newest/most specific last: page tours, then screens that registered, then the open popup's.
  const available = useMemo(() => {
    const all = [...pathTours, ...registered, ...dialogTours]
    return all.filter((id, i) => all.indexOf(id) === i && TOURS[id])
  }, [pathTours, registered, dialogTours])

  const markSeen = useCallback(
    (tour: TourDef) => {
      setSeen((prev) => {
        const next = { ...prev, [tour.id]: tour.version }
        writeSeen(userKey, next)
        return next
      })
    },
    [userKey]
  )

  const start = useCallback(
    (id: string) => {
      const tour = TOURS[id]
      if (!tour) return
      const steps = stepsFor(tour, role, 0)
      if (steps.length > 0) setActive({ tour, steps, index: 0, newOnly: false })
    },
    [role]
  )

  const isUnseen = useCallback((id: string) => (seen[id] ?? 0) < (TOURS[id]?.version ?? 0), [seen])

  // Auto-start: an open popup's tour first; with no popup open, the new-menu
  // tour, then the newest screen. Waits for the targets to render.
  const pending = useMemo(() => {
    if (dialogTitles.length > 0) {
      const inPopup = [...dialogTours, ...[...registered].reverse().filter((id) => TOURS[id]?.inPopup)]
      return inPopup.find((id) => isUnseen(id))
    }
    if (registered.includes('menu') && isUnseen('menu')) return 'menu'
    return [...available].reverse().find((id) => isUnseen(id) && !TOURS[id].dialog)
  }, [available, dialogTours, dialogTitles.length, registered, isUnseen])

  useEffect(() => {
    if (active || !pending || !seenLoaded.current) return
    const tour = TOURS[pending]
    if (!tour) return
    const since = seen[pending] ?? 0
    let tries = 0
    const timer = window.setInterval(() => {
      tries += 1
      const steps = stepsFor(tour, role, since)
      const anchored = steps.filter(hasAnchor).length
      const wantsAnchors = tour.steps.some(hasAnchor)
      // Start once something to point at is on screen (data loads after the
      // page), or after ~2s with whatever is there; give up quietly after ~12s.
      if (steps.length > 0 && (anchored > 0 || !wantsAnchors || tries >= 5)) {
        window.clearInterval(timer)
        setActive({ tour, steps, index: 0, newOnly: since > 0 })
      } else if (tries > 30) {
        window.clearInterval(timer)
      }
    }, 400)
    return () => window.clearInterval(timer)
  }, [active, pending, role, seen])

  // The popup a tour belongs to closed: end it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reacting to a popup closing outside React
    if (active?.tour.dialog && !dialogTours.includes(active.tour.id)) setActive(null)
  }, [active, dialogTours])

  const end = useCallback(() => {
    if (active) markSeen(active.tour)
    setActive(null)
  }, [active, markSeen])

  const go = useCallback((delta: number) => {
    setActive((a) => {
      if (!a) return a
      // Skip steps whose target disappeared since the tour started.
      let i = a.index + delta
      while (i >= 0 && i < a.steps.length && hasAnchor(a.steps[i]) && !findTarget(a.steps[i], a.tour)) i += delta
      if (i < 0) return a
      if (i >= a.steps.length) return null
      return { ...a, index: i }
    })
  }, [])

  // Finishing by "next" on the last step (or a popup closing) returns null; mark it seen.
  const lastTour = useRef<TourDef | null>(null)
  useEffect(() => {
    if (active) lastTour.current = active.tour
    else if (lastTour.current) {
      markSeen(lastTour.current)
      lastTour.current = null
    }
  }, [active, markSeen])

  const value = useMemo(() => ({ available, register, start, isUnseen }), [available, register, start, isUnseen])

  return (
    <TourContext.Provider value={value}>
      {children}
      {active && <TourOverlay active={active} onNext={() => go(1)} onBack={() => go(-1)} onClose={end} />}
    </TourContext.Provider>
  )
}

export function useTour(id: string, enabled = true) {
  const ctx = useContext(TourContext)
  const register = ctx?.register
  useEffect(() => {
    if (!register || !enabled || !TOURS[id]) return
    return register(id)
  }, [register, id, enabled])
}

/** For server components: renders nothing, registers the tour. */
export function TourMount({ id }: { id: string }) {
  useTour(id)
  return null
}

/** The "?" button. Hidden when the open screen has no tour. */
export function TourHelpButton({ floating = false }: { floating?: boolean }) {
  const ctx = useContext(TourContext)
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  if (!ctx || ctx.available.length === 0) return null
  const tours = [...ctx.available].reverse().map((id) => TOURS[id]).filter(Boolean)
  const unseen = tours.some((t) => ctx.isUnseen(t.id))
  const startOne = (id: string) => {
    setOpen(false)
    ctx.start(id)
  }

  return (
    <div ref={boxRef} className={floating ? 'fixed bottom-4 right-4 z-40' : 'relative'}>
      <button
        type="button"
        data-tour="tour-help"
        onClick={() => (tours.length === 1 ? startOne(tours[0].id) : setOpen((o) => !o))}
        aria-label="คำแนะนำการใช้งานหน้านี้"
        title="คำแนะนำการใช้งานหน้านี้"
        className={`relative flex h-9 w-9 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-900/[0.05] hover:text-indigo-600 ${floating ? 'border border-slate-200 bg-white shadow-md' : ''}`}
      >
        <HelpCircle className="h-5 w-5" aria-hidden />
        {unseen && <span aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-red-500 ring-2 ring-white" />}
      </button>
      {open && (
        <div className={`absolute z-50 w-64 rounded-xl border border-slate-200 bg-white p-1.5 text-sm shadow-lg ${floating ? 'bottom-11 right-0' : 'right-0 top-11'}`}>
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold text-slate-400">คำแนะนำของหน้านี้</p>
          {tours.map((t) => (
            <button key={t.id} type="button" onClick={() => startOne(t.id)} className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-slate-700 hover:bg-slate-50">
              <span>{t.title}</span>
              {ctx.isUnseen(t.id) && <span className="rounded-full bg-indigo-600 px-1.5 text-[10px] font-semibold text-white">ใหม่</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */

const GAP = 14
const PAD = 6

function TourOverlay({ active, onNext, onBack, onClose }: { active: Active; onNext: () => void; onBack: () => void; onClose: () => void }) {
  const holeRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const arrowRef = useRef<HTMLSpanElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const step = active.steps[active.index]
  const last = active.index === active.steps.length - 1

  // Position the highlight and bubble by writing styles directly (they follow
  // scrolling and resizing without re-rendering React).
  const place = useCallback(() => {
    const hole = holeRef.current
    const bub = bubbleRef.current
    const arrow = arrowRef.current
    if (!hole || !bub || !arrow) return
    const el = findTarget(step, active.tour)
    const sheet = window.innerWidth < 640
    bub.dataset.sheet = sheet ? '1' : '0'
    if (!el) {
      Object.assign(hole.style, { left: '50%', top: '45%', width: '0px', height: '0px', outlineWidth: '0px' })
      arrow.style.display = 'none'
      if (!sheet) {
        bub.style.left = `${Math.max(16, (window.innerWidth - bub.offsetWidth) / 2)}px`
        bub.style.top = `${Math.max(16, (window.innerHeight - bub.offsetHeight) / 2)}px`
      }
      return
    }
    const r = el.getBoundingClientRect()
    Object.assign(hole.style, {
      left: `${r.left - PAD}px`,
      top: `${r.top - PAD}px`,
      width: `${r.width + PAD * 2}px`,
      height: `${r.height + PAD * 2}px`,
      outlineWidth: '2px',
    })
    if (sheet) {
      arrow.style.display = 'none'
      return
    }
    const bw = bub.offsetWidth
    const bh = bub.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    let top: number
    let left: number | undefined
    let side: 'up' | 'down' | 'left' | 'none'
    if (vh - r.bottom > bh + GAP + 8) {
      top = r.bottom + GAP
      side = 'up'
    } else if (r.top > bh + GAP + 8) {
      top = r.top - bh - GAP
      side = 'down'
    } else if (vw - r.right > bw + GAP + 8) {
      left = r.right + GAP
      top = Math.max(12, Math.min(r.top, vh - bh - 12))
      side = 'left'
    } else {
      top = Math.max(12, vh - bh - 12)
      side = 'none'
    }
    if (left === undefined) left = Math.max(16, Math.min(r.left + r.width / 2 - bw / 2, vw - bw - 16))
    bub.style.top = `${top}px`
    bub.style.left = `${left}px`
    arrow.style.cssText = ''
    const ax = `${Math.max(14, Math.min(r.left + r.width / 2 - left - 6, bw - 26))}px`
    if (side === 'up') Object.assign(arrow.style, { top: '-6px', left: ax })
    else if (side === 'down') Object.assign(arrow.style, { bottom: '-6px', left: ax })
    else if (side === 'left') Object.assign(arrow.style, { left: '-6px', top: '18px' })
    else arrow.style.display = 'none'
  }, [step, active.tour])

  useLayoutEffect(() => {
    const el = findTarget(step, active.tour)
    if (el) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
    }
    place()
    nextRef.current?.focus({ preventScroll: true })
    // Smooth scrolling and late layout: settle a few times.
    const timers = [120, 320, 650].map((ms) => window.setTimeout(place, ms))
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [step, place, active.tour])

  useEffect(() => {
    const onMove = () => place()
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    const tick = window.setInterval(place, 600)
    return () => {
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
      window.clearInterval(tick)
    }
  }, [place])

  // Capture phase so an open popup underneath doesn't also close on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowRight') {
        e.stopPropagation()
        onNext()
      } else if (e.key === 'ArrowLeft') {
        e.stopPropagation()
        onBack()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, onNext, onBack])

  const isNew = active.newOnly || (step.since ?? 1) > 1

  return createPortal(
    <>
      {/* Clicks on the dimmed page do nothing, so the tour isn't lost by accident. */}
      <div className="fixed inset-0 z-[1000]" aria-hidden {...{ [OVERLAY_ATTR]: '' }} />
      <div
        ref={holeRef}
        aria-hidden
        className="pointer-events-none fixed z-[1001] rounded-xl outline outline-2 outline-offset-2 outline-indigo-500 transition-all duration-200 motion-reduce:transition-none"
        style={{ boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.55)' }}
      />
      <div
        ref={bubbleRef}
        {...{ [OVERLAY_ATTR]: '' }}
        role="dialog"
        aria-modal="true"
        aria-label={step.title}
        className="fixed z-[1002] w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl bg-slate-900 px-4 pb-3 pt-3.5 text-white shadow-2xl transition-[top,left] duration-200 motion-reduce:transition-none data-[sheet='1']:!inset-x-0 data-[sheet='1']:!bottom-0 data-[sheet='1']:!top-auto data-[sheet='1']:!left-0 data-[sheet='1']:w-auto data-[sheet='1']:max-w-none data-[sheet='1']:rounded-b-none data-[sheet='1']:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      >
        <span ref={arrowRef} aria-hidden className="absolute h-3 w-3 rotate-45 bg-slate-900" />
        <button type="button" onClick={onClose} aria-label="ปิดคำแนะนำ" className="absolute right-2 top-2 rounded-md p-1 text-slate-400 hover:text-white">
          <X className="h-4 w-4" />
        </button>
        <h3 className="mr-7 text-[15px] font-semibold leading-snug">
          {step.title}
          {isNew && <span className="ml-2 rounded-full bg-indigo-500 px-1.5 py-0.5 align-middle text-[10px] font-semibold">ใหม่</span>}
        </h3>
        <p className="mt-1 text-[13.5px] leading-relaxed text-slate-200">{step.body}</p>
        <div className="mt-3 flex items-center gap-2">
          <div className="flex flex-1 items-center gap-1" aria-label={`ขั้นที่ ${active.index + 1} จาก ${active.steps.length}`}>
            {active.steps.map((s, i) => (
              <span key={i} className={`h-1.5 rounded-full ${i === active.index ? 'w-4 bg-white' : 'w-1.5 bg-slate-500'}`} />
            ))}
          </div>
          {active.index === 0 ? (
            !last && (
              <button type="button" onClick={onClose} className="px-1.5 py-1 text-[12.5px] text-slate-400 hover:text-white">
                ข้ามทั้งหมด
              </button>
            )
          ) : (
            <button type="button" onClick={onBack} className="rounded-lg border border-slate-600 px-2.5 py-1 text-[13px] hover:border-slate-400">
              ย้อนกลับ
            </button>
          )}
          <button ref={nextRef} type="button" onClick={onNext} className="rounded-lg bg-indigo-500 px-3.5 py-1 text-[13px] font-semibold hover:bg-indigo-400">
            {last ? 'เข้าใจแล้ว' : 'ถัดไป'}
          </button>
        </div>
      </div>
    </>,
    document.body
  )
}
