# Activar escrituras por MCP para Hermes

Guía de activación de `docs/mcp-writes-spec.md`. Cada paso se puede revertir.
Los pasos marcados **(producción)** solo los ejecuta la persona dueña de budg.

## 0. Requisitos

PRs mergeadas en este orden (pila lineal):

1. #104: corrección de recurrentes y fechas CDMX (requisito para escribir).
2. #106: bitácora de cambios y deshacer (`agent_change_log`, migración 00023).
3. #107: rol `budg_mcp` (migración 00024).
4. #108: herramientas de tarjetas, préstamos, cuentas y categorías (migración 00025).
5. #105: interfaz para modelo chico (`MCP_TOOLSETS`, nombres y montos en pesos).

## 1. Base de datos (producción)

1. Respaldo o punto de restauración en Supabase.
2. Migraciones:

   ```bash
   GOOSE_DRIVER=postgres \
   GOOSE_DBSTRING="$PROD_ADMIN_DSN" \
   GOOSE_MIGRATION_DIR=./backend/migrations \
   goose -env=none up
   ```

3. Bootstrap del rol `budg_mcp` **después** de `goose up` (la migración lo crea
   sin login). Ver `docs/mcp-server.md`. Genera la contraseña con
   `openssl rand -base64 32` y guárdala solo en Coolify.
4. Comprobación: conectado como `budg_mcp`, `SELECT count(*) FROM
   public.accounts;` debe devolver 0 filas sin `app.user_id` (RLS activo).

Reversión: `goose down` hasta la versión anterior y regresar `DATABASE_URL` al
rol `budg_api`.

## 2. Servicio MCP en Coolify (producción)

| Variable | Valor |
| --- | --- |
| `DATABASE_URL` | DSN de `budg_mcp` con `sslmode=verify-full` |
| `MCP_ENABLE_WRITES` | `true` |
| `MCP_CONFIRMATION_SECRET` | `openssl rand -base64 48` |
| `MCP_CONFIRMATION_TTL_SECONDS` | `300` |
| `MCP_TOOLSETS` | vacío (todos los grupos) para Claude Code |

Redesplegar y comprobar `GET /readyz`.

Reversión inmediata: `MCP_ENABLE_WRITES=false` y redesplegar. Las escrituras
desaparecen de `tools/list`.

## 3. Hermes

Hermes usa un modelo local chico. Dale solo lo que necesita:

- Endpoint: `http://alex-server:8081/mcp` por Tailscale, transporte HTTP
  streamable.
- Encabezado: `Authorization: Bearer <MCP_AUTH_TOKEN>`.
- Si Hermes y Claude Code comparten el servicio, `MCP_TOOLSETS` aplica a ambos.
  Para darle a Hermes solo `core`, levanta una segunda instancia del servicio
  con `MCP_TOOLSETS=core` en otro puerto y su propio `MCP_AUTH_TOKEN`.

### Prompt de sistema sugerido

```text
Eres el asistente de finanzas de Alex y usas el servidor MCP "budg".

Reglas:
1. Las escrituras tienen dos pasos. La primera llamada solo propone y devuelve
   confirmationToken. Muéstrale la propuesta a Alex con monto, cuenta, fecha y
   categoría. Solo si Alex responde "sí" de forma explícita, repite la llamada
   con los MISMOS argumentos más confirmationToken. Nunca confirmes por tu
   cuenta ni reutilices un token de otra propuesta.
2. Montos en pesos como texto: "250.50". Fechas YYYY-MM-DD en hora de CDMX.
3. Cuentas y categorías por nombre o últimos 4 dígitos. Si la herramienta
   responde que hay ambigüedad, pregunta a Alex cuál de las candidatas es.
4. Para editar, primero consulta con list_* y envía todos los campos actuales;
   usa null solo para vaciar un campo a propósito.
5. Si algo salió mal, usa list_recent_changes y propone undo_change.
6. Si una herramienta devuelve error, sigue sus nextActions; no inventes IDs.
```

## 4. Prueba de humo

1. Pedir a Hermes: "registra un gasto de 1 peso en efectivo, categoría Otros".
2. Comprobar que muestra la propuesta y espera tu "sí".
3. Confirmar y ver el movimiento en la app.
4. Pedir: "muestra los últimos cambios" → aparece en `list_recent_changes`.
5. Pedir: "deshaz ese cambio" → propuesta, confirmación, el movimiento
   desaparece y el saldo regresa.
6. Repetir la confirmación del paso 3 con el mismo token: no debe duplicar.

Si el paso 2 falla (Hermes confirma solo), regresa `MCP_ENABLE_WRITES=false`
hasta ajustar el prompt o el modelo.
