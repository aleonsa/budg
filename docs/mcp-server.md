# Servidor MCP

`backend/cmd/mcp` expone las herramientas del agente de Budg a clientes MCP
(Claude) por HTTP streamable. No contiene lógica financiera propia: cada
herramienta MCP es una herramienta existente de `internal/agent`, con la misma
validación, el mismo alcance por usuario y la misma regla de confirmación para
escrituras. El adaptador vive en `backend/internal/mcpserver`.

```txt
Cliente MCP (Claude)
  -> Tailscale
  -> /mcp (Bearer token estático)
  -> internal/mcpserver (adaptador)
  -> internal/agent (registro de herramientas, Confirmer)
  -> internal/store -> Postgres (rol budg_api)
```

## Alcance de usuario

El proceso atiende a **un solo usuario**, fijado por `MCP_USER_ID`. Ninguna
herramienta acepta `userId`; un argumento desconocido se rechaza (los esquemas
del agente usan `additionalProperties: false`). Toda consulta lleva el
`user_id` configurado, igual que la API.

## Transporte y autenticación

- Streamable HTTP en `POST /mcp`, **sin estado** (`Stateless`): reiniciar el
  contenedor no deja sesiones colgadas en los clientes.
- `Authorization: Bearer <MCP_AUTH_TOKEN>` obligatorio en `/mcp`. Comparación en
  tiempo constante (SHA-256 de ambos lados). Sin token o con token incorrecto:
  `401` con `WWW-Authenticate: Bearer`.
- `GET /healthz` (liveness) y `GET /readyz` (ping a la base de datos) no
  requieren token ni devuelven datos ni detalles de error.
- El servicio **no debe publicarse a internet**. Acceso solo por Tailscale; ver
  `docs/runbook.md` en `home-server` para la ruta concreta.

## Variables de entorno

| Variable | Requerida | Descripción |
| --- | --- | --- |
| `DATABASE_URL` | sí | DSN PostgreSQL del rol `budg_api`. En `APP_ENV=production` exige `sslmode=verify-full` (con `sslrootcert=/app/certs/supabase-root-2021-ca.pem` en la imagen) |
| `MCP_AUTH_TOKEN` | sí | Token Bearer, mínimo 32 caracteres, aleatorio |
| `MCP_USER_ID` | sí | UUID del usuario de Supabase cuyos datos se exponen |
| `MCP_ENABLE_WRITES` | no | `true` registra las herramientas de escritura. Por defecto `false` |
| `MCP_TOOLSETS` | no | Lista separada por comas de grupos a exponer: `core`, `cards`, `loans`, `planning`, `admin`. Por defecto habilita **todos los grupos** (compatibilidad con clientes actuales); para Hermes configurar `MCP_TOOLSETS=core` explícitamente. Un grupo desconocido falla al arrancar |
| `MCP_CONFIRMATION_SECRET` | si hay escrituras | Secreto HMAC (≥16 caracteres) que firma los tokens de confirmación. No se genera uno efímero: falla al arrancar si falta |
| `MCP_CONFIRMATION_TTL_SECONDS` | no | Vigencia del token de confirmación, 30–1800, por defecto 300 |
| `MCP_TOOL_TIMEOUT_SECONDS` | no | Tope por llamada, 1–120, por defecto 30 |
| `MCP_TIMEZONE` | no | Zona IANA para "hoy". Por defecto `America/Mexico_City` |
| `PORT` | no | Por defecto `8081` |
| `APP_ENV` | no | `development` (defecto), `test` o `production` |
| `LOG_LEVEL` | no | `debug`, `info` (defecto), `warn`, `error` |

Los secretos viven solo en las variables de Coolify. Los mensajes de error de
configuración nombran la variable, nunca su valor.

## Contrato de herramientas

El adaptador MCP traduce entre una interfaz pensada para modelos pequeños y los
esquemas internos de `internal/agent` (el agente interno no cambia):

- **Montos en pesos:** los campos de entrada `*Cents` del agente se exponen sin
  el sufijo `Cents` (`amount`, `targetAmount`, `totalAmount`, etc.) como texto
  decimal en pesos (`"250.50"`, `".50"`), y también se aceptan como número JSON
  (`250.5`) usando el mismo parser entero sin punto flotante. El adaptador
  rechaza más de 2 decimales o valores negativos/cero según el campo. En los
  resultados se añade el monto legible (`"$250.50"`) junto a los campos `*Cents`
  existentes sin romper el JSON previo.
- **Referencias por nombre:** los campos de cuenta (`accountId`,
  `transferToAccountId`) aceptan UUID, nombre o últimos 4 dígitos (`last4`,
  ignorando caracteres no dígito como `"*4915"` o `"x4915"`); los de categoría
  (`categoryId`) aceptan UUID o nombre. La búsqueda ignora acentos, mayúsculas y
  espacios repetidos. Si varias cuentas coinciden de forma exacta y solo una está
  activa, se prefiere la activa; si sigue siendo ambigua o no existe, el
  adaptador devuelve error con las candidatas y `nextActions` concretas.
- **Fechas y formato de resultado:** fechas `YYYY-MM-DD`. Cada resultado es el
  `ToolResult` serializado como JSON en un único bloque de texto:
  `{ status, summary, data, retryable, nextActions }`. `isError` es `true`
  cuando `status` es `error`, y los errores incluyen siempre `nextActions`.
- **Descripciones y `update_*`:** el adaptador expone descripciones cortas en
  español con un ejemplo de argumentos por herramienta. En los `update_*` de
  reemplazo total (`update_budget`, `update_savings_goal`,
  `update_recurring_transaction`, `update_msi_purchase`), todos los campos
  (incluidos los nulables) permanecen en `required`: hay que consultar `list_*`
  primero y pasar `null` solo para dejar el campo vacío.

### Conjuntos de herramientas (`MCP_TOOLSETS`)

`MCP_TOOLSETS` limita qué herramientas aparecen en `tools/list`. Por defecto se
habilitan todos los grupos (`core,cards,loans,planning,admin`) para mantener
compatibilidad con clientes MCP existentes; clientes con modelos pequeños como
Hermes deben fijar `MCP_TOOLSETS=core` explícitamente. Las herramientas fuera de
los grupos activos no se registran.

| Grupo | Herramientas | Estado actual |
| --- | --- | --- |
| `core` | `list_accounts`, `list_categories`, `search_transactions`, `get_financial_summary`, `get_cash_flow_forecast`, `create_transaction`, `update_transaction`, `delete_transaction`, `list_recent_changes`, `undo_change` | Activo (`list_recent_changes` y `undo_change` pre-mapeadas; se exponen en cuanto existan en `internal/agent`) |
| `planning` | Presupuestos, metas de ahorro, recurrentes, MSI y rendimientos (`list_*`, `create_*`, `update_*`, `delete_*`, `reconcile_account_yield`) | Activo |
| `cards` | `list_credit_card_statements`, `pay_credit_card` | Preparado (grupo vacío válido hasta existir en `internal/agent`) |
| `loans` | `list_loans`, `get_loan`, `pay_loan_installment`, `add_loan_extra_payment` | Preparado (grupo vacío válido hasta existir en `internal/agent`) |
| `admin` | `create_account`, `update_account`, `reconcile_account_balance`, `create_category`, `update_category` | Preparado (grupo vacío válido hasta existir en `internal/agent`) |

### Lectura (siempre disponibles dentro de su grupo, `readOnlyHint: true`)

| Herramienta | Qué datos expone |
| --- | --- |
| `list_accounts` | Cuentas: nombre, institución, últimos 4 dígitos, tipo, saldo o crédito disponible/límite, activa |
| `list_categories` | Categorías (id, nombre, tipo) |
| `search_transactions` | Movimientos por rango, tipo, cuenta o categoría: monto, fecha, descripción, comercio. Lista acotada y total |
| `get_financial_summary` | Ingresos, gastos y ahorro neto de un rango |
| `list_budgets` | Presupuestos con gastado/restante del ciclo vigente |
| `list_savings_goals` | Metas con progreso |
| `list_recurring_transactions` | Plantillas recurrentes y próxima aplicación |
| `list_msi_purchases` | Compras a meses sin intereses, cuotas y deuda restante |
| `get_cash_flow_forecast` | Proyección de liquidez a 30/60/90 días |
| `list_account_yields` | Cuentas de ahorro con tasa configurada y rendimiento estimado |

No hay herramientas de préstamos (`/v1/loans`) ni de estados de cuenta PDF: el
agente actual no las tiene. Agregarlas es trabajo posterior, en `internal/agent`.

### Escritura (solo con `MCP_ENABLE_WRITES=true`, `readOnlyHint: false`)

`create_transaction`, `update_transaction`, `delete_transaction`,
`create_budget`, `update_budget`, `delete_budget`, `create_savings_goal`,
`update_savings_goal`, `delete_savings_goal`, `create_recurring_transaction`,
`update_recurring_transaction`, `delete_recurring_transaction`,
`create_msi_purchase`, `update_msi_purchase`, `delete_msi_purchase`,
`reconcile_account_yield`. Las `delete_*` llevan `destructiveHint: true`.

Con `MCP_ENABLE_WRITES` en `false` (o ausente) estas herramientas **no se
registran**: no aparecen en `tools/list` y llamarlas devuelve error de
protocolo sin tocar el store.

#### Flujo de confirmación en dos pasos

Cada herramienta de escritura acepta, además de sus argumentos, un
`confirmationToken` opcional.

1. Primera llamada, sin token: **no ejecuta**. Devuelve una propuesta y
   `data.confirmationToken` (con `confirmationExpiresAt`).
2. Tras la aprobación explícita del usuario, se repite la llamada con
   **exactamente los mismos argumentos** más `confirmationToken`.

El token es un HMAC que liga usuario, herramienta y argumentos **ya traducidos
y resueltos** (UUIDs y centavos enteros) canonicalizados, con expiración. Así,
la confirmación no depende de cómo se escribió el nombre o el decimal, y repetir
la llamada con los mismos argumentos de usuario resuelve de forma idéntica. Un
token falso, vencido o con argumentos distintos no ejecuta: vuelve a proponer.
La llave de idempotencia de la escritura se deriva del token, así que repetir el
paso 2 no duplica el movimiento.

## Datos que expone

Cualquiera con el token Bearer lee los saldos, movimientos, comercios,
presupuestos, metas y deudas del usuario configurado y, con escrituras
habilitadas, puede proponer y (con el token de confirmación) ejecutar cambios.
El control de "usuario aprobó" depende del cliente MCP: el servidor solo
garantiza que la ejecución exige el segundo paso. Un cliente que encadene los dos
pasos sin preguntar al usuario saltaría la confirmación humana.

## Logs

Se registra por llamada: nombre de herramienta, si es de escritura, estado y
duración. **No** se registran argumentos, resultados, tokens ni DSN. Los logs
van a stdout y su retención la define Coolify/Docker.

## Riesgos conocidos

- El proceso usa el DSN de `budg_api` (BYPASSRLS, DML completo). Un compromiso
  del servidor casero expone la base de datos. Mitigación pendiente: rol
  dedicado `budg_mcp` con privilegios mínimos (requiere migración y aprobación).
- Token estático sin rotación automática ni limitación de intentos. Aceptable
  solo detrás de Tailscale.
- Sin cache: cada llamada consulta Postgres en Supabase desde el servidor casero
  (latencia de red y dependencia de Internet).

## Verificación local

```bash
make check-backend   # gofmt, vet, go test -race, build api y mcp, govulncheck
```

Pruebas relevantes en `backend/internal/mcpserver`: el servidor en modo lectura
no expone ni ejecuta escrituras (el store de prueba hace `panic` si se llama
cualquier método de escritura no previsto), la confirmación rechaza tokens
falsos o con argumentos alterados, el Bearer se exige en `/mcp`, y la
configuración rechaza valores inválidos sin filtrar credenciales.
