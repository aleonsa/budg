import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-transparent text-[13px] font-semibold leading-none shadow-none transition-[background-color,border-color,color,opacity,transform] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fg)] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-[var(--fg)] text-[var(--inv)] hover:opacity-90',
        destructive: 'bg-[var(--neg)] text-[var(--inv)] hover:opacity-90',
        outline: 'border-[var(--line)] bg-[var(--surf)] text-[var(--fg)] hover:bg-[var(--ctrl)]',
        secondary: 'bg-[var(--ctrl)] text-[var(--fg)] hover:bg-[var(--line)]/60',
        ghost: 'text-[var(--fg)] hover:bg-[var(--ctrl)]',
        link: 'text-[var(--fg)] underline-offset-4 hover:underline',
      },
      size: {
        default: 'min-h-[44px] h-11 px-4',
        sm: 'min-h-[44px] h-11 px-3.5 text-xs',
        lg: 'min-h-[44px] h-12 px-5 text-sm',
        icon: 'min-h-[44px] min-w-[44px] h-11 w-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? 'span' : 'button'
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    )
  },
)
Button.displayName = 'Button'

export { Button }
