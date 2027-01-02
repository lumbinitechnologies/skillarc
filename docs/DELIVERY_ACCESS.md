# Delivery access checks

Keane maintains the checks. The repository owner controls credentials and release approval. Never send secrets to a pull request, issue, log or chat. Keep private operations and dates out of this repository.

## Trusted checks

After review and promotion, the owner can enable DELIVERY_ACCESS_ENABLED on the public repository. Run Delivery access on main, confirm one main report and its matching staging run, then check daily at 03:17 UTC. Both refs must already contain the reviewed workflow. The main dispatch job has only Actions write to start the fixed staging workflow. It has no repository checkout, provider secrets or variable target. The staging environment remains restricted to staging. The other jobs have contents read and no deployment object. The schedule excludes production, pull requests and private repository execution.

| Scope | Verified | Still requires real release evidence |
|---|---|---|
| Policy | Both protection reads, owner review rule and main-only branch policy | Exact review, complete protections and deployed staging tree |
| Candidate | Private team-only unlinked project and matching closed Auth | Create and bind a draft, visitor denial, fallback, readiness |
| Staging | Protected branches, persistent child and ledger reads, public Auth settings, private bucket read, fixture shape, alias domain scope | Database write, actual login and profile, deploy and assign alias |
| Production | Only in an authorized job after human review. Same policy and candidate reads plus branch, ledger and Auth configuration | Recompute digest, exact dry run, approved migration and postchecks |

The monitor never authorizes a release. The normal deployment does its own fresh checks. It allows missing bootstrap resources that existing approved provisioning handles. Preview and coordinated release switches retain their existing behavior. The candidate check assumes an unpublished private project. Revisit this before a separate public switch.

## If a check fails

- Missing means inspect the exact [environment](https://github.com/lumbinitechnologies/skillarc/settings/environments) and its allowed branch. Similarly named bindings are independent.
- Rejected means verify expiry or revocation with the provider. Denied means check minimum permissions, team membership and resource access. A masked missing resource, network error or rate limit is inconclusive. Check provider status and wait for reset before rotating.
- Config means check the approved ref, domain, access controls and provider response shape. Keep protections intact. Verify the replacement in the same environment before retiring anything. For protected checks use only an approved release.
- Due warnings use the GitHub expiration header when present. An OK response establishes access only. Track dates and review evidence privately. Reconcile missed public schedules after 36 hours. GitHub can suspend scheduled runs after [60 days of inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
- Turn off DELIVERY_ACCESS_ENABLED to pause probes. Revert a broken integration through a reviewed change. Never disable the independent review or migration gates.

## Optional identity trial

The Vercel pilot is disabled. It requires separate owner approval of the [Vercel team policy](https://vercel.com/docs/cli/oidc), the GitHub issuance permission and the VERCEL_OIDC_PROBE_ENABLED variable. Limit trust to GitHub Actions, audience https://github.com/lumbinitechnologies, this repository, refs/heads/staging, workflow .github/workflows/vercel-identity.yml on that ref, staging environment and workflow_dispatch. Select only the existing project and read-only domain inspection scopes. Inspect implicit scopes before granting. Reject a broader trust policy. Use a ten-minute token. Dispatch on staging only. The pilot requests a new token for each execution, checks the domain and discards the token. It has no deploy step and never uses the staging PAT. A successful pilot does not establish permission for pull, build, deploy, alias or rollback. Preserve the current deployment credential pending separate end-to-end verification and retirement approval.
