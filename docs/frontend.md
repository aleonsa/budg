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

Dates are ISO date strings (`YYYY-MM-DD`) unless a backend endpoint explicitly returns timestamps later. Use `capitalizeFirst` from `frontend/src/lib/date.ts` when capitalizing formatted Spanish month/date labels so prepositions (`de`) stay lowercase instead of using CSS `capitalize`.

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
- Tonal category families (`terr`, `sal`, `piz`, `ocr`, `cir`, `ros`, `pet`, `neutro`) and account card tones (`--ink0`, `--navy`, `--forest`, `plum`, `wine`) mapped in `frontend/src/lib/colors.ts` without mutating persisted `AccentColor` values.
- Touch targets at least 44px (enforced across all `ui/button` and `ui/input` variants), AA contrast, visible focus rings, and tabular numerals for money.
- Compact spacing, clear hierarchy, rankings/rows/bars over chart libraries.
- Keep mobile layouts single-column unless a small grid is clearly readable; desktop (`lg+`) uses the persistent `216px` sidebar plus bounded content widths (`max-w-[1440px]` in `AppShell`, `lg:max-w-[1120px]` on `/`, `max-w-2xl`/`lg:max-w-3xl` on single-column views).

## Navigation

Desktop sidebar includes primary and secondary modules plus the "Habla con budg" assistant toggle. Mobile bottom navigation has five items (`Inicio`, `Mov.`, `+`, `Cuentas`, `Más`) where `Más` navigates to `/more` with secondary routes (including `Préstamos`) and `Habla con budg`. Primary screens (`Inicio`, `Movimientos`, `Cuentas`) also expose the top-right `Habla con budg` button on mobile.

If adding a new secondary module, add it to the sidebar and expose it from `/more` or contextual links rather than adding a sixth item to the bottom nav.

## Loading, Motion And Empty States

Use static `role="status"` loading states for initial queries and `role="alert"` surface cards (`rounded-[20px] bg-[var(--surf)]`) for query errors. Short CSS/React micro-animations (sheet enter, segmented pill slide, value swap/pop) are allowed when they clarify state changes and must respect `prefers-reduced-motion: reduce`. Empty states (`EmptyState`) use surface cards explaining the next user action.

## Quick Capture & Idempotency

`CaptureSheet` (launched from the `+` button via `QuickActionModal`, or prefilled from the desktop quick bar on `/`) handles creating expenses, income, transfers, and MSI purchases (2–60 months, always posting `totalAmount` to `POST /v1/msi-purchases`). Editing existing transactions stays in `TransactionForm`.

- Tapping a category (non-MSI, non-transfer, valid amount, no unresolved ambiguity) or a frequent expense saves in one tap with double-tap protection and an async `Deshacer` toast that awaits `DELETE` confirmation and surfaces errors on failure. MSI purchases and transfers always require explicit `Guardar`.
- Manual edits always take precedence over parsed free-text values (`manual > parser > prefill > default`), and removing tokens from free text clears unedited parsed values.
- Ambiguous parsed fields (`ambiguous.*`) are named explicitly and block submission until resolved by the user.
- Every submit payload is bound to a deterministic `Idempotency-Key` in the current attempt so identical retries reuse the same key. If a network/5xx error occurs and the user modifies the payload, the sheet warns and refreshes transactions before allowing a different write. Late failure toasts only fire when the attempt settles cleanly to `rejected`, never while `uncertain`.

## Inicio (`/`)

`DashboardPage` implements the redesigned home view on mobile and 3-column desktop (`lg+`):

- Header contains `BudgLogo` (mobile), `SegmentedPill` (`Por día` | `Por categoría`), a `Calendario` toggle button (preserving `CalendarView` and `+ Agregar` with prefilled date, synced to the selected month), and `Habla con budg` on mobile.
- On desktop (`lg+`), `/` switches to a 3-column grid (`Sidebar` + center column + sticky right `<aside>`): the center column adds the quick `"Registra o pregunta"` bar (expenses with amounts open `CaptureSheet` prefilled; questions open the assistant with a draft), a `64px` hero, taller daily bars with `1..N` labels, and a 3/4-column tinted category tile grid; the right `<aside>` displays the printed `DayReceiptCard` and active `Cuentas` summary cards.
- Tapping the spending heading opens the month selector governing `Por día`, `Por categoría`, and `Calendario`.
- All expenses on `/` are strictly cut off at `asOf` (today in the current month, full month in past months, `$0.00` with a notice in future months).
- Pace compares against the most recent applicable global budget when it is `monthly` (total spend), or falls through to active monthly category budgets (only spend in those budgeted categories); weekly/yearly category budgets compare against their own cycle and state `"esta semana"` / `"en esa semana"` / `"este año"` / `"en ese año"`.
- Prior summary cards live in their domain pages with exact amounts: operating funds, debt, net worth, and MSI burden in `/accounts`; income, savings, net worth timeline, and category breakdowns in `/stats`; critical budget alerts in `/budgets`; goals in `/goals`; full ledger with natural-language search (`parseSearchQuery`) in `/transactions`.

## Assistant (`Habla con budg`)

`FabChat` renders the drawer/modal assistant with SSE streaming (`POST /v1/agent/chat`), optional image attachments (OCR), tool activity indicators, and structured confirmation cards populated from the optional `proposal` payload in `response.completed`.

- Mutations never execute without an explicit user click sending the server-issued `confirmationToken`.
- Confirmation cards respect `confirmationExpiresAt`, mark interrupted or superseded confirmations as `uncertain` instead of `cancelled`, and invalidate all affected TanStack Query caches (including `categories`, `rules`, `loans`, and `accounts`/statements).

## Testing Status

Vitest and Testing Library cover business logic and observable behavior across:

- Money/date helpers and derived financial calculations.
- Zustand stores, API mock contracts, and TanStack Query hooks.
- Shared UI, authenticated navigation, and transaction workflows.
- Dashboard, account, budget, goal, category, rule, statistics, and settings pages.

CI enforces at least 80% globally for statements, branches, functions, and lines.
Tests assert user-visible behavior and business outcomes; avoid snapshots, styling
details, and calls added only to increase coverage.
