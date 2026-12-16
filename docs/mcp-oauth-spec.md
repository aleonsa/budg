# Conector MCP para la app de Claude (OAuth con Supabase)

Estado: propuesta. Fecha: 2026-12-15.

## Objetivo

Usar `budg-mcp` como conector personalizado en la app de Claude (web, escritorio
y celular). Esos conectores los llama la infraestructura de Anthropic, no el
dispositivo, así que el MCP necesita una URL pública HTTPS y OAuth 2.1 según la
[spec de autorización de MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).

## Decisiones

| Tema | Decisión |
| --- | --- |
| Servidor de autorización | Supabase Auth, OAuth 2.1 Server (beta pública) |
| Registro del cliente | Un cliente **público pre-registrado** "Claude" en Supabase (OAuth Apps). Registro dinámico (DCR) **apagado**: con DCR cualquiera puede registrar clientes |
| Exposición | Listener público aparte (`MCP_PUBLIC_ADDR`, p. ej. `:8082`) que solo acepta OAuth. El túnel apunta ahí. El listener de Tailscale (`:8081`, token fijo) no cambia |
| Usuario | El proceso sigue siendo de un solo usuario: el `sub` del token debe ser `MCP_USER_ID` |
| Escrituras | Mismas reglas que hoy (`MCP_ENABLE_WRITES`, dos pasos, bitácora, deshacer) |

## Validación del token (listener público)

Supabase emite un JWT normal más el claim `client_id`, con `aud=authenticated` y
sin soporte documentado de RFC 8707. Por eso no hay audiencia propia del MCP.
Desviación documentada de la spec MCP: la vinculación al recurso se hace por
cliente.

Un token se acepta solo si:

1. La firma valida contra el JWKS del proyecto (claves asimétricas; el verificador
   de `internal/auth` ya rechaza HS*).
2. `iss` es `https://<ref>.supabase.co/auth/v1` y `aud` es `authenticated`.
3. `client_id` existe y está en `MCP_OAUTH_CLIENT_IDS`. Un token de sesión de la
   app (sin `client_id`) no sirve en el MCP.
4. `sub` es `MCP_USER_ID`. Otro usuario de Supabase recibe 403.
5. No ha expirado (tolerancia de 30 s).

Respuestas: sin token o token inválido → 401 con
`WWW-Authenticate: Bearer resource_metadata="<url PRM>"` (Claude necesita el 401
para iniciar el login). Usuario o cliente no permitido → 403.

Endurecimiento complementario: la API de budg rechaza tokens que traigan
`client_id`. Así un token emitido para Claude no opera la API REST.

## Metadatos (RFC 9728)

El listener público sirve `GET /.well-known/oauth-protected-resource` y
`/.well-known/oauth-protected-resource/mcp`:

```json
{
  "resource": "https://<host público>/mcp",
  "authorization_servers": ["https://<ref>.supabase.co/auth/v1"],
  "bearer_methods_supported": ["header"]
}
```

`resource` debe ser idéntico a la URL que se escribe en Claude.

Implementación con `github.com/modelcontextprotocol/go-sdk/auth`
(`RequireBearerToken`, `ProtectedResourceMetadataHandler`) y el verificador
existente de `internal/auth`. Sin dependencias nuevas.

## Consentimiento (frontend)

Ruta `/oauth/consent` en la app web (el "Authorization Path" de Supabase):

1. Lee `authorization_id`. Sin sesión, manda a login y regresa con el mismo ID.
2. `supabase.auth.oauth.getAuthorizationDetails(id)`: muestra el nombre del
   cliente y qué podrá hacer ("leer y, con tu confirmación, modificar tus
   finanzas").
3. Botones Autorizar / Rechazar → `approveAuthorization` / `denyAuthorization`
   y redirección al `redirect_url` devuelto.

## Variables nuevas (`budg-mcp`)

| Variable | Descripción |
| --- | --- |
| `MCP_PUBLIC_ADDR` | Dirección del listener público. Vacía = apagado (valor por defecto) |
| `MCP_PUBLIC_RESOURCE_URL` | URL pública canónica, p. ej. `https://mcp-budg.ejemplo.com/mcp` |
| `MCP_OAUTH_ISSUER` | `https://<ref>.supabase.co/auth/v1` |
| `MCP_OAUTH_JWKS_URL` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` |
| `MCP_OAUTH_CLIENT_IDS` | IDs de cliente permitidos, separados por coma |

## PRs

1. Backend: listener público OAuth + PRM + pruebas (tokens firmados en prueba con
   JWKS local: válido, expirado, otro `sub`, sin `client_id`, cliente no
   permitido, `iss` incorrecto, HS256).
2. API: rechazar tokens con `client_id`.
3. Frontend: página de consentimiento + pruebas.
4. Docs: guía de activación (Supabase, Coolify, túnel, Claude).

## Riesgos

- El MCP queda en internet. Mitigaciones: solo OAuth en el puerto público, un
  solo cliente y un solo usuario permitidos, WAF con los rangos de salida de
  Anthropic y rate limit en el túnel, kill switch (`MCP_PUBLIC_ADDR` vacío o
  apagar el túnel).
- OAuth Server de Supabase está en beta.
- Quien controle tu sesión de Claude puede operar budg. Las escrituras siguen
  exigiendo confirmación y quedan en la bitácora con deshacer.
