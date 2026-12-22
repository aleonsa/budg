# Roadmap del MCP de budg

El avance se sigue en el milestone
[MCP connector for Claude](https://github.com/aleonsa/budg/milestone/1).
Este archivo da el orden y el contexto; el estado de cada tarea vive en su issue.

## Hecho

- Servidor MCP con las herramientas del agente, accesible por red privada (#99).
- Rol de base de datos propio, bitácora de cambios con deshacer y herramientas
  de cuentas, tarjetas y préstamos (#105–#108).

## Conector para las apps de Claude

Especificación: [mcp-oauth-spec.md](mcp-oauth-spec.md). Activación:
[mcp-claude-connector-rollout.md](mcp-claude-connector-rollout.md).

1. Código en `main` y desplegado (#116).
2. OAuth Server y cliente "Claude" en Supabase (#117).
3. `budg-mcp` con el listener público (#118).
4. Ruta del túnel y reglas WAF (#119).
5. Conector en Claude y prueba de humo (#120).

## Después (sin fecha)

- Acceso para otros clientes de IA en la nube: cada uno necesita su cliente
  OAuth y una regla de red.
- Evaluar mover la API de budg fuera de Cloud Run.
