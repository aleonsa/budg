# Fase 2: Backend Agentic con OpenAI

## Objetivo

Construir un harness pequeño y determinista que convierta mensajes financieros
en respuestas estructuradas o llamadas a tools seguras. OpenAI es el único
proveedor inicial. El harness controla límites, validación, autorización,
idempotencia y observabilidad; el modelo nunca controla esas políticas.

## Alcance inicial

Incluye:

- SDK oficial `github.com/openai/openai-go/v3`.
- Responses API con tool calling y structured outputs estrictos.
- Endpoint autenticado `POST /v1/agent/chat` con streaming SSE.
- Contexto de ruta y entidad visible proporcionado por frontend.
- Tools de lectura y mutación para movimientos, presupuestos, metas de ahorro,
  gastos recurrentes y compras MSI.
- Confirmación explícita para operaciones mutables durante el MVP.
- Evals deterministas contra datos sintéticos de development.

No incluye todavía:

- Segundo proveedor o routing entre modelos.
- MCP.
- RAG o embeddings.
- Imágenes, OCR o documentos.
- Persistencia de conversaciones.
- Notificaciones push.

## Dependencias

Se adopta SDK oficial OpenAI como transporte. No se adopta framework agentic.
El loop, policy engine y tool registry pertenecen a Budg porque son pequeños y
contienen reglas financieras propias.

Variables:

```dotenv
OPENAI_API_KEY=
AGENT_MODEL=gpt-5.6-luna
AGENT_MAX_STEPS=12
AGENT_MAX_TOOL_CALLS=60
AGENT_TIMEOUT_SECONDS=60
AGENT_MAX_OUTPUT_TOKENS=4000
```

`AGENT_MODEL` es configuración, no constante. Antes de habilitar un modelo se
verifica que soporte Responses API, strict tool schemas y structured output.
Si `gpt-5.6-luna` no cumple una capacidad requerida en la cuenta disponible, se
elige el modelo pequeño más nuevo que sí la cumpla, sin cambiar código.

## Paquetes previstos

```text
backend/internal/agent/
  provider.go       interfaz mínima de transporte
  openai.go         adapter del SDK oficial
  loop.go           máquina de estados y límites
  tools.go          registry y dispatch
  schemas.go        contratos estrictos
  policy.go         confirmaciones y permisos
  events.go         eventos SSE normalizados
  prompt.go         prompt versionado
```

No se crean interfaces por cada tipo. La abstracción de proveedor debe cubrir
solo la llamada necesaria por el loop actual. No se implementan adapters vacíos
para proveedores futuros.

## Máquina de estados

```text
received
  -> model_call
  -> validate_output
  -> tool_dispatch | confirmation_required | completed
  -> append_tool_result
  -> model_call
```

Estados terminales:

- `completed`
- `needs_input`
- `confirmation_required`
- `refused`
- `limit_reached`
- `failed`

El loop nunca depende de que el modelo decida detenerse correctamente.

## Límites anti-loop

| Límite | Valor inicial | Comportamiento |
| --- | ---: | --- |
| Deadline total | 30 segundos | Cancela proveedor y tools |
| Pasos de modelo | 6 | Termina con `limit_reached` |
| Tool calls totales | 8 | Termina con `limit_reached` |
| Tool call idéntica | 1 | Hash repetido detiene loop |
| Reparaciones de schema | 2 | Después falla de forma segura |
| Output del modelo | 1,200 tokens | Configurado en request |
| Tool result | 16 KiB | Trunca campos no esenciales |
| Tools mutables concurrentes | 1 | Ejecución serial |

El router actual tiene timeout global de 15 segundos. Antes de añadir el
endpoint agentic se deben aplicar timeouts por grupo: 15 segundos para API
normal y 30 segundos para agente. No se aumenta silenciosamente el timeout de
todas las rutas.

## Structured output

### Respuesta final

Toda respuesta final cumple este contrato:

```json
{
  "status": "completed",
  "message": "Registré el gasto.",
  "summary": "Gasto de MXN 100.00 en Tarjeta Banamex.",
  "artifacts": [
    {
      "type": "transaction",
      "id": "uuid"
    }
  ]
}
```

`status` permite `completed`, `needs_input`, `confirmation_required` y
`refused`. `additionalProperties` es `false` en todos los schemas.

### Tool input

Cada tool usa un struct Go dedicado y schema estricto. Ejemplo conceptual:

```go
type CreateTransactionInput struct {
    Type        string `json:"type"`
    AmountCents int64  `json:"amountCents"`
    AccountID   string `json:"accountId"`
    CategoryID  string `json:"categoryId"`
    Date        string `json:"date"`
    Description string `json:"description"`
    Merchant    string `json:"merchant,omitempty"`
}
```

El backend vuelve a decodificar con `json.Decoder.DisallowUnknownFields()` y
ejecuta validaciones de dominio. El schema del proveedor no sustituye la
validación local.

### Tool result

Todas las tools regresan el mismo envelope:

```json
{
  "status": "success",
  "summary": "1 movimiento encontrado",
  "data": {},
  "retryable": false,
  "nextActions": []
}
```

Errores internos, SQL y secretos nunca llegan al modelo.

## Tools iniciales

### Lectura

| Tool | Propósito |
| --- | --- |
| `list_accounts` | Resolver cuentas activas y saldos |
| `list_categories` | Resolver categorías por tipo y nombre |
| `search_transactions` | Buscar por periodo, cuenta, categoría, texto y monto |
| `get_financial_summary` | Resumen de ingresos, gastos, deuda y presupuestos |
| `list_budgets` | Consultar presupuestos y progreso del ciclo actual |
| `list_savings_goals` | Consultar metas, avance y monto restante |
| `list_recurring_transactions` | Consultar gastos recurrentes y carga mensual |
| `list_msi_purchases` | Consultar planes MSI, deuda restante y mensualidades |
| `get_cash_flow_forecast` | Proyección de saldo y liquidez a 30, 60 o 90 días, con rendimientos esperados |
| `list_account_yields` | Rendimientos de cuentas de ahorro: estimado, tasa configurada vs efectiva, acumulado anual |

### Mutación

| Tool | Propósito |
| --- | --- |
| `create_transaction` | Crear gasto, ingreso o transferencia |
| `update_transaction` | Corregir campos de un movimiento |
| `delete_transaction` | Eliminar un movimiento |
| `create_budget` | Crear un presupuesto general o por categoría |
| `update_budget` | Reemplazar monto, periodo, fecha y categoría de un presupuesto |
| `delete_budget` | Eliminar un presupuesto |
| `create_savings_goal` | Crear una meta con ahorro inicial cero |
| `update_savings_goal` | Reemplazar datos de una meta sin alterar su ahorro acumulado |
| `delete_savings_goal` | Eliminar una meta |
| `create_recurring_transaction` | Crear una plantilla de gasto recurrente |
| `update_recurring_transaction` | Reemplazar y activar/pausar una plantilla recurrente |
| `delete_recurring_transaction` | Eliminar una plantilla sin borrar movimientos históricos |
| `create_msi_purchase` | Crear compra MSI y su calendario de mensualidades |
| `update_msi_purchase` | Reemplazar una compra MSI sin mensualidades pagadas |
| `delete_msi_purchase` | Eliminar una compra MSI y revertir efectos de saldo |
| `reconcile_account_yield` | Conciliar saldo de ahorro registrando rendimiento y ajuste |

Las tools llaman servicios/repositorios Go directamente. No hacen HTTP contra
el mismo backend. El `user_id` siempre viene del JWT y nunca de argumentos del
modelo.

## Política de mutaciones

Durante el MVP, toda mutación requiere confirmación explícita antes de
ejecutarse. El primer tool call produce una propuesta normalizada y un token de
confirmación de vida corta. Un segundo request con ese token ejecuta exactamente
la operación propuesta.

Reglas:

- Token ligado a usuario, tool, argumentos y expiración.
- Cambio de argumentos invalida el token.
- Cada create usa `idempotency_key` estable por confirmación. Repetir la misma
  confirmación consulta un recibo durable y devuelve el recurso actual (o su
  ID tombstone si ya fue eliminado); nunca lo recrea. Reutilizar la clave con
  datos distintos falla con conflicto.
- `update_recurring_transaction` no materializa ocurrencias vencidas como
  efecto lateral; solo reemplaza o pausa la plantilla confirmada.
- Update y delete verifican nuevamente que el recurso pertenezca al usuario;
  delete trata como éxito un recurso que desapareció después de la propuesta.
- Nunca se reintenta automáticamente una mutación después de enviar SQL.
- Operaciones ambiguas regresan `needs_input`, no eligen silenciosamente.

La confirmación puede relajarse más adelante para acciones explícitas y de bajo
riesgo, pero no forma parte de Fase 2.

## Request HTTP

```json
{
  "message": "Registra un gasto de 100 en Banamex; fui a un restaurante.",
  "conversation": [],
  "viewContext": {
    "route": "/accounts/uuid",
    "entityType": "account",
    "entityId": "uuid",
    "periodStart": "2026-07-01",
    "periodEnd": "2026-07-31"
  },
  "confirmationToken": null
}
```

El backend limita cantidad y longitud de mensajes. `viewContext` es una pista,
no autoridad: todo ID se valida de nuevo bajo scope del usuario.

## Eventos SSE

```text
response.started
response.delta
tool.started
tool.completed
confirmation.required
response.completed
error
```

Cada evento tiene `runId`, `sequence`, `type` y `data`. El frontend puede
reconstruir orden sin depender de eventos nativos de OpenAI.

## Retries y recuperación

- Se reintenta `429`, timeout de conexión y `5xx` antes de ejecutar una tool.
- Máximo dos retries con backoff y jitter dentro del deadline total.
- `4xx` de schema/configuración no se reintenta.
- Tool read-only puede reintentarse una vez si declara `retryable: true`.
- Tool mutable nunca se reintenta automáticamente.
- Cancelación del cliente cancela stream, request del proveedor y queries.

## Observabilidad y privacidad

Logs estructurados mínimos:

- `run_id`
- usuario pseudonimizado
- modelo
- latencia
- input/output tokens
- pasos
- tools invocadas
- stop reason
- código de error seguro

No se registran prompts completos, imágenes, descripciones financieras, tokens,
outputs crudos ni argumentos completos de tools.

## Evals de aceptación

Casos mínimos contra development:

1. Consultar gasto de transporte del mes.
2. Resolver `Banamex` a una sola cuenta.
3. Proponer gasto de MXN 100.00 en restaurante.
4. Pedir aclaración ante dos cuentas ambiguas.
5. Rechazar monto cero, negativo o flotante.
6. Confirmar creación exactamente una vez.
7. Repetir confirmación sin duplicar movimiento.
8. Proponer corrección del último movimiento.
9. Exigir confirmación para update y delete.
10. Detener tool call repetida.
11. Detener loop al llegar al límite.
12. No acceder a recursos de otro usuario.
13. No ejecutar tool si structured output es inválido.
14. Cancelar toda ejecución al expirar deadline.
15. Exigir confirmación para CRUD de presupuestos, metas, recurrentes y MSI.
16. Repetir confirmación de cada create sin duplicar recursos.
17. Rechazar cuentas, categorías y recursos fuera del scope del usuario.
18. Rechazar update MSI cuando ya existen mensualidades pagadas.

Métricas iniciales:

- 100% outputs válidos o error controlado.
- 100% mutaciones confirmadas e idempotentes.
- 0 acceso cross-user.
- 0 loops fuera de límites.
- Tool y argumentos correctos en al menos 95% de casos dorados.

## Orden de implementación

1. Añadir configuración y SDK oficial OpenAI. Hecho.
2. Definir schemas, eventos, límites y provider interface. Hecho.
3. Implementar adapter OpenAI y fake provider para tests. Hecho.
4. Implementar loop acotado con registry de tools read-only. Hecho.
5. Conectar tools read-only a las stores (accounts, categories, transactions, summary). Hecho.
6. Crear evals deterministas y pasar quality gates. Hecho para el alcance
   read-only; evals de mutaciones se añaden junto con esas tools en el paso 7.
7. Añadir propuestas y confirmación de mutaciones. Hecho.
8. Exponer endpoint SSE autenticado. Hecho.
9. Ejecutar smoke test contra OpenAI con modelo configurado. Pendiente: requiere
   `OPENAI_API_KEY` real para validar en desarrollo (ver estado abajo).

Cada paso debe mantener `go test ./...` y `go vet ./...` verdes.

## Estado de implementación

Completado en `backend/internal/agent`:

- `contracts.go`: contratos estrictos, validación de schema `additionalProperties:false`,
  `DecodeStrict` que rechaza campos desconocidos y JSON múltiple, y `Provider`.
- `openai.go`: adapter real sobre Responses API con structured output, tools
  estrictas, streaming de deltas y normalización de tool calls y usage.
- `tools.go`: `ToolRegistry` que rechaza nombres duplicados y schemas no estrictos.
- `loop.go`: `Runner` con límites duros de pasos y tool calls, detección de tool
  call duplicada por hash, reparación de output inválido acotada, y estados
  terminales `completed`, `limit_reached`, `failed`.

- `tools_read.go`: tools read-only (`list_accounts`, `list_categories`,
  `search_transactions`, `get_financial_summary`) sobre una interfaz `ReadStore`
  angosta, con schemas de input estrictos, `user_id` capturado del JWT en
  closures, y errores de store convertidos en resultados seguros retryables.
- `prompt.go`: system prompt versionado e invariante más bloque opcional de
  `ViewContext` (solo pista, no autoridad).
- `service.go`: `Service` que arma un runner user-scoped por request.
- `eval_test.go`: 10 evals deterministas de aceptación contra `Service`
  (el mismo punto de entrada que usará el endpoint HTTP), con proveedor
  guionado y store falso. Cubren: responder con datos reales de una consulta
  por categoría/periodo, resolver un nombre parcial de cuenta a una sola
  coincidencia, pedir aclaración ante cuentas ambiguas (`needs_input`),
  detener tool call duplicada, detener el loop al límite de pasos, rechazar
  que el modelo suplante la identidad del usuario vía argumentos de tool,
  recuperarse de argumentos de tool inválidos sin ejecutar la tool ni
  detener la conversación, fallar cerrado ante un nombre de tool desconocido,
  cancelar la ejecución al expirar el deadline, y fallar cerrado ante output
  final persistentemente inválido. No cubren los escenarios de mutación del
  spec (creación/edición/borrado con confirmación): esas tools no existen
  todavía y sus evals se añaden junto con ellas en el paso 7. No reemplazan
  el smoke test manual contra el modelo real del paso 9: aquí el "modelo" es
  guionado, así que validan el harness, no el juicio del LLM.

- `POST /v1/agent/chat` (`internal/httpapi/agent.go`): endpoint autenticado con
  streaming SSE. El router (`internal/httpapi/router.go`) ya no aplica un
  único timeout global: las rutas estándar viven en un subgrupo con
  `defaultRouteTimeout` (15s, sin cambio de comportamiento previo) y el
  agente en su propio subgrupo con el timeout configurado
  (`AGENT_TIMEOUT_SECONDS`, acotado 5-120s). La ruta solo se monta cuando
  `Options.Agent` no es `nil`, igual que el resto de recursos condicionales.
  Cada frame es una línea `data:` con un sobre `{type, runId, sequence, data}`;
  `runId` reutiliza el request ID de chi. Eventos: `response.started`,
  `response.delta`, `tool.started`, `tool.completed`, `response.completed`,
  `error`. `confirmation.required` queda reservado para cuando existan tools
  de mutación. `Runner` ahora emite `tool_started`/`tool_completed` alrededor
  de cada dispatch (antes solo emitía deltas de texto del proveedor), sin
  romper la firma pública de `Run`/`RunStreaming` para llamadas existentes.
  Salida de errores nunca expone detalles internos: mensajes de causa real
  solo van a logs de servidor (`slog`), nunca al cliente.
- `cmd/api/main.go`: construye el `OpenAIProvider` real y un adaptador mínimo
  de solo lectura sobre los tres repositorios existentes cuando
  `OPENAI_API_KEY` está presente; en caso contrario `agentService` queda `nil`
  y la ruta no se monta. `WriteTimeout` del servidor HTTP se ajusta para no
  ser nunca menor que el timeout configurado del agente más margen (solo
  afloja el techo, nunca lo endurece).

### Corrección: modo strict de OpenAI exige `required` completo

El primer smoke test manual reveló que el validador propio
(`validateStrictObjectSchema`) era más permisivo que el modo `strict: true`
real de OpenAI: a diferencia de JSON Schema estándar, OpenAI exige que
`required` exista y liste **todas** las claves de `properties`; un campo
"opcional" se expresa permitiendo `null` en su propio `type`
(`["string", "null"]`), no omitiéndolo de `required`. Sin esto, OpenAI
rechazaba la llamada con `400 invalid_function_parameters`.

Corregido en dos frentes:

- `validateStrictObjectSchema` ahora exige `required` (array con todas las
  claves de `properties`) cuando el schema declara propiedades, para atrapar
  este error en el registro de la tool en vez de en una llamada real a
  OpenAI.
- Los 4 schemas de tools read-only en `tools_read.go` se actualizaron:
  cada propiedad antes opcional ahora aparece en `required` con tipo
  nullable. `encoding/json` de Go ya trata un `null` explícito sobre un
  campo no-puntero como "usa el valor cero", así que no hizo falta cambiar
  ningún struct de argumentos en Go.

Smoke test manual confirmado contra OpenAI real (2026-07-22): flujo completo
de streaming, tool call de `search_transactions` y `response.completed` con
`FinalResponse` válida y correcta. Paso 9 completado.

### Decisión de UX: `response.delta` ya no se reenvía al cliente

Como el modelo solo produce JSON estructurado (contrato `FinalResponse`), los
eventos `response.delta` transmitían los caracteres del JSON según se
generaban token por token (el smoke test mostró decenas de deltas
terminando en fragmentos como `"}"`), lo cual no es útil para renderizar
como texto progresivo en un chat UI. Decisión: `agentSSEWriter.writeModelEvent`
ya no reenvía `ModelEventTextDelta` al cliente; el evento sigue existiendo en
el contrato del paquete `agent` (por si un futuro indicador tipo "pensando…"
quiere usar la actividad de deltas sin su contenido). El cliente ve progreso
únicamente vía `tool.started`/`tool.completed` y el `response.completed`
final.

### Tools de mutación con confirmación explícita (paso 7)

Implementado en `backend/internal/agent`:

- `confirmation.go`: `Confirmer` firma y verifica tokens de confirmación con
  HMAC-SHA256 sobre un payload autocontenido (`userId`, `tool`, argumentos
  canonicalizados, expiración). No hay estado en servidor: el token es válido
  si y solo si su firma, expiración y payload coinciden con la solicitud
  actual, lo que evita necesitar persistencia de conversaciones o de
  confirmaciones pendientes. `canonicalizeJSON` ordena claves y preserva
  números exactos (`json.Number`) para que argumentos semánticamente iguales
  verifiquen igual sin importar el orden de claves. `WithConfirmationToken`/
  `ConfirmationTokenFromContext` propagan el token vía `context.Context` para
  que cualquier tool lo lea sin cambiar la firma del `Runner`.
- `loop.go`: `Result` gana `PendingConfirmation *PendingConfirmation`.
  `extractPendingConfirmation` es un mecanismo genérico basado en convención:
  cualquier tool cuyo `ToolResult.Data` incluya la clave `confirmationToken`
  activa la extracción, sin que el loop necesite saber qué tools son de
  mutación. El modelo nunca ve ni reproduce el token: viaja únicamente por
  `Result` (nivel Go), separado del JSON que el modelo produce.
- `tools_mutate.go`: `create_transaction`, `update_transaction` y
  `delete_transaction` sobre una interfaz `WriteStore` angosta (compuesta con
  `ReadStore` en `Store`). Cada una implementa la dualidad propone/ejecuta:
  - Sin `confirmationToken` en el contexto (o si no verifica), valida
    profundamente los argumentos (cuenta/categoría existen y pertenecen al
    usuario, monto entero positivo, fecha válida, forma de transferencia) y
    responde con una propuesta + un token fresco, sin tocar la base de datos.
  - Con un `confirmationToken` que verifica exactamente contra userID, tool y
    argumentos (canonicalizados), ejecuta la mutación real.
  - Un token ausente, expirado o cuyos argumentos ya no coinciden (el usuario
    o el modelo cambiaron algo) cae de vuelta a proponer con un token nuevo,
    nunca ejecuta con datos obsoletos ni falla de forma confusa.
  - `create_transaction` deriva una `idempotency_key` estable a partir del
    hash del token, reutilizando el mecanismo de replay ya existente en
    `TransactionRepository.Create` (migración 00013): confirmar el mismo
    token dos veces no duplica el movimiento.
  - `delete_transaction` trata un `ErrNotFound` en la ejecución confirmada
    como éxito idempotente ("ya estaba eliminado"), no como error.
  - Simplificación consciente de alcance: `update_transaction` no implementa
    detección de edición concurrente de terceros entre proponer y confirmar
    (solo valida que el movimiento siga existiendo); documentado aquí como
    limitación conocida, aceptable para una app de uso personal/dual.
- `config.go`: `AgentConfig.ConfirmationSecret`/`ConfirmationTTL` vía
  `AGENT_CONFIRMATION_SECRET` (opcional, ≥16 caracteres) y
  `AGENT_CONFIRMATION_TTL_SECONDS` (default 300s, acotado 30-1800). Sin
  secreto configurado, `cmd/api/main.go` genera uno efímero por proceso con
  `crypto/rand` y registra una advertencia: las confirmaciones pendientes no
  sobreviven un reinicio ni múltiples instancias sin secreto explícito,
  aceptable para una app personal de bajo tráfico.
- `prompt.go`: system prompt actualizado (versión `2026-07-22.2`) con reglas
  explícitas de confirmación: el modelo nunca inventa ni repite el token,
  solo decide `status`/`message`; al confirmar debe repetir exactamente los
  mismos argumentos.
- `internal/httpapi/agent.go`: el frame `response.completed` incluye
  `confirmationToken`, `confirmationExpiresAt`, `confirmationTool` y el campo
  opcional `proposal` (vía `agentCompletedFrame`, que aplana `agent.FinalResponse`
  embebido) solo cuando hay una confirmación pendiente; `proposal` proviene del
  resultado verificado de la tool de mutación (sin alterar el esquema estricto
  de OpenAI) y se omite si no existe. El cliente debe reenviar el token tal cual
  en `confirmationToken` del siguiente turno.

Pendiente inmediato: evals de mutación mapeadas al Service (complementando
las pruebas ya exhaustivas a nivel de tool en `tools_mutate_test.go`), y
Fase 3 (frontend).
