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
  -> internal/store -> Postgres (rol budg_mcp)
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
- El listener privado (`PORT`, token fijo) **no debe publicarse a internet**.
  Acceso solo por Tailscale; ver `docs/runbook.md` en `home-server` para la ruta
  concreta. Para conectores remotos como la app de Claude existe el listener
  público OAuth separado.

### Listener público OAuth

Cuando `MCP_PUBLIC_ADDR` tiene valor (por ejemplo `:8082`), el proceso levanta
un segundo listener HTTP pensado para exponerse detrás de un túnel HTTPS. El
listener privado (`PORT`, token estático) no cambia.

- Rutas expuestas: `/mcp` (solo OAuth; nunca acepta `MCP_AUTH_TOKEN`),
  `GET /.well-known/oauth-protected-resource` y
  `GET /.well-known/oauth-protected-resource/mcp` (metadatos RFC 9728 con
  `resource`, `authorization_servers` y `bearer_methods_supported: ["header"]`).
  Cualquier otra ruta (incluidos `/healthz` y `/readyz`) responde `404`.
- Validación del token: firma verificada contra el JWKS de `MCP_OAUTH_JWKS_URL`
  (solo claves asimétricas; `HS*` se rechaza), `iss == MCP_OAUTH_ISSUER`,
  `aud == "authenticated"`, expiración obligatoria con 30 s de tolerancia,
  `client_id` presente y dentro de `MCP_OAUTH_CLIENT_IDS`, y
  `sub == MCP_USER_ID`.
- Respuestas de rechazo: sin token o token inválido devuelve `401` con
  `WWW-Authenticate: Bearer` apuntando a `resource_metadata`; `client_id`
  ausente/no permitido o `sub` distinto devuelve `403`. Los logs solo registran
  el motivo genérico (`invalid` o `forbidden`), nunca tokens ni claims.

El JWKS se carga en segundo plano con reintentos (2 s a 1 min): si Supabase no
responde al arrancar, el listener privado funciona igual y `/mcp` público
responde `503` con `Retry-After` hasta que el JWKS esté listo. El público
desactiva la protección DNS-rebinding del SDK porque el túnel puede conectarse
por loopback con el `Host` público; cada petición a `/mcp` ya exige OAuth.
`MCP_OAUTH_ISSUER` no lleva `/` final (la comparación del `iss` es exacta).

## Variables de entorno

| Variable | Requerida | Descripción |
| --- | --- | --- |
| `DATABASE_URL` | sí | DSN PostgreSQL del rol `budg_mcp` (usuario `budg_mcp.<project-ref>` en Supabase). En `APP_ENV=production` exige `sslmode=verify-full` (con `sslrootcert=/app/certs/supabase-root-2021-ca.pem` en la imagen) |
| `MCP_AUTH_TOKEN` | sí | Token Bearer, mínimo 32 caracteres, aleatorio |
| `MCP_USER_ID` | sí | UUID del usuario de Supabase cuyos datos se exponen |
| `MCP_ENABLE_WRITES` | no | `true` registra las herramientas de escritura. Por defecto `false` |
| `MCP_TOOLSETS` | no | Lista separada por comas de grupos a exponer: `core`, `cards`, `loans`, `planning`, `admin`. Por defecto habilita **todos los grupos** (compatibilidad con clientes actuales); para Hermes configurar `MCP_TOOLSETS=core` explícitamente. Un grupo desconocido falla al arrancar |
| `MCP_CONFIRMATION_SECRET` | si hay escrituras | Secreto HMAC (≥16 caracteres) que firma los tokens de confirmación. No se genera uno efímero: falla al arrancar si falta |
| `MCP_CONFIRMATION_TTL_SECONDS` | no | Vigencia del token de confirmación, 30–1800, por defecto 300 |
| `MCP_TOOL_TIMEOUT_SECONDS` | no | Tope por llamada, 1–120, por defecto 30 |
| `MCP_TIMEZONE` | no | Zona IANA para "hoy". Por defecto `America/Mexico_City` |
| `PORT` | no | Puerto del listener privado. Por defecto `8081` |
| `MCP_PUBLIC_ADDR` | no | Dirección `host:port` del listener público OAuth (ej. `:8082`, puerto distinto a `PORT`). Vacío = apagado y se ignoran las 4 variables OAuth siguientes |
| `MCP_PUBLIC_RESOURCE_URL` | si hay listener público | URL pública canónica `https` con ruta exacta `/mcp` (ej. `https://mcp-budg.ejemplo.com/mcp`) |
| `MCP_OAUTH_ISSUER` | si hay listener público | Emisor OAuth `https` de Supabase (ej. `https://<ref>.supabase.co/auth/v1`) |
| `MCP_OAUTH_JWKS_URL` | si hay listener público | URL `https` del JWKS de Supabase (ej. `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json`) |
| `MCP_OAUTH_CLIENT_IDS` | si hay listener público | Lista no vacía, separada por comas, de `client_id` permitidos |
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
  `transferToAccountId`, `fromAccountId`, `creditCardAccountId`) aceptan UUID,
  nombre o últimos 4 dígitos (`last4`, ignorando caracteres no dígito como
  `"*4915"` o `"x4915"`); los de categoría (`categoryId`, y `parentId` en
  `create_category`/`update_category`) aceptan UUID o nombre. Los demás IDs
  (`creditCardStatementId`, `loanId`, `paymentId`, `changeId`) se pasan como
  UUID sin resolución por nombre. La búsqueda ignora acentos, mayúsculas y
  espacios repetidos. Si varias cuentas coinciden de forma exacta y solo una está
  activa, se prefiere la activa; si sigue siendo ambigua o no existe, el
  adaptador devuelve error con las candidatas y `nextActions` concretas.
- **Fechas y formato de resultado:** fechas `YYYY-MM-DD`. Cada resultado es el
  `ToolResult` serializado como JSON en un único bloque de texto:
  `{ status, summary, data, retryable, nextActions }`. `isError` es `true`
  cuando `status` es `error`, y los errores incluyen siempre `nextActions`.
- **Descripciones y `update_*`:** el adaptador expone descripciones cortas en
  español con un ejemplo de argumentos por herramienta. `update_transaction`,
  `update_account` y `update_category` son actualizaciones parciales (PATCH:
  omitir o enviar `null` no cambia el campo). En los `update_*` de reemplazo
  total (`update_budget`, `update_savings_goal`, `update_recurring_transaction`,
  `update_msi_purchase`), todos los campos (incluidos los nulables) permanecen
  en `required`: hay que consultar `list_*` primero y pasar `null` solo para
  dejar el campo vacío.

### Conjuntos de herramientas (`MCP_TOOLSETS`)

`MCP_TOOLSETS` limita qué herramientas aparecen en `tools/list`. Por defecto se
habilitan todos los grupos (`core,cards,loans,planning,admin`) para mantener
compatibilidad con clientes MCP existentes; clientes con modelos pequeños como
Hermes deben fijar `MCP_TOOLSETS=core` explícitamente. Las herramientas fuera de
los grupos activos no se registran.

| Grupo | Herramientas | Estado actual |
| --- | --- | --- |
| `core` | `list_accounts`, `list_categories`, `search_transactions`, `get_financial_summary`, `get_cash_flow_forecast`, `create_transaction`, `update_transaction`, `delete_transaction`, `list_recent_changes`, `undo_change` | Activo |
| `planning` | Presupuestos, metas de ahorro, recurrentes, MSI y rendimientos (`list_*`, `create_*`, `update_*`, `delete_*`, `reconcile_account_yield`) | Activo |
| `cards` | `list_credit_card_statements`, `pay_credit_card` | Activo |
| `loans` | `list_loans`, `get_loan`, `pay_loan_installment`, `add_loan_extra_payment` | Activo |
| `admin` | `create_account`, `update_account`, `reconcile_account_balance`, `create_category`, `update_category` | Activo |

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
| `list_credit_card_statements` | Estados de cuenta confirmados de una tarjeta de crédito: ciclo, vencimiento, saldo, mínimo, pagado, restante y estado |
| `list_loans` | Préstamos del usuario: capital inicial, saldo restante, mensualidad, tasa anual y estado |
| `get_loan` | Detalle de un préstamo con su calendario de pagos y siguiente mensualidad pendiente |
| `list_recent_changes` | Últimos cambios registrados en la bitácora del agente (`mcp` y `app_agent`), con resumen legible y estado de reversión |

La importación de estados de cuenta PDF sigue fuera del alcance de MCP.

### Escritura (solo con `MCP_ENABLE_WRITES=true`, `readOnlyHint: false`)

`create_transaction`, `update_transaction`, `delete_transaction`,
`create_budget`, `update_budget`, `delete_budget`, `create_savings_goal`,
`update_savings_goal`, `delete_savings_goal`, `create_recurring_transaction`,
`update_recurring_transaction`, `delete_recurring_transaction`,
`create_msi_purchase`, `update_msi_purchase`, `delete_msi_purchase`,
`reconcile_account_yield`, `pay_credit_card`, `pay_loan_installment`,
`add_loan_extra_payment`, `create_account`, `update_account`,
`reconcile_account_balance`, `create_category`, `update_category`,
`undo_change`. Las `delete_*` llevan `destructiveHint: true`. Cuentas y
categorías no se borran por herramienta (las cuentas se desactivan con
`update_account` y `isActive=false`).

Cada escritura ejecutada por el agente o por MCP se registra en
`public.agent_change_log` dentro de la misma transacción SQL (`source` es `mcp`
o `app_agent`). `undo_change` revierte cambios de los últimos 30 días siempre
que el recurso conserve exactamente el estado `after` registrado y el cambio no
haya sido deshecho antes; la reversión también queda registrada con `undo_of` y
no puede volver a deshacerse (no existe rehacer automático: si se requiere, se
vuelve a aplicar el cambio). Al recrear un gasto recurrente eliminado cuyo
`nextDate` haya vencido mientras estuvo borrado, se realinea a la primera
ocurrencia `>= hoy` sin generar cargos retroactivos.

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

## Rol de base de datos (`budg_mcp`)

El servidor MCP se conecta con el rol dedicado `budg_mcp` (`LOGIN NOBYPASSRLS`,
`statement_timeout = 15s`, `idle_in_transaction_session_timeout = 15s`,
`search_path = public, pg_catalog`). Comparte las políticas `FORCE RLS` de
`budg_api` (acotadas por `current_setting('app.user_id', true)`), pero tiene
credencial separada, atribución propia en `current_user` y privilegios mínimos
otorgados en las migraciones `00024_budg_mcp_role.sql` y
`00025_budg_mcp_finance_tools_grants.sql`:

| Objeto | Privilegios de `budg_mcp` | Motivo |
| --- | --- | --- |
| `public.accounts` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Lectura, alta (`create_account`), edición (`update_account`), conciliación (`reconcile_account_balance`, saldos/rendimientos) y reversión en `undo_change` de cuentas sin movimientos |
| `public.categories` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Lectura, alta (`create_category`), edición (`update_category`) y reversión en `undo_change` de categorías sin referencias |
| `public.transactions`, `public.budgets`, `public.savings_goals`, `public.msi_purchases`, `public.recurring_transactions` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Herramientas CRUD del agente, `pay_credit_card` y `undo_change` |
| `public.account_balance_entries`, `public.account_yield_reconciliations` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Libro de saldos, conciliación de saldos/rendimientos y `SELECT ... FOR UPDATE` |
| `public.savings_goal_allocations` | `SELECT`, `INSERT`, `DELETE` | Validación en mutaciones de transacciones y reparto/reversión de rendimientos |
| `public.create_idempotency_receipts`, `public.agent_change_log` | `SELECT`, `INSERT`, `UPDATE` | Idempotencia de altas y bitácora/reversión atómica (sin `DELETE`) |
| `public.loans` | `SELECT`, `UPDATE` | `list_loans`, `get_loan` (`FOR UPDATE`), actualización de estado al pagar o revertir mensualidades/aportaciones; sin `INSERT` ni `DELETE` |
| `public.loan_payments` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | `pay_loan_installment`, `add_loan_extra_payment`, regeneración del calendario pendiente y `undo_change` |
| `public.credit_card_statements` | `SELECT`, `UPDATE (updated_at)` | `list_credit_card_statements` y lock `FOR KEY SHARE` en `validateTransactionStatement` para `pay_credit_card` / `update_transaction` / `undo_change`; sin permiso para modificar saldos, fechas ni insertar/borrar |
| `public.rules` | `SELECT` | Guardia de solo lectura al deshacer `create_category` para evitar borrado en cascada de reglas del usuario; sin escritura |
| `public.valid_annual_yield_tiers(jsonb)` | `EXECUTE` | Evaluada por restricciones `CHECK` en `accounts` y `account_yield_reconciliations` |

Sin acceso (`permission denied`): `public.goose_db_version`. Sin escritura en
`public.rules`, sin `INSERT`/`DELETE` en `public.loans`, sin `DELETE` en
`public.agent_change_log`, y sin `INSERT`/`DELETE` ni edición de saldos/fechas
en `public.credit_card_statements`.

### Pasos de producción

1. Aplicar la migración con `goose up` (o mediante el workflow `Migrate
   production` al integrar la PR). Si `budg_mcp` aún no existe, la migración
   `00024` lo crea como `NOLOGIN NOBYPASSRLS` y le otorga los privilegios de
   tablas y funciones, pero **no** otorga `CONNECT` ni `USAGE ON SCHEMA public`.
2. Ejecutar `backend/scripts/bootstrap-runtime-role.sql` **después** de
   `goose up` (o volver a correrlo si ya se ejecutó antes) contra la base de
   producción (usuario `postgres` por conexión directa/sesión), pasando tanto la
   contraseña vigente de `budg_api` como la nueva contraseña segura de
   `budg_mcp`. Este paso promueve `budg_mcp` a `LOGIN NOBYPASSRLS`, fija su
   contraseña, timeouts y `search_path`, y otorga `CONNECT` y
   `USAGE ON SCHEMA public`:

   ```bash
   psql "$MIGRATIONS_DATABASE_URL" \
     -v budg_api_password="$BUDG_API_PASSWORD" \
     -v budg_mcp_password="$BUDG_MCP_PASSWORD" \
     -f backend/scripts/bootstrap-runtime-role.sql
   ```

3. En Coolify, actualizar `DATABASE_URL` del servicio `budg-mcp` para usar el
   usuario `budg_mcp.<project-ref>` con la contraseña configurada y
   `sslmode=verify-full`, y reiniciar el servicio. Si después se rota la
   contraseña, reiniciar el pooler si mantiene credenciales en caché.

## Riesgos conocidos

- Tanto `budg_api` como `budg_mcp` son `NOBYPASSRLS` y todas las tablas aplican
  `FORCE ROW LEVEL SECURITY` acotada por `app.user_id`. Un compromiso del
  servidor casero (donde vive el DSN de `budg_mcp`) permitiría operar sobre las
  tablas otorgadas a `budg_mcp` fijando `app.user_id`, pero sin acceso a
  `goose_db_version` ni a las credenciales de `budg_api`, sin escritura en
  `rules`, sin `INSERT`/`DELETE` en `loans`, sin `DELETE` en `agent_change_log`,
  y sin poder insertar, borrar ni alterar montos/fechas en
  `credit_card_statements`. El acceso se revoca rotando la contraseña o
  aplicando `ALTER ROLE budg_mcp NOLOGIN` sin afectar la API.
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
