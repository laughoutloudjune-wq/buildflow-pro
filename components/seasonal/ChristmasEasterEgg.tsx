'use client'

import { useEffect, useRef, useState } from 'react'

// Christmas Day easter egg: snow falls over the UI and Santa's sleigh with
// reindeer flies across now and then. Shown only on 25 December (Bangkok
// date). Add ?xmas=1 to any dashboard URL to preview it on other days.
// The overlay never takes clicks and is hidden when printing.

function isChristmasInBangkok(): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date())
  const month = Number(parts.find((p) => p.type === 'month')?.value)
  const day = Number(parts.find((p) => p.type === 'day')?.value)
  return month === 12 && day === 25
}

const SANTA_EVERY_MS = 30000
const SANTA_FLIGHT_MS = 12000

export default function ChristmasEasterEgg() {
  const [active, setActive] = useState(false)
  const [flightKey, setFlightKey] = useState<number | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).get('xmas') === '1'
    if (forced || isChristmasInBangkok()) setActive(true)
  }, [])

  // Snow
  useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let width = 0
    let height = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = window.innerWidth
      height = window.innerHeight
      canvas.width = width * dpr
      canvas.height = height * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)

    const count = reduced ? 40 : Math.min(160, Math.round((window.innerWidth * window.innerHeight) / 9000))
    const flakes = Array.from({ length: count }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      r: 1.5 + Math.random() * 3,
      speed: 0.6 + Math.random() * 1.4,
      sway: Math.random() * Math.PI * 2,
    }))

    let raf = 0
    const tick = () => {
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = 'rgba(255,255,255,0.9)'
      ctx.shadowColor = 'rgba(80,120,180,0.6)'
      ctx.shadowBlur = 3
      for (const f of flakes) {
        if (!reduced) {
          f.y += f.speed
          f.sway += 0.02
          f.x += Math.sin(f.sway) * 0.6
        }
        if (f.y > height + 5) {
          f.y = -5
          f.x = Math.random() * width
        }
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        ctx.fill()
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    }
  }, [active])

  // Santa: first flight shortly after load, then every 30 seconds.
  useEffect(() => {
    if (!active) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let n = 0
    const fly = () => setFlightKey(++n)
    const first = window.setTimeout(fly, 1500)
    const every = window.setInterval(fly, SANTA_EVERY_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(every)
    }
  }, [active])

  if (!active) return null

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[9999] overflow-hidden print:hidden"
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      {flightKey !== null && (
        <div
          key={flightKey}
          className="xmas-santa absolute whitespace-nowrap text-4xl sm:text-5xl"
          style={{ top: '12%', animationDuration: `${SANTA_FLIGHT_MS}ms` }}
        >
          <span className="inline-block -scale-x-100">🦌🦌🦌</span>
          <span className="relative inline-block -scale-x-100">
            🛷
            <span className="absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/3 text-3xl sm:text-4xl">🎅</span>
          </span>
        </div>
      )}
      <style>{`
        @keyframes xmas-fly {
          0% { left: -40%; transform: translateY(0); }
          25% { transform: translateY(-14px); }
          50% { transform: translateY(6px); }
          75% { transform: translateY(-14px); }
          100% { left: 105%; transform: translateY(0); }
        }
        .xmas-santa { left: -40%; animation-name: xmas-fly; animation-timing-function: linear; animation-fill-mode: forwards; }
      `}</style>
    </div>
  )
}
