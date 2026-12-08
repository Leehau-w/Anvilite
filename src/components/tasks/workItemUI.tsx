import type { CSSProperties } from 'react'
import { motion } from 'framer-motion'

export const workItemSurface: CSSProperties = {
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--color-surface)',
}

export const workItemTitle: CSSProperties = {
  flex: 1, minWidth: 0, fontSize: 14, color: 'var(--color-text)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

interface CheckButtonProps {
  done: boolean
  confirming: boolean
  onComplete: () => void
  compact?: boolean
  label?: string
  habitId?: string
}

export function WorkCheckButton({ done, confirming, onComplete, compact, label, habitId }: CheckButtonProps) {
  return (
    <motion.button type="button" aria-label={label} data-habit-complete={habitId}
      onClick={(e) => { e.stopPropagation(); onComplete() }}
      whileTap={{ scale: 0.9 }}
      style={{
        width: compact ? 16 : 18,
        height: compact ? 16 : 18,
        borderRadius: 'var(--radius-sm)',
        border: `2px solid ${done ? 'var(--color-success)' : confirming ? 'var(--color-warning)' : 'var(--color-border)'}`,
        background: done ? 'var(--color-success)' : confirming ? 'color-mix(in srgb, var(--color-warning) 15%, transparent)' : 'transparent',
        cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: 'border-color 0.15s, background 0.15s', padding: 0,
      }}
    >
      {done && (
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
          <path d="M2 5l2.5 2.5L8 3" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </motion.button>
  )
}
