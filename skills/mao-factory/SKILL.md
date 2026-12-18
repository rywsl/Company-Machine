---
name: mao-factory
description: Pass high-level goals to an installed factory and check status. Leave business execution to factory roles.
version: 0.1.0
---

# Factory operations

Use the Bun CLI from the authorized repository root. Confirm that the service and the local command use the same `FACTORY_ROOT`. For remote production, use the authenticated management interface or asynchronous API.

External operators relay high-level goals, check status and return decisions that genuinely need human input to the trusted management interface. Do not assign jobs, sign off, authorize objectives or retry external submissions with unknown outcomes on behalf of factory roles.

1. Run `bun run factory status` to check factory status and `bun run factory runtime status` for the container runtime. A trusted administrator handles installation and repair.
2. For a local service with a configured Foreman, use `bun run factory talk send "goal"`. Once queued, retain the message ID and follow the Foreman's receipt in Web chat.
3. Use `bun run factory business run-show SYSTEM RUN` for business runs and `bun run factory job show JOB` for Registry jobs. Use the IDs in actual receipts.
4. If an external submission has an unknown outcome, inspect run events and the target system's receipt first. If uncertainty remains, request human confirmation.
