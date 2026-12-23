import { useNavigationPending } from '@/router'
import { useEffect, useState } from 'react'

// A navigation that finishes sooner shows no bar: most do, because only a
// page's first visit has code to load.
const SHOW_AFTER = 120
const FADE = 200

/**
 * The thin bar under the top edge while a navigation waits for the next
 * page: it creeps towards the right, then completes and fades.
 */
export function ProgressBar() {
  const pending = useNavigationPending()
  const [phase, setPhase] = useState<'idle' | 'start' | 'run' | 'done'>('idle')

  useEffect(() => {
    if (pending) {
      const timer = setTimeout(() => setPhase('start'), SHOW_AFTER)
      return () => clearTimeout(timer)
    }
    setPhase((current) => (current === 'idle' ? 'idle' : 'done'))
  }, [pending])

  useEffect(() => {
    if (phase === 'start') {
      // One frame at the start width, so the creep is a transition.
      const frame = requestAnimationFrame(() => setPhase('run'))
      return () => cancelAnimationFrame(frame)
    }
    if (phase === 'done') {
      const timer = setTimeout(() => setPhase('idle'), FADE * 2)
      return () => clearTimeout(timer)
    }
  }, [phase])

  if (phase === 'idle') return null

  return (
    <div
      role="progressbar"
      aria-hidden
      className="fixed top-0 left-0 z-[1600] h-[2px] bg-[#64748b] pointer-events-none"
      style={{
        width: phase === 'start' ? '8%' : phase === 'run' ? '90%' : '100%',
        opacity: phase === 'done' ? 0 : 1,
        transition:
          phase === 'run'
            ? 'width 8s cubic-bezier(0.1, 0.5, 0.1, 1)'
            : `width ${FADE}ms ease, opacity ${FADE}ms ease ${FADE}ms`,
      }}
    />
  )
}
