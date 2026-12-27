<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# SkillArc agent instructions

## Issue and handoff

- For delivery work, follow [CONTRIBUTING.md](CONTRIBUTING.md). Read the GitHub issue, latest decisions, linked PRs and applicable contract before editing. Confirm the user outcome, scope, issue owner and acceptance evidence. Check the server author and review requirements before publishing.
- For server/mobile work, link both issues and use the [canonical OpenAPI](contracts/mobile-v1.openapi.yaml) and [synthetic examples](docs/react-native-port/contracts/student-academic-examples.json) to agree on behavior. Surface disagreements about user behavior, ownership or scope to the humans.
- Record confirmed decisions and rationale in the issue and verification in the PR. Link the exact revision and leave the next owner and action.

## Programme checkpoints

For programme work, recover the assigned package, current dependencies and latest handoff through the delivery issue or its owner. Follow current operating rules available through your authorized access. Use public website issues for public-safe contract references and evidence. Keep private programme links and artifacts in private records.

At a meaningful checkpoint, record the package, tested revision, evidence links, verification surface, remaining gates, and named next action on the issue or PR. Bring the Project item up to date and record the checkpoint on the programme when applicable. Treat dated environment notes as historical evidence. Confirm the current target against the delivery configuration and linked deployment evidence before testing.

## Development

- For web UI work, read the [design guidance](.agents/AGENTS.md).
- For database changes and releases, follow [database delivery](docs/DATABASE_DELIVERY.md). Use synthetic data and keep credentials private. Preserve scoped authorization, applied migrations and release approval gates.
- Run `npm run lint`, `npm run typecheck` and `node scripts/ci/server-tests.mjs` for server changes. Use the existing CI checks for database and deployment changes. Fix the underlying problem when checks fail and report unrelated baseline failures with evidence.

## Communication and completion

### Delivery ownership and reporting

Keane (`@keanesc`) owns implementation, testing and verification. Preserve original authorship and branches. Codex handles routine work within approved acceptance criteria. Escalate decisions affecting scope, cost, access, live data, publication or irreversible operations. Any reduction in scope or verification requires explicit approval.

Use one worker by default. A second may handle independent work in a separate worktree only when the allowance permits. The lead coordinates shared files, generated contracts, migrations, physical devices, tracking and staging merges. Stop an unchanged failure after one targeted repair and record the blocker. Continue other eligible work.

Use the private desktop overview for daily updates. GitHub issues, Projects and PRs remain authoritative. Record the evidence cutoff, next action, verification gaps and decisions. Preserve owner notes. When a scheduled update is missed, reconcile once on return. Mark unavailable evidence unknown. Keep private records out of public issues and PRs.

Independent approval remains required under current policy. Never bypass review, CI or release gates. Automation cannot grant human approval.

Every progress update should concisely cover these four points (combine them into natural sentences when helpful):

- **Where are we?** Lead with one plain-language sentence about the agreed outcome.
- **What changed?** Report meaningful progress, not a tool-by-tool activity log.
- **Do you need anything from me?** Give an exact action and why it is needed, or say "Nothing right now."
- **What happens next?** Name the next concrete step and its purpose.

Keep issue numbers, test counts, and implementation details secondary. Include them only when they help the user assess a decision or verify a claim. When review is needed, provide one direct link to the specific review, explain what the user is approving, and state remaining limitations. Keep the final response self-contained.

Distinguish **code written**, **tested locally**, **merged**, and **running on staging**. Never describe a passing subset, draft PR, local simulation, or infrastructure change as a completed release or working hosted environment.

### Continue until the agreed endpoint

Before implementation, identify the user's intended completion point and the evidence or approvals needed to reach it. Preserve that endpoint when splitting work into issues, commits, or PRs. If it is already clear, proceed without asking the user to restate it.

Continue authorized work until that endpoint is reached. Discovering more work, encountering in-scope pre-existing failures, creating follow-up issues, opening a draft PR, or passing targeted tests is not a reason to stop. Fix in-scope failures and keep tracking synchronized. If nothing is needed from the user, a progress update is an update during ongoing work, not a handoff or an invitation to ask for "continue."

End the turn before completion only when the user pauses or redirects the work, or a specific approval, missing decision, access limitation, or external dependency actually prevents further authorized progress. First finish all independent work that can still proceed. For required review, make the changes concrete and reviewable, complete the applicable verification, and then request the exact human action. Preserve independent review and release gates; never bypass them to claim completion.

When blocked, explain plainly what is blocked, why it prevents the next step, what has been completed, and exactly what action would unblock it. Do not imply that work will continue after ending the turn unless an actual background process or scheduled continuation is running. Do not present unfinished work as complete or silently replace implementation with a new plan/backlog.
