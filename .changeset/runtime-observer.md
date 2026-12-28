---
'@peretyn/runtime': minor
---

The runtime can be started from another Go program with `server.Run`, which takes an optional `Observe` function. It receives every API-key call with its operation, status code, duration and the number of verdicts returned. Without it, the runtime behaves as before.
