# Synthetic fixture coverage v1

Owner: Keane; #66. This matrix separates implemented fixture data from verified user journeys. The original matrix predates hosted verification. The staging reference below is historical.

| Workflow | Current fixture data | Remaining readiness evidence |
| --- | --- | --- |
| Student/faculty/admin login | supported Auth Admin runner + linked profiles, three organizations | hosted password login, browser roles, Android binding |
| Student academics | courses, formal enrollment, withdrawn/empty cases, static/multiweek schedules/closure, quiz/coding summaries | #55 APIs, explicit known-deadline storage contract, India/DST/date boundaries, long lists |
| Assignment/submission | regular task + graded submission; no-deadline/ambiguous timestamp samples | actual synthetic uploaded file, due-instant/overdue/submitted exclusion, #58 journey |
| Resources/announcements | announcements and intentionally unavailable resource metadata | owned downloadable file + content permissions + #57 journey |
| Attendance/leave | saved attendance and pending leave | write/review/approval and cross-tenant denial journeys |
| Released results | grade column and entry only | verify actual release/publication semantics; no invented published flag |
| Faculty rosters/timetable | faculty-course/section relationships and schedules | roster/scoped timetable and attendance UI journeys |
| Profile/recovery | linked identities and active profiles | environment/session boundary checks; do not repeat unchanged waived auth suite |
| Private student document | The staging fixture step creates the private `student-documents` bucket when missing. CI uploads a generated one-pixel PNG through the staging API and verifies its checksum on later runs. | India campus administrator uploads; the synthetic student downloads; the Australia campus administrator receives 403. The scenario retains one synthetic file and revokes each smoke session. |
| Admissions, placements, payments, meetings, events, assistant, documents, parent and broader admin | not covered by this fixture generator | inventory supported website operations; add synthetic/sandbox fixtures and readiness tests before claiming full website coverage |

The generator now sets explicit `due_at` instants and preserves ambiguous `due_date` samples. The academic API smoke checks both and the Sydney week boundary.

Fixture creation never proves authorization: current #67 security findings remain blockers. Add cross-tenant denied tests using real synthetic student/faculty sessions against each supported route. A linked profile read alone is insufficient. Production must have zero `.invalid` fixture Auth users, fixture-owned IDs and synthetic objects before release. Legacy is excluded from all new fixture operations.

## Website role and workflow coverage for issue #100

Keane owns [website #100](https://github.com/lumbinitechnologies/skillarc/issues/100). Keane took over the wider matrix from Sathvik in the [ownership update](https://github.com/lumbinitechnologies/skillarc/issues/100#issuecomment-8196357612). Preserve Sathvik’s timetable and subject work (#115, #127) and attendance picker (#116, #128, #131) when verifying merged staging.  The [hosted staging run](https://github.com/lumbinitechnologies/skillarc/actions/runs/45039047505) is historical evidence cited by the approved issue. The links to source identify what the checks exercise.

The rows cover the visitor and all eight [website roles](../src/constants/roles.ts). Unit includes mocked and source-level checks. Database refers to SQL tests with their own synthetic records. Hosted API refers to HTTP or Auth checks in the cited staging evidence. Browser refers to interactive website journeys. The rows describe the hosted baseline. The local-only runner adds role identities and a guardian link without changing the staging seed.

| Role or visitor | Synthetic data and evidence by layer | Remaining synthetic checks |
| --- | --- | --- |
| Public visitor / applicant | Public pages, with application inputs needed for an open submission. **Unit:** [prelaunch route policy](../src/lib/prelaunch.test.ts) and [admissions migration assertions](../src/lib/admission-migration.test.ts). **Database:** [admission RPC and conversion guards](../supabase/tests/validation_reconciliation.sql). **Preview HTTP:** [prelaunch smoke](../scripts/ci/prelaunch-smoke.mjs) checks informational pages and closed portal/onboarding endpoints and writes. | Browser-check public navigation and validation on the [application form](../src/app/apply/%5BinstitutionId%5D/page.tsx). In staging, submit a fictional application, confirm status, and review it as an authorized admin. Verify invalid inputs and unauthorized review at the write boundary. Keep closed-prelaunch checks separate. |
| Student | [Staging fixture](../scripts/fixtures/academic.mjs) seeds enrollments, timetable, assignments, submissions, attendance, leave and grade records. **Unit:** [assignment view](../src/lib/student-assignment-view.test.ts) and [academic API handler](../src/modules/mobile/student/academic-handler.test.ts). **Database:** [authorization SQL](../supabase/tests/authorization_readiness.sql) covers submission and storage restrictions. **Hosted API:** [student academic reads and denial](../scripts/ci/academic-smoke.mjs) and [private document download](../scripts/ci/private-file-smoke.mjs). | Browser sign-in, timetable and subject content, announcements and downloadable resources, assignment upload and submission, quiz, attendance and leave, released grades/report card, admissions, billing, placements and events. Add a synthetic resource and assignment file, verify release semantics, and check cross-tenant and out-of-enrollment denial. Verify the linked timetable/subject change on merged staging. |
| Faculty | [Staging fixture](../scripts/fixtures/academic.mjs) seeds faculty, subject, roster and schedule relationships. **Unit:** [period picker action](../src/app/dashboard/faculty/attendance/period-picker-action.test.ts). **Database:** [authorization SQL](../supabase/tests/authorization_readiness.sql) covers assigned writes and denial for assignments, attendance and grade columns. **Hosted Auth/API:** [fixture runner](../scripts/ci/fixtures.mjs) checks password sign-in and linked profiles. | Browser-check assigned subjects, rosters and timetable, publish material or an assignment, review submissions and grades, enter attendance using the picker and review leave where supported. Check denial outside assigned subjects and sections. Verify #115 and #116 on merged staging. |
| Parent | Staging guardian/link absent from the [fixture generator](../scripts/fixtures/academic.mjs). **Unit:** [linked-child authorization model](../src/lib/lms-security-and-isolation.test.ts). **Database:** [parent relationship and assignment access](../supabase/tests/authorization_readiness.sql), including cross-campus denial. | Seed a guardian, linked student and unlinked student. Browser-check linked timetable, attendance, assignments, grades, billing and events. Verify denial for an unlinked student in the same institution and across tenants. |
| Head of Department | Department records exist in the [staging fixture](../scripts/fixtures/academic.mjs). A HOD identity and scoped scenario are missing. **Unit:** [academic staff document restriction](../src/lib/lms-security-and-isolation.test.ts). [HOD routes](../src/app/dashboard/hod) identify the UI surface. | Seed a HOD and two departments with rosters. Verify department-scoped faculty, students, sections and attendance, plus assigned placements/events where exposed. Check direct access and writes outside the department. |
| Program Head | Program records exist in the [staging fixture](../scripts/fixtures/academic.mjs). A Program Head identity and scoped scenario are missing. **Unit:** [academic staff document restriction](../src/lib/lms-security-and-isolation.test.ts). [Program Head routes](../src/app/dashboard/program-head) identify the UI surface. | Seed a Program Head and two programs. Verify scoped courses, students and sections, plus assigned placements/events where exposed. Check direct access and writes outside the program. |
| Institution Admin | [Staging fixture](../scripts/fixtures/academic.mjs) and [sample imports](../public/samples) provide starting records and CSV inputs. **Unit:** [bulk import](../src/lib/bulk-import.test.ts). **Database:** [authorization SQL](../supabase/tests/authorization_readiness.sql). **Hosted Auth/API:** [password/profile checks](../scripts/ci/fixtures.mjs) and [private document upload, student download and other-campus 403](../scripts/ci/private-file-smoke.mjs). | Browser-check setup and roster management, scheduling, imports, parent links, attendance and warnings, admissions review, billing, placement drives and events. Add scoped records for writes and assert denial from another institution. |
| Organization Admin | Staging organization data exists in the [fixture generator](../scripts/fixtures/academic.mjs). An Org Admin identity and multi-institution scenario are missing. **Unit:** [administrative role assertions](../src/lib/lms-security-and-isolation.test.ts). **Database:** [authorization SQL](../supabase/tests/authorization_readiness.sql) and [reconciliation SQL](../supabase/tests/validation_reconciliation.sql) include Org Admin test records and selected privilege checks. | Seed an administrator with two authorized institutions and a separate organization. Browser-check organization administration and scoped placements/events where exposed. Verify cross-organization denial on direct reads and writes. |
| Super Admin | Staging organization/institution records exist in the [fixture generator](../scripts/fixtures/academic.mjs). A Super Admin identity and hosted scenario are missing. **Unit:** [administrative role assertions](../src/lib/lms-security-and-isolation.test.ts). **Database:** [privileged RPC grant checks](../supabase/tests/authorization_readiness.sql). | In an isolated non-production target, seed a synthetic administrator and organizations. Verify organization and institution administration, organization-admin management, analytics, audit logs and permitted settings operations. Check denial for lower roles, including direct privileged requests. |

### Shared workflows and feature exposure

- **Account and session.** All eight signed-in roles need browser checks for sign-in, sign-out, recovery, profile/settings and notification preferences. The [sidebar](../src/components/sidebar.tsx) signs out, [account routes](../src/app/dashboard/account) expose settings, and [recovery](../src/app/auth/forgot-password/page.tsx) and [notification preferences](../src/app/api/account/notifications/route.ts) have separate entry points. Use a mail sink and simulated notification delivery. Verify session invalidation and signed-out denial. Prelaunch closure has its own HTTP evidence.
- **Organization flags.** The [fixture generator](../scripts/fixtures/academic.mjs) gives the Sydney example `multi_week_timetable` and seeds empty feature lists for the other fixture organizations. Check enabled and disabled states for `admissions_workflow` and `billing` (Student/Institution Admin, plus Parent for billing), `report_cards` (Student/Parent), and `intake_cohorts` and `interventions` (Institution Admin). The [sidebar](../src/components/sidebar.tsx) filters these by menu label, and the [feature resolver](../src/lib/organization-features.ts) gives sessions without an organization the full feature list. Check direct-route and write authorization separately. Use sandbox billing.
- **Placements, résumés and events.** Placement pages exist for Student, Faculty, HOD, Program Head, Institution Admin, Org Admin and Super Admin. Parent has Events and no placement page. The [sidebar](../src/components/sidebar.tsx) has a `placements` label filter where placement entries are supplied, and [placement pages](../src/app/dashboard/placements) have separate entry points. Verify direct routes, scoped drive/event management, and eligible participation with the relevant roles. Events have no sidebar feature filter. Use an owned synthetic résumé, verify Student upload/application and repeat-run behavior in the [placement client](../src/components/placements/placements-portal-client.tsx), and test direct denial for other identities at the [private storage endpoint](../src/app/api/storage/%5Bbucket%5D/route.ts). The private student-document smoke covers a different bucket.
- **Meetings.** The [feature catalog](../src/lib/organization-features.ts) lists `video_call`. The [meeting actions](../src/app/actions/meetings.ts) do not check that flag. Exercise Faculty create/end and eligible Student join from subject pages with a simulated room, and check out-of-section denial, inactive rooms and flag-off behavior before claiming the flag blocks access.
- **Assistant and knowledge documents.** The [layout](../src/app/layout.tsx) hides the widget in prelaunch. Check anonymous access through the [public assistant](../src/app/api/assistant/public/route.ts) and role-scoped access through [signed-in chat](../src/app/api/assistant/chat/route.ts) using simulated AI. [Knowledge management](../src/app/api/knowledge/documents/route.ts) requires an allowed [staff role](../src/lib/knowledge/service.ts) and both organization and institution scope. Student and Parent lack upload permission. Document search defaults off through [knowledge configuration](../src/lib/knowledge/config.ts) and [unit checks](../src/lib/assistant/read-service.test.ts) cover the readiness gate. Use a synthetic document and verify permitted upload/index/search and out-of-scope denial with search enabled and disabled.

For the remaining checks, record fixture relationships, flag states and sample files, then verify repeat runs preserve account and record state. Capture the tested revision, staging deployment and passing run or approved manual evidence when those checks are performed. Archive-only and deferred scenarios remain decisions for owner review. No scenarios are proposed for either here.

## Workflow register

Generated from [scenarios](../e2e/scenarios.json). Unexecuted means this source inventory carries no run result. See the [runner](../e2e/README.md) for local evidence.

| ID | Primary role | Expected outcome or open workflow | Fixture | Layer | Local evidence | Status |
|---|---|---|---|---|---|---|
| STU-01 | Student | Open enrolled subject and reject foreign subject | student | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| STU-02 | Student | Five static weekday rooms without second-week entries | student | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| STU-03 | Student | One attended session and pending leave | student | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| STU-04 | Student | Graded practice, quiz listing and course announcement | student | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| STU-05 | Student | No section shows empty syllabus | empty | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| FAC-01 | Faculty | Assigned section and foreign subject refusal | faculty | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| FAC-02 | Faculty | Five static weekday classes and rooms | faculty | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| FAC-03 | Faculty | Scheduled Monday and keyboard selection of extra period | faculty | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| ATT-01 | Faculty | Save extra period, reload notes and confirm student totals | faculty-au + student-au | browser | [e2e/attendance.spec.mjs](../e2e/attendance.spec.mjs) | unexecuted |
| LEV-01 | Student | Reject reversed dates then persist submission and advisor approval | student-au + faculty-au | browser | [e2e/leave.spec.mjs](../e2e/leave.spec.mjs) | unexecuted |
| DOC-01 | Institution Admin | Reject bad type, upload and deny foreign read and write, verify owner bytes | admin + student + admin-au + generated PNG | browser + HTTP | [e2e/document.spec.mjs](../e2e/document.spec.mjs) | unexecuted |
| PUB-01 | Visitor | Mobile keyboard navigation and empty tracker validation | public | browser | [e2e/public.spec.mjs](../e2e/public.spec.mjs) | unexecuted |
| PUB-02 | Visitor | Reject invalid applications, verify tracking, isolate the campus review queue | fictional applicant, student and both admins | browser + HTTP | [e2e/public.spec.mjs](../e2e/public.spec.mjs) | unexecuted |
| API-01 | Student | Academic HTTP contracts across India, Sydney and unconfigured campus including faculty and withdrawal denials | three campuses + withdrawn + faculty | HTTP | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| PAR-01 | Parent | Linked assignment and feedback | guardian + student | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| PAR-02 | Parent | No assignments without guardian link | unlinked | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| HOD-01 | HOD | Home campus students without Sydney student | hod | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| PH-01 | Program Head | Home campus students without Sydney student | program-head | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| ORG-01 | Organization Admin | Home campus without other organization | org-admin | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| SUP-01 | Super Admin | India and Australia organization list | super-admin | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| SES-01 | Student | Sign out and refuse protected revisit | student | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| visitor-public-site-navigation | Visitor | Public site navigation | needs workflow setup | unmapped | — | untested |
| visitor-application-form-and-file-validation | Visitor | Application form and file validation | needs workflow setup | unmapped | — | untested |
| visitor-track-submitted-reference | Visitor | Recover from an unknown reference | unknown reference | browser | [e2e/public.spec.mjs](../e2e/public.spec.mjs) | unexecuted |
| visitor-offer-acceptance | Visitor | Offer acceptance | needs workflow setup | unmapped | — | untested |
| visitor-closed-prelaunch-onboarding-and-write-refusal | Visitor | Closed prelaunch onboarding and write refusal | needs workflow setup | unmapped | — | untested |
| student-dashboard-totals | Student | Dashboard totals | needs workflow setup | unmapped | — | untested |
| student-multiweek-timetable-and-closures-in-browser | Student | Calendar closure messaging in browser | needs workflow setup | unmapped | — | untested |
| student-download-resources | Student | Download resources | needs workflow setup | unmapped | — | untested |
| ASG-01 | Student | Submit file, verify bytes and foreign denial, grade and read feedback | student-au + faculty-au + student + text | browser + HTTP | [e2e/submission.spec.mjs](../e2e/submission.spec.mjs) | unexecuted |
| QZ-01 | Student | Submit one correct and one incorrect answer and verify persisted score | student-au + two synthetic questions | browser | [e2e/quiz.spec.mjs](../e2e/quiz.spec.mjs) | unexecuted |
| student-attendance-calculator | Student | Attendance calculator | needs workflow setup | unmapped | — | untested |
| student-published-results | Student | Published results | needs workflow setup | unmapped | — | untested |
| student-report-card | Student | Report card | needs workflow setup | unmapped | — | untested |
| student-admissions | Student | Admissions | needs workflow setup | unmapped | — | untested |
| student-billing | Student | Billing | needs workflow setup | unmapped | — | blocked |
| student-placements-and-r-sum- | Student | Placements and résumé | needs workflow setup | unmapped | — | untested |
| student-events | Student | Events | needs workflow setup | unmapped | — | untested |
| student-project-groups | Student | Project groups | needs workflow setup | unmapped | — | untested |
| student-task-list | Student | Task list | needs workflow setup | unmapped | — | untested |
| student-withdrawn-browser-access | Student | Withdrawal overrides the old section on the subject list and detail | withdrawn | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| student-coding-submission | Student | Coding submission | needs workflow setup | unmapped | — | untested |
| faculty-roster-withdrawal-semantics | Faculty | Roster withdrawal semantics | needs workflow setup | unmapped | — | untested |
| faculty-publish-material | Faculty | Publish material | needs workflow setup | unmapped | — | untested |
| faculty-create-assignment | Faculty | Create assignment | needs workflow setup | unmapped | — | untested |
| faculty-review-submissions | Faculty | Review a second submission and resubmission | needs workflow setup | unmapped | — | untested |
| faculty-grade-and-release | Faculty | Release policy and gradebook publication | needs workflow setup | unmapped | — | untested |
| faculty-reject-leave | Faculty | Reject leave | needs workflow setup | unmapped | — | untested |
| faculty-attendance-overwrite-conflicts | Faculty | Attendance overwrite conflicts | needs workflow setup | unmapped | — | untested |
| faculty-unassigned-same-campus-denial | Faculty | Same-campus staff without a teaching assignment cannot open the subject | unassigned | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| faculty-events | Faculty | Events | needs workflow setup | unmapped | — | untested |
| faculty-placements | Faculty | Placements | needs workflow setup | unmapped | — | untested |
| faculty-video-classroom | Faculty | Video classroom | needs workflow setup | unmapped | — | blocked |
| parent-switch-linked-children | Parent | Switch linked children | needs workflow setup | unmapped | — | untested |
| PAR-03 | Parent | Linked child has one present session | guardian + student | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| PAR-04 | Parent | Linked child weekly course grid | guardian + student | browser | [e2e/scope.spec.mjs](../e2e/scope.spec.mjs) | unexecuted |
| parent-results | Parent | Results | needs workflow setup | unmapped | — | untested |
| parent-billing | Parent | Billing | needs workflow setup | unmapped | — | blocked |
| parent-events | Parent | Events | needs workflow setup | unmapped | — | untested |
| parent-unrelated-sibling-denial | Parent | Unrelated sibling denial | needs workflow setup | unmapped | — | untested |
| hod-department-only-isolation | HOD | Department-only isolation | needs workflow setup | unmapped | — | untested |
| hod-faculty | HOD | Faculty | needs workflow setup | unmapped | — | untested |
| hod-sections | HOD | Sections | needs workflow setup | unmapped | — | untested |
| HOD-02 | HOD | Select scheduled and extra attendance periods on shared staff screen | hod | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| hod-placements | HOD | Placements | needs workflow setup | unmapped | — | untested |
| hod-events | HOD | Events | needs workflow setup | unmapped | — | untested |
| program-head-program-only-isolation | Program Head | Program-only isolation | needs workflow setup | unmapped | — | untested |
| program-head-courses | Program Head | Courses | needs workflow setup | unmapped | — | untested |
| program-head-sections | Program Head | Sections | needs workflow setup | unmapped | — | untested |
| PH-02 | Program Head | Select scheduled and extra attendance periods on shared staff screen | program-head | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
| program-head-placements | Program Head | Placements | needs workflow setup | unmapped | — | untested |
| program-head-events | Program Head | Events | needs workflow setup | unmapped | — | untested |
| institution-admin-campus-setup | Institution Admin | Campus setup | needs workflow setup | unmapped | — | untested |
| institution-admin-departments-and-programs | Institution Admin | Program setup and department edits | needs workflow setup | unmapped | — | untested |
| institution-admin-faculty-assignments | Institution Admin | Faculty assignments | needs workflow setup | unmapped | — | untested |
| institution-admin-students-and-sections | Institution Admin | Students and sections | needs workflow setup | unmapped | — | untested |
| institution-admin-imports-and-partial-errors | Institution Admin | Imports and partial errors | needs workflow setup | unmapped | — | untested |
| institution-admin-scheduling | Institution Admin | Scheduling | needs workflow setup | unmapped | — | untested |
| institution-admin-parent-links | Institution Admin | Parent links | needs workflow setup | unmapped | — | untested |
| institution-admin-attendance | Institution Admin | Attendance | needs workflow setup | unmapped | — | untested |
| institution-admin-warnings | Institution Admin | Warnings | needs workflow setup | unmapped | — | untested |
| institution-admin-admissions-decision | Institution Admin | Admissions decision | needs workflow setup | unmapped | — | untested |
| institution-admin-intakes | Institution Admin | Intakes | needs workflow setup | unmapped | — | untested |
| institution-admin-billing | Institution Admin | Billing | needs workflow setup | unmapped | — | blocked |
| institution-admin-placement-companies-and-drives | Institution Admin | Placement companies and drives | needs workflow setup | unmapped | — | untested |
| institution-admin-events | Institution Admin | Events | needs workflow setup | unmapped | — | untested |
| organization-admin-cross-institution-management | Organization Admin | Cross-institution management | needs workflow setup | unmapped | — | untested |
| organization-admin-placements | Organization Admin | Placements | needs workflow setup | unmapped | — | untested |
| organization-admin-events | Organization Admin | Events | needs workflow setup | unmapped | — | untested |
| organization-admin-administrator-changes | Organization Admin | Administrator changes | needs workflow setup | unmapped | — | untested |
| super-admin-organization-edits | Super Admin | Organization edits | needs workflow setup | unmapped | — | untested |
| super-admin-institutions | Super Admin | Institutions | needs workflow setup | unmapped | — | untested |
| super-admin-organization-admins | Super Admin | Organization admins | needs workflow setup | unmapped | — | untested |
| super-admin-analytics | Super Admin | Analytics | needs workflow setup | unmapped | — | untested |
| super-admin-audit | Super Admin | Audit | needs workflow setup | unmapped | — | untested |
| super-admin-settings | Super Admin | Settings | needs workflow setup | unmapped | — | untested |
| super-admin-lower-role-denial | Super Admin | Lower-role denial | needs workflow setup | unmapped | — | untested |
| super-admin-events-and-placements | Super Admin | Events and placements | needs workflow setup | unmapped | — | untested |
| shared-profile-changes | Shared | Profile changes | needs workflow setup | unmapped | — | untested |
| shared-settings-persistence | Shared | Settings persistence | needs workflow setup | unmapped | — | untested |
| shared-notifications | Shared | Notifications | needs workflow setup | unmapped | — | untested |
| shared-approved-recovery-boundaries | Shared | Approved recovery boundaries | needs workflow setup | unmapped | — | untested |
| shared-meeting-access | Shared | Meeting access | needs workflow setup | unmapped | — | blocked |
| shared-assistant | Shared | Assistant | needs workflow setup | unmapped | — | blocked |
| shared-knowledge-documents | Shared | Knowledge documents | needs workflow setup | unmapped | — | blocked |
| shared-private-file-expiry | Shared | Private file expiry | needs workflow setup | unmapped | — | untested |
| shared-keyboard-and-screen-reader-review | Shared | Keyboard and screen reader review | needs workflow setup | unmapped | — | manual |
| shared-cross-browser-review | Shared | Cross-browser review | needs workflow setup | unmapped | — | manual |
| SES-02 | Shared | Login unavailable before hydration, recovery link accessible | scripts disabled | browser | [e2e/readiness.spec.mjs](../e2e/readiness.spec.mjs) | unexecuted |
| ADM-01 | Institution Admin | Create a department, reload, deny visibility in other campus | admin and admin-au | browser | [e2e/admin.spec.mjs](../e2e/admin.spec.mjs) | unexecuted |
| STU-06 | Student | Switch Sydney weeks without leaking static slots | student-au + multi_week_timetable | browser | [e2e/academic.spec.mjs](../e2e/academic.spec.mjs) | unexecuted |
