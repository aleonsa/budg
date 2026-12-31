# Frontend Guide

## Commands

All commands run from `frontend/`:

```bash
npm run dev
npm run build
npm run lint
npm run preview
```

## Routing Conventions

Page routes live under `frontend/src/routes/<module>/<ModulePage>.tsx` and are registered in `frontend/src/app/router.tsx` with lazy imports.

Keep route components responsible for:

- Data loading through hooks.
- Page-level derived data.
- Page composition.

Avoid moving page-specific helpers into shared modules unless there is a second real consumer.

## Data Conventions

Money is represented as integer cents through the `Cents` type. Use formatters from `frontend/src/lib/format.ts` for display.

Dates are ISO date strings (`YYYY-MM-DD`) unless a backend endpoint explicitly returns timestamps later.

Domain types live in `frontend/src/types/index.ts`. Do not add backend-only fields to frontend types until the API contract is known.

## API Client

All data comes through `frontend/src/lib/api/client.ts`.

When replacing mocks with real HTTP calls:

- Keep exported function names stable where possible.
- Return the existing domain types.
- Throw explicit errors for non-2xx responses.
- Add auth headers from Supabase session tokens once auth is integrated.
- Do not call `fetch()` directly from route components.

## UI Conventions

Use existing primitives from `frontend/src/components/ui`:

- `Card`
- `Badge`
- `Button`
- `Input`
- `Label`
- `Progress`
- `SegmentedPill`
- `Separator`
- `Sheet`

Use common components for domain display:

- `Amount`
- `BudgLogo`
- `CategoryIcon` / `CategoryAvatar`
- `EmptyState`
- `HeroAmount`
- `MovementRow`
- `Toast`

Style direction:

- Warm neutral surfaces (`--bg`, `--surf`, `--nav`, `--ctrl`, `--seg`) with monochrome black-and-white buttons and navigation.
- Tonal category families (`terr`, `sal`, `piz`, `ocr`, `cir`, `ros`, `pet`, `neutro`) mapped in `frontend/src/lib/colors.ts` without mutating persisted `AccentColor` values.
- Touch targets at least 44px, AA contrast, visible focus rings, and tabular numerals for money.
- Compact spacing, clear hierarchy, rankings/rows/bars over chart libraries.
- Keep mobile layouts single-column unless a small grid is clearly readable.

## Navigation

Desktop sidebar includes primary and secondary modules plus the "Habla con budg" assistant toggle. Mobile bottom navigation has five items (`Inicio`, `Mov.`, `+`, `Cuentas`, `Más`) where `Más` opens a bottom sheet with secondary routes (including `Préstamos`) and `Habla con budg`. Primary screens (`Inicio`, `Movimientos`, `Cuentas`) also expose the top-right `Habla con budg` button on mobile.

If adding a new secondary module, add it to the sidebar and expose it from the `Más` sheet or contextual links rather than adding a sixth item to the bottom nav.

## Loading, Motion And Empty States

Use static loading states for initial queries. Short CSS/React micro-animations (sheet enter, segmented pill slide, value swap/pop) are allowed when they clarify state changes and must respect `prefers-reduced-motion: reduce`. Empty states should explain the next user action or the future feature state.

## Quick Capture & Idempotency

`CaptureSheet` (launched from the `+` button via `QuickActionModal`) handles creating expenses, income, transfers, and MSI purchases (2–60 months, always posting `totalAmount` to `POST /v1/msi-purchases`). Editing existing transactions stays in `TransactionForm`.

- Tapping a category (non-MSI, non-transfer, valid amount, no unresolved ambiguity) or a frequent expense saves in one tap with double-tap protection and an async `Deshacer` toast that awaits `DELETE` confirmation and surfaces errors on failure. MSI purchases and transfers always require explicit `Guardar`.
- Manual edits always take precedence over parsed free-text values (`manual > parser > prefill > default`), and removing tokens from free text clears unedited parsed values.
- Ambiguous parsed fields (`ambiguous.*`) are named explicitly and block submission until resolved by the user.
- Every submit payload is bound to a deterministic `Idempotency-Key` in the current attempt so identical retries reuse the same key. If a network/5xx error occurs and the user modifies the payload, the sheet warns and refreshes transactions before allowing a different write.

## Inicio (`/`)

`DashboardPage` implements the redesigned home view:

- Header contains `BudgLogo`, `SegmentedPill` (`Por día` | `Por categoría`), a `Calendario` toggle button (preserving `CalendarView` and `+ Agregar` with prefilled date, synced to the selected month), and `Habla con budg` on mobile (fitting 320px without `MobileUserMenu`; `Préstamos`, `Ajustes`, and `Cerrar sesión` remain accessible from `Más` and `/settings`).
- Tapping the spending heading opens the month selector governing `Por día`, `Por categoría`, and `Calendario`.
- All expenses on `/` are strictly cut off at `asOf` (today in the current month, full month in past months, `$0.00` with a notice in future months).
- Pace compares against an applicable monthly global budget (total spend) or partial monthly category budgets (only spend in those budgeted categories); weekly/yearly category budgets compare against their own cycle and state `"esta semana"` / `"este año"`.
- Prior summary cards live in their domain pages with exact amounts: operating funds, debt, net worth, and MSI burden in `/accounts`; income, savings, net worth timeline, and category breakdowns (denominators including uncategorized) in `/stats`; critical budget alerts in `/budgets`; goals in `/goals`; full ledger in `/transactions`.

## Testing Status

Vitest and Testing Library cover business logic and observable behavior across:

- Money/date helpers and derived financial calculations.
- Zustand stores, API mock contracts, and TanStack Query hooks.
- Shared UI, authenticated navigation, and transaction workflows.
- Dashboard, account, budget, goal, category, rule, statistics, and settings pages.

CI enforces at least 80% globally for statements, branches, functions, and lines.
Tests assert user-visible behavior and business outcomes; avoid snapshots, styling
details, and calls added only to increase coverage.
