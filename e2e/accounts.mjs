import { accountDefinitions } from '../scripts/fixtures/academic.mjs';
export const extra = [
  ['applicant-one', 'STUDENT'],
  ['applicant-two', 'STUDENT'],
  ['offer-holder', 'STUDENT'],
  ['intake-officer', 'INSTITUTION_ADMIN'],
  ['pair', 'PARENT'],
  ['parent-au', 'PARENT'],
  ['coordinator', 'PROGRAM_HEAD'],
  ['designer', 'STUDENT'],
  ['junior', 'STUDENT'],
  ['senior', 'STUDENT'],
  ['neighbor', 'STUDENT'],
  ['unassigned', 'FACULTY'],
  ['family', 'PARENT'],
  ['guardian', 'PARENT'],
  ['unlinked', 'PARENT'],
  ['hod', 'HOD'],
  ['program-head', 'PROGRAM_HEAD'],
  ['org-admin', 'ORG_ADMIN'],
  ['super-admin', 'SUPER_ADMIN'],
].map(([name, role]) => ({ name, role, email: name + '@skillarc-fixtures.invalid' }));
export const accounts = [...accountDefinitions, ...extra];
