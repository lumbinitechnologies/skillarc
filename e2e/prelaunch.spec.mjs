import { test } from '@playwright/test';
import { smokePrelaunch } from '../scripts/ci/prelaunch-smoke.mjs';

test('visitor-closed-prelaunch-onboarding-and-write-refusal closed local instance', async () => {
  await smokePrelaunch('http://127.0.0.1:38523', {}, { email: 'closed@skillarc-fixtures.invalid' });
});
