# Tailscale access handoff

This branch adds opt-in Serve authentication to the loopback web server. The setup and trust boundary are described in [Development](../development.md#private-access-over-tailscale). The [iOS API v1 contract](../ios-api-v1.md) reuses Study Goals and chat routes. Rehearsal and navigation use the routes from fork PR #4.

The local JSON allowlist contains exact login strings and is read per request. The gate expects forwarding headers from private HTTPS Serve and preserves direct HTTP access from IPv4 loopback. The existing desktop credential and browser request checks still apply. The streamed document route continues to enforce the shared gate directly for every HTTP method.

Verification covered 26 targeted tests and an isolated Next 16.4.6 smoke covering API, non-API, and streamed-path matcher behavior with synthetic Serve headers. The smoke used fixture handlers and a disposable profile. Live HTTPS Serve remains to be verified on the owner's Mac once Tailscale is available.

Second security review requested. Review the loopback binding, the HTTPS Serve forwarding assumptions, and complete API coverage including the document route exemption before enabling access.
