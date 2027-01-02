// Dependency-free. Never interpolate provider data or exceptions in output.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { productionEnvironmentReady, readConfig, verifyDatabaseBranch } from './deployment-policy.mjs';

const repo = 'lumbinitechnologies/skillarc';
const site = '9de55e27-a988-42fc-83f4-15a69e210ce9';
const team = '6b03112dbb187de31292dc84';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const day = 86400000;
const outcomes = [
  'ok',
  'missing',
  'rejected',
  'denied',
  'config',
  'limited',
  'unknown',
  'due30',
  'due14',
  'due7',
  'due3',
  'due1',
  'expired',
];

export function expiry(value, now = Date.now()) {
  if (!value) return 'ok'; // health only, never a claim about lifetime
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 'unknown';
  if (time <= now) return 'expired';
  const limit = [1, 3, 7, 14, 30].find((days) => time - now <= days * day);
  return limit ? 'due' + limit : 'ok';
}

export async function probe(url, headers, validate, { request = fetch, wait = sleep, now } = {}) {
  if (!Object.values(headers).every(Boolean)) return 'missing';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) });
      const { status, headers: meta } = response;
      const retry = meta.get('retry-after');
      if (status === 401) return 'rejected';
      if (status === 429 || (status === 403 && (retry || meta.get('x-ratelimit-remaining') === '0'))) {
        if (!retry || !/^[0-3]$/.test(retry) || attempt === 2) return 'limited';
        await wait(Number(retry) * 1000);
        continue;
      }
      if (status === 403) return 'denied';
      // A 404 may mask permissions or a renamed resource.
      if (status === 200) {
        if (!validate(await response.json())) return 'config';
        return expiry(meta.get('github-authentication-token-expiration'), now);
      }
      if (status < 500 && status !== 408) return 'unknown';
    } catch {
      /* No raw exception or body on provider or transport errors. */
    }
    if (attempt < 2) await wait(500 * 2 ** attempt);
  }
  return 'unknown';
}

const bearer = (key) => ({ Authorization: key && 'Bearer ' + key });
const worst = (results) =>
  [
    'missing',
    'rejected',
    'denied',
    'config',
    'limited',
    'unknown',
    'expired',
    'due1',
    'due3',
    'due7',
    'due14',
    'due30',
  ].find((x) => results.includes(x)) || 'ok';

export async function inspect(group, env, config, options = {}) {
  const staging = group === 'staging';
  const target = staging ? config.staging : config.production;
  const ref = target.projectRef;
  const right = ref === env.SUPABASE_PROJECT_ID && !config.excludedProjectRefs.includes(ref);
  const checks = {};
  const get = (...args) => probe(...args, options);
  if (group === 'policy' || staging || group === 'production') {
    const api = 'https://api.github.com/repos/' + repo + '/';
    const endpoints = ['main', 'staging'].map((branch) => [
      'branches/' + branch + '/protection',
      (p) =>
        p.enforce_admins?.enabled &&
        p.required_status_checks?.strict &&
        p.required_pull_request_reviews?.require_last_push_approval,
    ]);
    if (!staging)
      endpoints.push(
        ['environments/skillarc-production', productionEnvironmentReady],
        [
          'environments/skillarc-production/deployment-branch-policies?per_page=100',
          (p) =>
            p.total_count === 1 &&
            p.branch_policies?.[0]?.name === 'main' &&
            p.branch_policies[0].type === 'branch',
        ],
      );
    checks.policy = worst(
      await Promise.all(
        endpoints.map(([path, valid]) => get(api + path, bearer(env.GH_POLICY_READ_TOKEN), valid)),
      ),
    );
  }
  if (group === 'candidate' || group === 'production') {
    checks.netlify = await get(
      'https://api.netlify.com/api/v1/sites/' + site,
      bearer(env.NETLIFY_AUTH_TOKEN),
      (p) =>
        p.id === site &&
        p.account_id === team &&
        p.sso_login === true &&
        p.sso_login_context === 'all' &&
        !p.published_deploy &&
        !p.custom_domain &&
        p.domain_aliases?.length === 0 &&
        !p.build_settings?.repo_url,
    );
  }
  if (group !== 'policy') {
    const url = 'https://' + ref + '.supabase.co';
    checks.publishable = right
      ? await get(
          url + '/auth/v1/settings',
          { apikey: env.SUPABASE_PUBLISHABLE_KEY },
          (p) =>
            p.external?.email === true &&
            (staging || (p.disable_signup === true && p.external?.anonymous_users !== true)),
        )
      : 'config';
    if (group !== 'candidate') {
      const manage = 'https://api.supabase.com/v1/projects/';
      const token = bearer(env.SUPABASE_ACCESS_TOKEN);
      checks.management = right
        ? worst(
            await Promise.all([
              get(manage + config.activeParentProjectRef + '/branches', token, (branches) => {
                try {
                  verifyDatabaseBranch(config, staging ? 'staging' : 'production', ref, branches);
                  return true;
                } catch {
                  return false;
                }
              }),
              get(
                manage + ref + '/database/migrations',
                token,
                (rows) =>
                  Array.isArray(rows) &&
                  ((rows.length === 0 && !options.monitor) ||
                    rows.some((row) => row.version === '20261010094633')),
              ),
              ...(!staging
                ? [
                    get(
                      manage + ref + '/config/auth',
                      token,
                      (a) =>
                        a.disable_signup === true &&
                        a.external_anonymous_users_enabled === false &&
                        !a.smtp_host,
                    ),
                  ]
                : []),
            ]),
          )
        : 'config';
    }
    if (staging) {
      const key = env.SUPABASE_SERVICE_ROLE_KEY;
      checks.storage = right
        ? await get(
            url + '/storage/v1/bucket',
            { apikey: key, ...(key?.startsWith('eyJ') ? bearer(key) : {}) },
            (buckets) =>
              Array.isArray(buckets) &&
              ((!options.monitor && !buckets.some((b) => b.id === 'student-documents')) ||
                buckets.some(
                  (b) => b.id === 'student-documents' && b.public === false && b.file_size_limit === 20971520,
                )),
          )
        : 'config';
      const fixture = [
        env.FIXTURE_PASSWORD,
        env.ANDROID_SMOKE_FIXTURE_PASSWORD,
        env.ANDROID_SYDNEY_FIXTURE_PASSWORD,
      ];
      for (const [i, name] of ['fixture', 'android', 'sydney'].entries()) {
        checks[name] = !fixture[i]
          ? 'missing'
          : fixture[i].length < 20 || fixture.indexOf(fixture[i]) !== i
            ? 'config'
            : 'ok';
      }
      const id = target.vercelProjectId;
      checks.vercel =
        env.VERCEL_PROJECT_ID !== id || env.VERCEL_ORG_ID !== config.vercelTeamId
          ? 'config'
          : await get(
              'https://api.vercel.com/v9/projects/' +
                id +
                '/domains/' +
                target.hostname +
                '?teamId=' +
                config.vercelTeamId,
              bearer(env.VERCEL_TOKEN),
              (d) => d.name === target.hostname && d.gitBranch === target.gitBranch && !d.redirect,
            );
    }
  }
  return checks;
}

export function report(checks, monitoring) {
  let failed = false;
  const parts = [];
  for (const [name, result] of Object.entries(checks)) {
    if (!outcomes.includes(result)) throw Error('Invalid probe outcome');
    parts.push(name + '=' + result);
    if (result !== 'ok' && !result.startsWith('due')) {
      // Optional Android accounts stay optional for a website deployment.
      if (!monitoring && ['android', 'sydney'].includes(name) && result === 'missing') continue;
      failed = true;
    }
  }
  return { failed, summary: parts.join(' ') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const group = process.argv[2];
  const monitoring = process.argv[3] === '--monitor';
  if (
    !['policy', 'candidate', 'production', 'staging'].includes(group) ||
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REF !== 'refs/heads/' + (group === 'staging' ? 'staging' : 'main') ||
    (monitoring && group === 'production')
  )
    throw Error('Unexpected delivery context');
  const result = report(
    await inspect(group, env, readConfig(process.cwd()), { monitor: monitoring }),
    monitoring,
  );
  console.log(group + ' ' + result.summary);
  if (monitoring) appendFileSync(env.GITHUB_OUTPUT, 'signal=' + result.summary + '\n');
  if (result.failed) {
    console.error('Check this environment binding and target. See docs/DELIVERY_ACCESS.md before retrying.');
    process.exitCode = 1;
  }
}
