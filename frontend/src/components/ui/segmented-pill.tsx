import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  icon?: React.ReactNode
}

interface SegmentedPillProps<T extends string> {
  options: readonly SegmentedOption<T>[]
  /** Null represents no active selection (e.g. when an alternate view like Calendar is open). */
  value: T | null
  onChange: (value: T) => void
  ariaLabel: string
  /**
   * 'tabs' uses role="tablist" + role="tab" + aria-selected (for view switchers).
   * 'group' uses role="group" + aria-pressed (for mode selectors).
   */
  mode?: 'tabs' | 'group'
  /**
   * 'surface' uses light thumb on seg track (e.g. header view toggles).
   * 'inverted' uses fg thumb with inv text on ctrl track (e.g. Captura kind switcher).
   */
  tone?: 'surface' | 'inverted'
  className?: string
}

/**
 * Accessible segmented control with animated sliding thumb and keyboard navigation
 * (ArrowLeft, ArrowRight, Home, End). Respects prefers-reduced-motion.
 */
export function SegmentedPill<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  mode = 'group',
  tone = 'surface',
  className,
}: SegmentedPillProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const activeIndex = value === null ? -1 : options.findIndex((option) => option.value === value)

  const moveFocus = (nextIndex: number) => {
    const nextOption = options[nextIndex]
    if (!nextOption) return
    onChange(nextOption.value)
    buttonRefs.current[nextIndex]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (options.length <= 1) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveFocus((index + 1) % options.length)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveFocus((index - 1 + options.length) % options.length)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveFocus(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      moveFocus(options.length - 1)
    }
  }

  const count = Math.max(1, options.length)

  return (
    <div
      role={mode === 'tabs' ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={cn(
        'relative grid min-h-[52px] items-center rounded-full p-1',
        tone === 'inverted' ? 'bg-[var(--ctrl)]' : 'bg-[var(--seg)]',
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      {activeIndex >= 0 && (
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-1 left-1 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.3,1.25,0.5,1)] motion-reduce:transition-none',
            tone === 'inverted' ? 'bg-[var(--fg)]' : 'bg-[var(--thumb)] shadow-xs',
          )}
          style={{
            width: `calc((100% - 0.5rem) / ${count})`,
            transform: `translateX(${activeIndex * 100}%)`,
          }}
        />
      )}

      {options.map((option, index) => {
        const selected = value !== null && option.value === value
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el
            }}
            type="button"
            role={mode === 'tabs' ? 'tab' : undefined}
            aria-selected={mode === 'tabs' ? selected : undefined}
            aria-pressed={mode === 'group' ? selected : undefined}
            tabIndex={
              mode === 'tabs' ? (selected || (activeIndex === -1 && index === 0) ? 0 : -1) : 0
            }
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              'relative z-10 flex min-h-[44px] items-center justify-center gap-1 rounded-full px-1.5 text-[11.5px] font-semibold tracking-[-0.01em] whitespace-nowrap transition-colors duration-200 sm:px-3 sm:text-[13px] sm:tracking-normal motion-reduce:transition-none',
              tone === 'inverted'
                ? selected
                  ? 'text-[var(--inv)]'
                  : 'text-[var(--mut)] hover:text-[var(--fg)]'
                : selected
                  ? 'text-[var(--fg)]'
                  : 'text-[var(--mut)] hover:text-[var(--fg)]',
            )}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
