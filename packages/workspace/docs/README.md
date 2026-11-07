# Workspace documentation

Owners: Nguyễn Hoàng Long and Tô Phúc Thành, Team 3.
Own projects, members, tasks, calendars, durable session state, proposal application and history.

The accepted database is **SQLite for the single-backend MVP**. Keep access behind storage ports,
enable WAL and foreign keys, and use short transactions and version checks.
MySQL is a deployment adapter option if concurrent writers or multiple backend instances require it;
migration still needs explicit schema and behavior verification.

Accept the [proposal contract](../../../docs/contracts/PROPOSALS.md).
Validate membership/targets, source revisions, dates, state versions, duplicate IDs and conflicts.
Require explicit acceptance of overlapping schedules. Guard undo against later modifications.

Use [shared state ownership](../../../docs/architecture/STATE.md) rather than duplicating it here.
In the integrated Node/React web MVP, `apps/backend/actions/routes.js` implements human-approved proposal application, owner isolation, `proposalId` idempotency, monotonic version increments, mutation history, and overlapping-event checks over MongoDB (`tasks`, `events`, `meetings`, `media`, `transcript_runs`). The Python `packages/workspace` SQLite adapter and guarded undo engine remain reserved for standalone Python deployment.
