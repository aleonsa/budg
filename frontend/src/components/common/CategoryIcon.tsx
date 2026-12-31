import { cn } from '@/lib/utils'
import { categoryPalette } from '@/lib/colors'
import type { AccentColor } from '@/types'

import {
  ShoppingCart,
  ShoppingBag,
  Tag,
  House,
  Utensils,
  UtensilsCrossed,
  Coffee,
  Car,
  Fuel,
  Home,
  Film,
  HeartPulse,
  Briefcase,
  Plane,
  GraduationCap,
  Gift,
  PiggyBank,
  Repeat,
  Zap,
  Wifi,
  Shirt,
  PawPrint,
  Sparkles,
  Shield,
  CreditCard,
  Wallet,
  Dumbbell,
  Smartphone,
  Wrench,
  Baby,
  TrendingUp,
  RotateCcw,
  Award,
  HelpCircle,
} from 'lucide-react'

const ICONS: Record<string, typeof ShoppingCart> = {
  ShoppingCart,
  ShoppingBag,
  Tag,
  House,
  Utensils,
  UtensilsCrossed,
  Coffee,
  Car,
  Fuel,
  Home,
  Film,
  HeartPulse,
  Briefcase,
  Plane,
  GraduationCap,
  Gift,
  PiggyBank,
  Repeat,
  Zap,
  Wifi,
  Shirt,
  PawPrint,
  Sparkles,
  Shield,
  CreditCard,
  Wallet,
  Dumbbell,
  Smartphone,
  Wrench,
  Baby,
  TrendingUp,
  RotateCcw,
  Award,
}

export type CategoryAvatarSize = 'sm' | 'md' | 'lg'

const CONTAINER_SIZES: Record<CategoryAvatarSize, string> = {
  sm: 'h-8 w-8',
  md: 'h-9 w-9',
  lg: 'h-[54px] w-[54px]',
}

const ICON_SIZES: Record<CategoryAvatarSize, string> = {
  sm: 'h-4 w-4',
  md: 'h-[17px] w-[17px]',
  lg: 'h-6 w-6',
}

interface CategoryIconProps {
  name: string
  color?: AccentColor
  size?: CategoryAvatarSize
  /** Highlighted state fills the circle with the vivid tone and light icon (e.g. selected category). */
  highlighted?: boolean
  className?: string
}

/**
 * Renders a category icon inside a tonal circle matching the redesign palette.
 */
export function CategoryIcon({
  name,
  color = 'gray',
  size = 'sm',
  highlighted = false,
  className,
}: CategoryIconProps) {
  const Icon = ICONS[name] ?? HelpCircle
  const tone = categoryPalette(color)

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full transition-transform duration-150 motion-reduce:transition-none',
        CONTAINER_SIZES[size],
        highlighted && 'ring-2 ring-[var(--fg)] ring-offset-2 ring-offset-[var(--surf)]',
        className,
      )}
      style={{
        backgroundColor: tone.soft,
        color: tone.ink,
      }}
    >
      <Icon className={ICON_SIZES[size]} aria-hidden="true" />
    </span>
  )
}

export const CategoryAvatar = CategoryIcon
