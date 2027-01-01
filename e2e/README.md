# Local website verification

Use Node 24, npm, Docker and a clean checkout without environment files. Run on an isolated machine with free ports 38521, 38523, 38524 and 58520–58522. Docker can publish the Supabase ports on all interfaces. Keep them inaccessible from untrusted networks.

```sh
npm ci
npx playwright install --with-deps chromium --only-shell
node e2e/control.mjs
node e2e/report.mjs --discover
npm run test:website
```

For a smaller fresh run use `npm run test:website -- -g 'STU-01|FAC-03|ATT-01'`. Each invocation uses a random local Supabase project, a temporary copy of the tracked migrations, local Auth admin provisioning and a private storage bucket. The CLI is pinned by the lockfile. No hosted credentials are required. Never run the seed against another database. The runner attempts to stop only its own project and removes its temporary directory after a successful stop. If interrupted, verify the printed temporary directory and project ID before using `npx supabase stop --no-backup --workdir <that-directory>`. Never reset the shared stack.

The runner builds Next for production with the disposable local configuration, then starts it on loopback. Run in a clean checkout because this replaces the local `.next` output. Playwright uses one worker, no retries, new contexts and real password sign-in. The attendance test delays a real request until controls have been checked. No response is fabricated. A separate server on port 38523 runs with the prelaunch gate closed for the existing HTTP smoke, including write refusal. The CPU model smoke, SQL tests and other server checks remain in Database CI.

## Applicant verification and private documents

Run `npm run test:website -- -g 'applicant-|PUB-0|visitor-|admissions-|admission-existing-role|intake-last-seat'` for the public and admissions handoffs. The runner uses an ephemeral server secret and sends the mail SDK only to a loopback capture process on port 38524. It accepts synthetic recipients under `.invalid` and keeps messages in memory for the test run. Use the isolated runner without providing a mail key. Verification codes and signature data must stay out of reports.

New references, verified tracking, consent and file registration depend on the reviewed applicant verification migration. The server requires a random, private `APPLICATION_VERIFICATION_SECRET` of at least 32 bytes and a working mail transport. If configuration is missing, verification fails closed. Never ship the runner’s capture configuration or an example key. Any hosted test needs separate authorization and a synthetic inbox. Confirm expiry, delayed delivery, retries, lock recovery and support procedures with the deployment owner. No staff action can replace the applicant’s decision.

Public applicant files use a private `student-documents` bucket with an opaque application prefix until a student exists. Reviewers request the exact document through the authenticated admissions endpoint. Verify upload limits and the scanner in the [document policy](../docs/student-document-storage-policy.md) before any use with real files. The synthetic tests verify file validation and access control only.

## Evidence

Read `test-results/coverage.md`, `test-results/coverage.json`, the underlying Playwright `test-results/results.json` and `playwright-report/index.html` after a run. Keep reports, Next logs and error contexts private. Run again from a fresh stack for repeatability. Do not run Playwright directly on an existing server. Never post raw diagnostics or session data. The CI workflow publishes no traces or report files.

The [register](../docs/FIXTURE_COVERAGE.md) measures named scenarios. It does not establish completeness, route coverage, line coverage or staging acceptance. Each cross-role journey counts once under its primary role. Registered means a test reference exists. Only execution records count towards executed and passed. A filtered run leaves other tests unexecuted. The boundary subset includes scenarios explicitly tagged in the JSON. The existing server and SQL suites are tracked separately and get no credit in these totals.

For new behavior update `e2e/scenarios.json`, start the test title with its unique ID, and regenerate with `node e2e/report.mjs --write`. Review the route diff and match changes to scenarios before committing. `WEB_DIFF_BASE=origin/staging node e2e/report.mjs` lists changed sources for human review. This signal cannot infer business requirements. Custom workflows within a page, feature flags and shared flows still need role-by-role review.

## Scope and limitations

- The local academic generator uses the run date, two anchored weeks, three organizations and active, empty and withdrawn relationships. Sydney enables multiweek scheduling and placements. The local overlay enables billing, placements, admissions and report cards in India. Navigation visibility and server authorization are distinct checks. Two campuses have separate read-only invoices, upcoming events and opening details. These tests make no payment, application to an employer or external registration. The India parent is linked to the active student. A second parent has no links. A third has two linked children. The independent Languages department has a student in a separate program. Browser-only roles and links are not installed by the hosted generator.
- For a Firefox smoke run use `npx playwright install firefox` and `npm run test:website -- --browser firefox -g 'STU-01|FAC-03|PAR-04|SES-01|PUB-01|visitor-public-site-navigation|student-attendance-calculator|parent-results'`. Use the same signed-in page for direct destinations, including pages created for another role in an independent browser context. Keep failure screenshots private.
- HOD-01 and PH-01 establish campus scope. Use the separate department and program isolation checks for restrictions within a campus, including assignment and revocation. Test each role in a real session. Impersonation cannot establish the underlying database permissions.
- The generated fixtures cover pre-existing graded examples. The classroom overlay adds two sections, faculty, a linked parent, students, submitted files and separate versions for release checks. Keep real payment, email, meeting and AI providers disconnected.
- LEV-01 requires an actual saved advisor decision. It must fail if the database leaves the request pending. Do not grant broader permissions or substitute a service-role write to make it pass.
- Hosted verification requires review and an identified staging deployment, a separately approved synthetic target, repeatable identities, safe cleanup and evidence for each role. This runner is local only.

## Coursework and publication

The [revision checks](revisions.spec.mjs) change an answer while an instructor is reviewing it. Verify that the outdated review is rejected, the original and current files remain available to the assigned instructor and revocation invalidates an outstanding link. The [publication checks](releases.spec.mjs) keep drafts separate from the release seen by students and their families. Reporting uses published marks only. It gives no authority to change a transcript or mandate a retake.

Run the commands below on a host with compatible Playwright libraries. Each invocation creates a fresh project. For additional coverage, omit the filter. Use one browser per run and preserve its report before starting another.

```sh
npx playwright install firefox webkit
for browser in chromium firefox webkit
do
  npm run test:website -- --browser "$browser" -g 'faculty-create-assignment|QZ-01|ASG-01|quiz-private-release|faculty-review-submissions|submission-file-history'
done
```

Management review is still needed for historical records that lack a release event, grade bands and academic sign-off. The [assessment migration](../supabase/migrations/20261230205502_assessment_history.sql) leaves existing grades intact. [SQL tests](../supabase/tests/assessment_history.sql) exercise the new state transitions in a disposable database.

## Interpreting a run

- Review the scenario ID and role first. A failing assertion can indicate a product defect, an environment problem or a test problem. Inspect the private error context and screenshot before classifying it. Start a fresh run after correction. A filtered run leaves all other registered scenarios unexecuted.
- The application build, local Auth and fixture seed must all succeed. If any fail before Playwright starts, there is no new scenario evidence. Check the run timestamp to avoid reading a previous report. An interrupted test is tracked separately from failures and completed executions.
- A browser scenario can cross roles. The primary role gets one count. Boundary counts are a subset of the same rows. A passing subset is insufficient for website acceptance. The inventory does not assert a default authorization decision for unresolved assignments.
- For the focused rate and period tests run `node --import tsx --test --experimental-test-coverage --test-coverage-include='**/period-picker.ts' --test-coverage-include='**/student-rate.ts' src/modules/attendance/period-picker.test.ts src/modules/attendance/student-rate.test.ts`. The percentages describe these modules only.

### Access regression checks

Run `npm run test:website -- -g 'hod-department-only-isolation|organization-admin-placements|organization-admin-events|super-admin-events|LEV-01'` with the isolated setup above. The HOD check also requests a different department through the student API. Organization checks include a persisted drive, event campus selection and denied event writes. Use direct sign-in for each role. An impersonated Super Admin session still carries Super Admin database permissions.

The disposable database CI suite includes [portal_scope.sql](../supabase/tests/portal_scope.sql). It compares two departments, two owned campuses and a different organization, exercises allowed and denied writes, and tests approval, rejection, forged decision fields, finality and advisor reassignment. The authoritative advisor comes from the student's current section. A request's stored advisor ID cannot grant access.

## Resuming quizzes and coding tasks

[Attempt checks](attempts.spec.mjs) cover restoration through all student links, concurrent writers, an interrupted save, partial answers, private code drafts and manual review. The quiz clock starts on the server when the learner opens the questions. A repeated start uses the same closing time. The time limit is ten minutes or the earlier assignment cutoff with the existing one-minute allowance. The browser submits the saved version when time expires. A closed tab cannot run a timer. Reopening before the assignment cutoff can finalize only the frozen answers. No background grading or release is assumed. Management still needs to confirm timing exceptions, accommodations and retakes.

The browser clock test advances only that page. [Database tests](../supabase/tests/course_drafts.sql) separately advance an isolated fixture past its server deadline. The local [simulator](simulation.mjs) accepts only language and line count for a saved code sample. The application never executes code or sends a solution or private test cases to that stub. A successful simulation is a transport check. It never counts as an academic result.

```sh
npm run test:website -- -g 'quiz-recovery|quiz-attempt-isolation|quiz-unanswered-confirmation|quiz-clock-closure|student-coding-submission'
```

## Coursework review

[Management checks](assessment-management.spec.mjs) exercise competing edits, private attachments, an open quiz, current teaching assignments and changes in access during review. Use the same isolated runner and directly signed-in test roles. The task editor sends the version it opened. A conflict requires a fresh read.

The comparison endpoint accepts a submission ID and revision. It does not accept raw answers or arbitrary locations. A reviewer needs an active teaching assignment for the student's section and the organization's `plagiarism` feature. Only other current submissions for this task and section are eligible. The result is a text similarity estimate for a reviewer. It has no effect on marks, publication or discipline. Feedback, identities and unverified files are excluded. Earlier unversioned records are retained without presenting them as current results.

The provisional implementation limits a comparison to 100 responses. It uses up to 16,000 characters of readable text per response. The two character-level distance checks use the first 1,024 characters. Unsupported, unreadable or oversized files require manual review. No permission to send work outside the institution or automatically judge authorship is assumed. In the disposable runner only, the additional `ai_evaluation` feature permits a simulated acknowledgement with just the count of comparisons. An interrupted acknowledgement saves no score. No live model or credentials are needed.

### Billing checks

Run `npm run test:website -- -g 'billing-|BILL-04'` with the local runner.
The synthetic staff use authenticated sessions to record bank transfers.
The simulator accepts whole paise from the loopback fixture only. It does
not use provider credentials, call a remote service or expose an application
callback. The repeated simulated delivery is recorded through an authenticated
test account. Refunds and voids stay in memory for the lifetime of the run.
A refunded invoice with capture history is ineligible for simulated voiding.
No refund or void role is enabled in the application.

The transaction history and bank references are scoped to staff. Families
and students see reconciled amounts for all their plans. If the historical
status, receipts or plan totals disagree, stop further collection on the
plan for manual reconciliation. Do not backfill an assumed payment.

## Placements and practice

Run `npm run test:website -- -g 'placements-|placement company and drive|super-admin-drive-management'`.
The [application handoffs](recruiting.spec.mjs) exercise direct sessions, the [private placement rules](../supabase/tests/private_placements.sql), a campus deadline, disabled boards and the résumé size limit. A student must have a current registration and a verified file to apply. Closing dates use the campus date. The proposed cutoff is the start of that day. A blank date lists the opening without accepting applications. Reviewers explicitly take and release one application. Replacement uploads do not change submitted versions. Withdrawal retains history. Confirm cutoffs, handling assignments, reapplication and retention with management. No recruiter decision is issued.

[Practice checks](career-practice.spec.mjs) run with an inert typed service. Only the task name and exercise number reach the [local substitute](practice-simulator.mjs). Device checks use simulated permissions and media tracks. Real provider access, delivery to an employer, hosted upload limits, scanning and operational data retention are outside this proof. Rehearsal records remain in memory for the current view.

## Campus events and reservations

Run `npm run test:website -- -g 'event-|scoped event details|super-admin-events-and-placements'` against the disposable stack. The [role checks](events.spec.mjs) and [workflow checks](event-workflows.spec.mjs) use the same institutional clock as the board. The latter cover two people competing for one seat, conflicting organizers, an interrupted request after the database commit, mobile keyboard navigation, attendee-only passes, restricted rosters, a second owned campus, invalid clock transitions and the gallery. [Database checks](../supabase/tests/campus_event_reservations.sql) exercise direct access, receipt replay, duplicated historical rows and revocation.

Events have no organization feature switch in the current catalog. Campus membership grants the right to reserve an available place for yourself. A management role alone does not. Booking counts are separate from organizer revisions. A retry returns the original receipt and cannot create a second place. Cancelled events retain registration history, invalidate passes and restore to closed. A department or tag is descriptive. For review, require a future unambiguous campus-local start and confirmed capacity before accepting new reservations. Existing activities without capacity need organizer confirmation. No invitation list, waitlist, automatic attendance entry or external messaging is implied.

Event images in the disposable project use the private `event-images` bucket. The server checks content and converts a single still frame to WebP without location metadata. The board serves active photos through signed-in requests. Removal revokes the link and retains the underlying record for a separate retention decision. Do not infer the sharing status of historical uploads. Hosting requires separate review of storage privacy, earlier contacts and photos, consent, retention, payload limits and the exact migration revision. No bucket is created or reconfigured by the application.

## Administrator directory

Run `npm run test:website -- -g 'organization-admin-|super-admin-organization-|admin-(campus-concurrency|directory|authority|revocation|organization|invitation|profile-revision|module-navigation)|public-invitation-boundary'` to repeat the [directory checks](administration.spec.mjs). The [SQL checks](../supabase/tests/administration_directory.sql) use separate database roles for the same operations.

The fixture organization has two active campus administrators so the checks can compare legitimate access with a separate session. Campus creation and the invitation are separate steps. The local mail substitute rejects the first delivery for a reserved synthetic address. An administrator can resend to that same recipient without adding another membership. Both setup and recovery require the recipient to use a one-time link. No setup URL goes to the operator. The revocation check keeps the recipient signed in and checks a fresh login as well as the original session.

The directory keeps academic time zones unset for new campuses until explicitly configured. Unknown historical creation dates remain unknown. A platform administrator edits the module list, and a directly signed-in organization administrator verifies the resulting menu, feature response and dashboard access after a reload. Permanent retirement, unassigned legacy accounts, transfers, and provider-level signup controls need separate decisions. Do not enable real delivery to run this suite.

### Platform reports and administrative settings

Run `npm run test:website -- -g 'super-admin-(analytics|audit|settings)|platform-(report|audit|settings)'` on the disposable stack. The reports use committed records. The fixtures include unknown creation dates, an inactive administrator, a leap day, two owner scopes, a later change of role and a campus created by another signed-in session. Database tests include 23-hour and 25-hour reporting days.

Current profile totals include inactive accounts. The active administrator count requires current access. Daily changes count newly created records in the selected reporting zone. A missing timestamp contributes to the undated count. Activity presents recorded actions with their identifiers, local time and recorded role where available. A missing status remains unspecified. The audit feed cannot establish whether every attempted action was recorded. Confidential notes belong in the authorized workflow that produced them.

The reversible settings affect only these platform reports. The default zone and time windows are review assumptions. Confirm organizational reporting definitions, retention, permitted audiences and any authorized exports before use. Hosting, outages, plan limits, authentication policy, campus clocks and notification delivery are separate decisions. Recheck any direct consumers of audit history for field compatibility before a hosted migration.

### Read-only role previews

Use `npm run test:website -- -g 'preview-(scope|directory|session|switcher|role-bindings|shortcuts)'` against the disposable project. Sign in directly as the platform administrator. Choose a role and its current organization and campus. Select an active matching account for named roles. Registration, assignments and permissions must always be tested separately using direct sign-in.

The preview uses the ordinary menu definitions and feature flags. The session remains elevated at the database. A separate page keeps other dashboard queries and mutation controls out of the preview. The server binds each opaque selection to its operator and verified Auth sign-in. Role-only organization and institution previews have no personal assistant. A named selection keeps the existing read-only support assistant contract with its own operator and effective user. Direct data access tests must never use this mode.

Fifteen minutes is a provisional duration. A stale or invalid selection must be explicitly exited. A change of role, campus, organization or active status ends the selection even if restored. Review support scope, consent and audit retention before any hosted use. No new personal data, delegation authority or operational database rights are granted.

### Personal account and picture checks

Run `npm run test:website -- -g 'account-|shared-profile-changes|shared-settings-persistence|admin-profile-revision'` against the loopback fixture. The account API uses the current Auth identity and compares a revision for each change. A retry of the same request ID and payload resolves to the current saved result until replaced. A stale editor must load the current record before saving again. A staff correction changes the profile revision. Profile edits never set a role, account status, campus, sign-in method or email. The database test also simulates a failure partway through a profile update.

The existing public avatar rule is recorded in `20261102193000_scope_public_data_api_access.sql`. Only a newly acknowledged image gets a new, random address. The address can be shared. It returns one current WebP rendition without identifying the owner, and no image on the closed prelaunch site. Verify the original and metadata are absent, the address changes on replacement, the previous address no longer returns bytes, removal requires confirmation and profile editing still requires the individual owner. The image is limited to 5 MiB and 24 megapixels on input. Only the first frame is used. All twelve presets are local. No remote image providers, bucket creation, permission changes on storage or migration of older files are required.

The original account applications remain separate from the mobile bearer contract. Verify relative image address rendering in any separately approved native client before release. Only the configured storage origin and the historical uploader's raster naming pattern qualify for legacy display. Legacy file addresses, cached downloads, retention and the continued public picture policy require management review. Do not move or delete those files as part of this exercise.

Fixed presets are rendered to WebP from `src/modules/account/presets.ts` before runtime. The server reads the traced rendition without changing the image optimizer's allowed loaders. The picture tests must run after the normal dashboard loads so an initialized optimizer is part of the verification.
