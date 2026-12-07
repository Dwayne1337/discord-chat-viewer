# Persistent CI state

Woodpecker's signed configuration policy assigns this workflow an isolated native
Docker volume on the worker. Sequential command steps share their checkout and
build outputs; each repository, PR/main/branch/tag and toolchain set is separate.
Matrix jobs use a separate helper variant per architecture. Overlapping jobs
serialize on a file lock. Detached services, publishing and clean OCI artifact
checks keep their existing disposable execution environment.

The helper refreshes tracked source and Git metadata, removes checkout credentials,
retains unchanged file timestamps, and preserves dependency stores and ignored
build outputs. Build/test commands still run; build tools decide which outputs
are reusable. Prepared images pin the original runtime version and add Python/Git
and the setup tools needed by these checks. CI_CLEAN_BUILD=true clears the workflow state once per pipeline, preserving
artifacts for later sequential steps; reruns start empty again. A toolchain-image change creates fresh state.

Inactive state has a 14-day TTL, a 24 GiB per-repository soft budget and a 64 GiB
worker-wide soft budget. Active/referenced volumes are protected, so these are
retention budgets rather than hard disk quotas. Eviction causes a cold build.
Infrastructure source: dwayne/server-inventory,
maintenance/2026-12-07/persistent-workspaces/.
