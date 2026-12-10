# Tailscale access handoff

This branch adds opt-in Serve authentication to the loopback web server. The setup and trust boundary are described in [Development](../development.md#private-access-over-tailscale). The [iOS API v1 contract](../ios-api-v1.md) reuses Study Goals and chat routes. Rehearsal and navigation use the routes from fork PR #4.

The local JSON allowlist contains exact login strings and is read per request. The gate expects forwarding headers from private HTTPS Serve and preserves direct HTTP access from IPv4 loopback. The existing desktop credential and browser request checks still apply. The streamed document route continues to enforce the shared gate directly for every HTTP method.

The method-and-path allowlist rejects browser pages, static assets and owner-only APIs over Serve. Allowed responses contain only the documented iOS fields. Chat streams carry text deltas and terminal status. Remote failures return fixed messages and omit provider details from the request's diagnostic logs.

The isolated Next.js smoke used the real routes, synthetic Serve headers and a disposable profile. It checked owner-only 403s, Today and chat projections, the idle SSE terminal and a fixed model-configuration failure. Live HTTPS Serve remains to be verified on the owner's devices.

Second security review requested. Review the loopback binding, the HTTPS Serve forwarding assumptions, and complete API coverage including the document route exemption before enabling access.
