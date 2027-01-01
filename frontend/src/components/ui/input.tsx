import * as React from 'react'
import { cn } from '@/lib/utils'

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          'flex min-h-[44px] h-11 w-full rounded-[14px] border border-[var(--line)] bg-[var(--surf)] px-3.5 py-2 text-[14px] text-[var(--fg)] shadow-none file:border-0 file:bg-transparent file:text-[13px] file:font-medium placeholder:text-[var(--mut)] focus-visible:border-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)]/20 disabled:cursor-not-allowed disabled:bg-[var(--ctrl)] disabled:opacity-60',
          className,
        )}
        ref={ref}
        {...props}
      />
    )
  },
)
Input.displayName = 'Input'

export { Input }
