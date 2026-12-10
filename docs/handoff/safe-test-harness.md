# Safe test harness

The app-server smoke scripts share the launcher in
`scripts/lib/owned-smoke-lifetime.mjs`. It validates the resolved data and auth
paths against a dedicated temporary profile before spawning, assigns a free
loopback port, and records the spawned PID in `smoke-server.pid`. Shutdown uses
the owned POSIX process group or the owned Windows child and removes its PID
file when cleanup succeeds.

Run `npm run plugins:setup` and then `node scripts/smoke-study-goals.mjs`.
The HTTP smoke uploads the ACT 301 fixture, confirms its proposed goal, opens
a practice block, and submits a first attempt via a loopback model fixture.
It restarts the server with the same profile and verifies the saved attempt and
chat identity. The quality CI job runs this smoke.
