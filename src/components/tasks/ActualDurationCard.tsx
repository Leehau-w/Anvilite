import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '@/i18n'
import { workItemSurface } from './workItemUI'

export function ActualDurationCard({ title, initial, onClose, onSave }: {
  title: string
  initial?: number
  onClose: () => void
  onSave: (minutes: number) => void
}) {
  const t = useT()
  const inputId = useId()
  const titleId = useId()
  const [value, setValue] = useState(initial === undefined ? '' : String(initial))
  const [failed, setFailed] = useState(false)
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  function close() {
    onClose()
    trigger.current?.focus()
  }

  return createPortal(
    <div onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1300, display: 'grid', placeItems: 'center', padding: 16,
        background: 'rgba(0,0,0,0.28)' }}>
      <form role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Escape') { event.preventDefault(); close() }
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
          if (event.key === 'Tab') {
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input,button:not(:disabled)')]
            const target = event.shiftKey ? controls[0] : controls.at(-1)
            if (event.target === target) {
              event.preventDefault()
              const next = event.shiftKey ? controls.at(-1) : controls[0]
              next?.focus()
            }
          }
        }}
        onSubmit={event => {
          event.preventDefault()
          event.stopPropagation()
          const minutes = Number(value)
          if (!value.trim() || !Number.isFinite(minutes) || minutes < 0 || minutes > 525600) return
          try { onSave(minutes); close() } catch { setFailed(true) }
        }}
        style={{ ...workItemSurface, width: 320, maxWidth: '100%', boxSizing: 'border-box', padding: 16,
          display: 'grid', gap: 10, boxShadow: 'var(--shadow-lg)', color: 'var(--color-text)' }}>
        <strong id={titleId} style={{ fontSize: 15 }}>{t.task_actualMinutes}</strong>
        <div style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{title}</div>
        <label htmlFor={inputId} style={{ fontSize: 12 }}>{t.task_setActualDuration}</label>
        <input id={inputId} type="number" required min={0} max={525600} step="any" autoFocus
          value={value} onFocus={event => event.currentTarget.select()}
          onChange={event => { setValue(event.target.value); setFailed(false) }}
          style={{ boxSizing: 'border-box', width: '100%', minHeight: 34, padding: '4px 8px', borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-border)', color: 'var(--color-text)', background: 'var(--color-bg)' }} />
        {failed && <span role="alert" style={{ fontSize: 12, color: 'var(--color-danger)' }}>{t.activity_actionFailed}</span>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" data-back-dismiss onClick={close} style={buttonStyle}>{t.common_cancel}</button>
          <button type="submit" style={{ ...buttonStyle, background: 'var(--color-accent)', color: 'white' }}>{t.common_save}</button>
        </div>
      </form>
    </div>, document.body,
  )
}

const buttonStyle = {
  padding: '5px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
  color: 'var(--color-text)', background: 'var(--color-bg)', cursor: 'pointer', fontSize: 12,
}
