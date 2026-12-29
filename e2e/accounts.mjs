import { accountDefinitions } from '../scripts/fixtures/academic.mjs';
export const extra = [
  ['unassigned', 'FACULTY'],
  ['guardian', 'PARENT'],
  ['unlinked', 'PARENT'],
  ['hod', 'HOD'],
  ['program-head', 'PROGRAM_HEAD'],
  ['org-admin', 'ORG_ADMIN'],
  ['super-admin', 'SUPER_ADMIN'],
].map(([name, role]) => ({ name, role, email: name + '@skillarc-fixtures.invalid' }));
export const accounts = [...accountDefinitions, ...extra];
