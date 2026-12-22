# Activar el conector de budg en la app de Claude

Guía de activación de `docs/mcp-oauth-spec.md`. Los pasos marcados
**(producción)** solo los ejecuta la persona dueña de budg. Cada paso se puede
revertir.

## 0. Requisitos

Mergeadas en `main`: #112 (Go 1.26.12), #111 (página de consentimiento), #113
(listener público OAuth) y #114 (la API rechaza tokens de Claude).

## 1. Supabase (producción, ≈10 min)

1. **Project Settings → JWT Keys**: la clave activa debe ser asimétrica (ES256
   o RS256). Si es "Legacy HS256", detente: el MCP no podrá validar tokens.
2. **Authentication → URL Configuration → Site URL**: la URL del frontend de
   budg en Vercel.
3. **Authentication → OAuth Server**:
   - Enable.
   - Authorization Path: `/oauth/consent`.
   - Dynamic client registration: **apagado**.
4. **Authentication → OAuth Apps → New app**:
   - Name: `Claude`. Type: Public (sin secreto).
   - Redirect URIs: `https://claude.ai/api/mcp/auth_callback` y
     `https://claude.com/api/mcp/auth_callback`.
   - Anota el **Client ID** (no es secreto).

Comprobación: `https://<site-url>/oauth/consent` debe responder con
`X-Frame-Options: DENY`:

```bash
curl -sI "https://<site-url>/oauth/consent?authorization_id=x" | grep -i x-frame
```

## 2. Túnel (home-server, producción)

El agente de home-server deja un túnel **cerrado** hacia `budg-mcp:8082` con
solo estas rutas: `/mcp`, `/.well-known/oauth-protected-resource` y
`/.well-known/oauth-protected-resource/mcp`. Anota la URL pública, p. ej.
`https://mcp-budg.<dominio>`.

## 3. Coolify, servicio `budg-mcp` (producción)

| Variable | Valor |
| --- | --- |
| `MCP_PUBLIC_ADDR` | `:8082` |
| `MCP_PUBLIC_RESOURCE_URL` | `https://mcp-budg.<dominio>/mcp` (exactamente la URL que escribirás en Claude) |
| `MCP_OAUTH_ISSUER` | `https://<ref>.supabase.co/auth/v1` |
| `MCP_OAUTH_JWKS_URL` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` |
| `MCP_OAUTH_CLIENT_IDS` | el Client ID del paso 1.4 |

Expón el puerto 8082 del contenedor solo hacia el túnel. Redesplegar.

Comprobación desde la red del túnel (o con tu IP permitida):

```bash
curl -s https://mcp-budg.<dominio>/.well-known/oauth-protected-resource/mcp
# {"resource":"https://mcp-budg.<dominio>/mcp","authorization_servers":["https://<ref>.supabase.co/auth/v1"],...}
curl -si -X POST https://mcp-budg.<dominio>/mcp | head -5
# HTTP/2 401 y WWW-Authenticate: Bearer ... resource_metadata="..."
curl -si https://mcp-budg.<dominio>/readyz | head -1
# 404 (no se expone)
```

## 4. Abrir el túnel (Fase 2 de home-server)

Activar las reglas preparadas: permitir los rangos de salida de Anthropic
(<https://platform.claude.com/docs/en/api/ip-addresses>), rate limit en `/mcp`.

## 5. Agregar el conector en Claude

1. claude.ai → **Settings → Connectors → Add custom connector**.
2. URL: `https://mcp-budg.<dominio>/mcp`.
3. Advanced settings → OAuth Client ID: el del paso 1.4 (sin secreto).
4. Connect → te lleva a budg → inicia sesión si hace falta → **Autorizar**.
5. Abre la app de Claude en el celular: el conector aparece en tu cuenta.

## 6. Prueba de humo

1. "¿Cuánto tengo en mis cuentas?" → lee datos reales.
2. "Registra un gasto de 1 peso en efectivo, categoría Otros" → **debe pedir
   tu confirmación** antes de ejecutar.
3. Confirma, revisa la app, y pide "deshaz ese cambio".
4. Con un token de la app (DevTools → sesión de Supabase), una llamada a
   `/mcp` debe dar 403, y una llamada a la API con el token del conector, 401.

## Apagar

- Inmediato: cerrar el túnel (Fase 1 o apagarlo).
- En budg: vaciar `MCP_PUBLIC_ADDR` y redesplegar. Tailscale sigue igual.
- En Supabase: borrar la OAuth App `Claude` revoca el cliente.
- Escrituras: `MCP_ENABLE_WRITES=false`.
