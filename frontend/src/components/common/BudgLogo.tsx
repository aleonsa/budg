import { cn } from '@/lib/utils'

interface BudgLogoProps {
  size?: number
  className?: string
  decorative?: boolean
}

/**
 * Official budg mark — monochrome rounded square with green accent dot.
 * Adapts automatically between light and dark themes via CSS tokens.
 */
export function BudgLogo({ size = 32, className, decorative = false }: BudgLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : 'budg'}
      aria-hidden={decorative ? true : undefined}
      className={cn('shrink-0', className)}
    >
      <rect x="1" y="1" width="30" height="30" rx="8" fill="var(--fg)" />
      <path
        fill="var(--inv)"
        fillRule="evenodd"
        d="M8 6h4v7.1A7 7 0 1 1 10 18V6H8Zm9 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
        clipRule="evenodd"
      />
      <circle cx="24" cy="8" r="2" fill="var(--salv)" />
    </svg>
  )
}
