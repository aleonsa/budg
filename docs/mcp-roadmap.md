# Roadmap del MCP de budg

El avance se sigue en el milestone
[MCP connector for Claude](https://github.com/aleonsa/budg/milestone/1).
Este archivo da el orden y el contexto; el estado de cada tarea vive en su issue.

## Hecho

- Servidor MCP con las herramientas del agente, accesible por red privada (#99).
- Rol de base de datos propio, bitácora de cambios con deshacer y herramientas
  de cuentas, tarjetas y préstamos (#105–#108).

## Conector para las apps de Claude (activo desde 2026-12-22)

Especificación: [mcp-oauth-spec.md](mcp-oauth-spec.md). Activación:
[mcp-claude-connector-rollout.md](mcp-claude-connector-rollout.md).

Publicado en `https://mcp-budg.eigencore.ai/mcp`, con escrituras habilitadas.
Verificado con el conector: lectura, escritura con confirmación y deshacer
(#116–#120).

Pendiente de verificar:

- El conector desde la app del celular.
- En producción, que un token de la app web reciba 403 en el MCP y que un token
  del conector reciba 401 en la API (hoy solo lo cubren pruebas unitarias).

## Después (sin fecha)

- Acceso para otros clientes de IA en la nube: cada uno necesita su cliente
  OAuth y una regla de red.
- Evaluar mover la API de budg fuera de Cloud Run.
