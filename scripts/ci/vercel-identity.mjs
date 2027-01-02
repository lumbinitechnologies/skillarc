import { pathToFileURL } from 'node:url';
import { readConfig } from './deployment-policy.mjs';

// Isolated read-only pilot. A team owner must separately approve the trust
// policy. Never print, export or persist an identity token or access token.
export async function checkIdentity(env, config, request = fetch) {
  const repo = 'lumbinitechnologies/skillarc';
  const ref = 'refs/heads/staging';
  if (
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REF !== ref ||
    env.GITHUB_WORKFLOW_REF !== repo + '/.github/workflows/vercel-identity.yml@' + ref ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  )
    return 'context';
  const get = async (url, options) => {
    const r = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw Error('Request failed');
    return r.json();
  };
  let stage = 'issuer';
  try {
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com'))
      return 'context';
    url.searchParams.set('audience', 'https://github.com/lumbinitechnologies');
    const { value } = await get(url, {
      headers: { Authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    });
    if (!value || typeof value !== 'string') return stage;
    stage = 'exchange';
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      client_id: 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp', // published Vercel CLI client ID
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      team_id_or_slug: config.vercelTeamId,
      subject_token: value,
    });
    const token = await get('https://api.vercel.com/login/oauth/token', { method: 'POST', body });
    if (
      !token.access_token ||
      !Number.isFinite(token.expires_in) ||
      token.expires_in <= 0 ||
      token.expires_in > 3600
    )
      return stage;
    stage = 'domain';
    const t = config.staging;
    const domain = await get(
      'https://api.vercel.com/v9/projects/' +
        t.vercelProjectId +
        '/domains/' +
        t.hostname +
        '?teamId=' +
        config.vercelTeamId,
      { headers: { Authorization: 'Bearer ' + token.access_token } },
    );
    return domain.gitBranch === t.gitBranch && domain.name === t.hostname && !domain.redirect
      ? 'ok'
      : 'binding';
  } catch {
    return stage;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkIdentity(process.env, readConfig(process.cwd()));
  console.log('Vercel identity pilot result', result);
  if (result !== 'ok') process.exitCode = 1;
}
