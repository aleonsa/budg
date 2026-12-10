# Escrituras por MCP para Hermes

Estado: aprobado. Fecha: 2026-12-09.

## Objetivo

Que Hermes (agente en la red local con un modelo Qwen cuantizado) registre y
corrija movimientos, pague tarjetas y préstamos, y administre cuentas y
categorías a través de `budg-mcp`, con trazabilidad completa y forma de
deshacer cada cambio.

## Decisiones tomadas

| Tema | Decisión |
| --- | --- |
| Acceso | Solo Tailscale (`alex-server:8081/mcp`). Nada expuesto a internet, sin OAuth |
| Aprobación humana | Se conserva el flujo de dos pasos con `confirmationToken`. Hermes es responsable de preguntar antes del segundo paso |
| Cobertura | Las 16 herramientas de escritura existentes + pagos de tarjeta + préstamos + cuentas y categorías |
| Trazabilidad | Bitácora de cambios en la base de datos y herramienta para deshacer |
| Base de datos | Rol `budg_mcp` propio |
| Interfaz | Adaptada a un modelo chico: nombres en lugar de UUID, montos en pesos, conjuntos de herramientas |

## Punto de partida

- Las 16 herramientas de escritura ya existen en `internal/agent` y
  `internal/mcpserver` las registra con `MCP_ENABLE_WRITES=true`. Hoy están
  apagadas en Coolify.
- `budg_api` es `NOBYPASSRLS`: las políticas RLS filtran por
  `current_setting('app.user_id')`. La sección "Riesgos conocidos" de
  `docs/mcp-server.md` dice lo contrario y hay que corregirla.
- Riesgo aceptado por la decisión de aprobación: un cliente que encadene los dos
  pasos sin preguntar ejecuta sin aprobación humana. La bitácora y deshacer
  son la red de seguridad.

## Fases (una PR cada una)

### PR 1 — Bitácora de cambios y deshacer

Tabla `public.agent_change_log` (migración nueva, RLS por `user_id`):

| Columna | Uso |
| --- | --- |
| `id`, `user_id`, `created_at` | Identidad |
| `source` | `mcp` o `app_agent` (el agente interno comparte las herramientas) |
| `tool` | Nombre de la herramienta |
| `entity_type`, `entity_id` | Recurso afectado |
| `before`, `after` | Snapshot JSON del recurso antes y después |
| `idempotency_key` | La derivada del `confirmationToken`, única por usuario |
| `undone_at`, `undo_of` | Enlace entre un cambio y su reversión |

- La fila se inserta **en la misma transacción** que la escritura: `RunScoped`
  toma una entrada de bitácora del `context` y la inserta antes del `COMMIT`.
  Si la escritura falla, no queda bitácora; si la bitácora falla, no hay
  escritura.
- Herramientas nuevas:
  - `list_recent_changes` (lectura): últimos N cambios con resumen legible.
  - `undo_change` (escritura, con confirmación): aplica la operación inversa.
    Crear → borrar; borrar → recrear desde `before`; editar → restaurar
    `before`; pago de préstamo → `LoanRepository.Undo`.
- Reglas de deshacer: solo si el recurso no cambió después (estado actual igual
  a `after`) y dentro de 30 días (configurable). Si no, error con la razón.
- La app web muestra la bitácora en Ajustes (lista simple, sin edición). Puede
  ir en una PR posterior.

### PR 2 — Rol `budg_mcp`

Como `budg_api` ya respeta RLS, el valor de un rol propio es:

- Credencial separada: se revoca o rota sin tocar la API.
- Atribución en la base de datos (`current_user`) para auditoría.
- Privilegios mínimos: `SELECT/INSERT/UPDATE/DELETE` solo en las tablas que
  usan las herramientas; sin acceso a tablas de importación de PDF ni a
  `create_idempotency_receipts` de otros flujos si no se necesitan.

Cambios:

- `backend/scripts/bootstrap-runtime-role.sql`: crea `budg_mcp LOGIN
  NOBYPASSRLS` con los mismos `statement_timeout` y `search_path`.
- Migración: agrega `budg_mcp` a cada política `TO budg_api` y otorga los
  `GRANT` por tabla.
- Corregir `docs/mcp-server.md`.
- **Producción:** la migración y la contraseña del rol las aplicas tú. Luego se
  cambia `DATABASE_URL` del servicio MCP en Coolify.

### PR 3 — Interfaz para un modelo chico

Solo en la capa MCP (`internal/mcpserver`). El agente interno no cambia.

- **Referencias por nombre:** `account` acepta UUID, nombre ("Banamex Oro") o
  últimos 4 dígitos ("4915"); `category` acepta UUID o nombre. Coincidencia sin
  acentos ni mayúsculas. Si hay ambigüedad o no hay coincidencia, error con la
  lista de candidatas. El `confirmationToken` se firma sobre los IDs ya
  resueltos, para que la confirmación no dependa de cómo se escribió el nombre.
- **Montos en pesos:** el esquema MCP pide `amount` como texto decimal
  (`"250.50"`). El adaptador convierte a centavos y rechaza más de dos
  decimales. Los resultados incluyen el monto formateado (`$250.50`) junto a los
  centavos.
- **Conjuntos de herramientas:** `MCP_TOOLSETS` limita lo que aparece en
  `tools/list`. Por defecto expone todos los grupos, para no ocultar nada a los
  clientes ya configurados; Hermes usa `MCP_TOOLSETS=core`:
  - `core`: lectura principal + movimientos + `list_recent_changes` +
    `undo_change`.
  - `cards`, `loans`, `planning` (presupuestos, metas, recurrentes, MSI),
    `admin` (cuentas y categorías).
- Descripciones cortas en español, con un ejemplo de argumentos cada una.
- Errores siempre con `nextActions` concretas ("usa list_accounts").

### PR 4 — Herramientas nuevas en `internal/agent`

Todas con el mismo patrón de propuesta y confirmación, y registradas en la
bitácora.

- Tarjetas: `list_credit_card_statements`, `pay_credit_card` (transferencia de
  débito a tarjeta ligada al estado de cuenta; por defecto el vencido más
  antiguo).
- Préstamos: `list_loans`, `get_loan` (calendario), `pay_loan_installment`,
  `add_loan_extra_payment`.
- Cuentas: `create_account`, `update_account`, `reconcile_account_balance`. Sin
  borrado por MCP: se desactiva con `isActive=false`.
- Categorías: `create_category`, `update_category`. Sin borrado por MCP.

Puede dividirse en 4a (tarjetas y préstamos) y 4b (cuentas y categorías).

### PR 5 — Activación

- Coolify: `MCP_ENABLE_WRITES=true`, `MCP_CONFIRMATION_SECRET` (aleatorio, ≥32
  caracteres), `MCP_TOOLSETS`, `DATABASE_URL` de `budg_mcp`.
- Configurar Hermes con el prompt de sistema del flujo de dos pasos.
- Prueba de humo: crear un gasto, verlo en la bitácora, deshacerlo.

## Antes de activar escrituras

Corregir primero el defecto de recurrentes con fecha de inicio pasada (el
backend descuenta del saldo todas las ocurrencias atrasadas). Con escrituras
por MCP, Hermes puede dispararlo con una sola llamada.

## Fuera de alcance

- Exposición a internet y OAuth.
- Aprobación desde la app web (bandeja de pendientes).
- Importación de estados de cuenta PDF por MCP.

## Pendiente para la PR 5

- Configuración concreta del cliente MCP de Hermes y su prompt de sistema.
