import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { accountOffEnvironment, domainBuildEnvironment, sourceTestEnvironment, sourceBuildCommands, assertAccountOff, selectSha, patchDocument, migrationPage, prepareDomain, verifyDist, REVIEWED_SHA, OLD_EMAIL, NEW_EMAIL, OLD_ORIGIN, ORIGIN } from './prepare-domain.mjs';
import { canonicalAccountEvidence, parseCanonicalAccountInput, selectDomainAccountInput } from './canonical-account-config.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const files = ['legal/privacy.html', 'legal/terms.html', 'legal/device-integrations.html', 'support.html'];
const contact = '<a href="mailto:' + OLD_EMAIL + '">' + OLD_EMAIL + '</a>';
const fixture = {
  'index.html': '<html><meta property="og:url" content="' + OLD_ORIGIN + '" /><link rel="canonical" href="' + OLD_ORIGIN + '" /><div id="root"></div><script src="./assets/main.js"></script></html>',
  'legal/privacy.html': '<p>기타 개인정보처리방침 본문 그대로</p>' + contact,
  'legal/terms.html': '<p>기타 이용약관 본문 그대로</p>' + contact,
  'legal/device-integrations.html': contact + '\n    <h2>받으려는 정보</h2>\n<p>기타 수집·삭제 내용 그대로</p>',
  'legal/open-source.html': '<p>오픈소스 고지 본문 그대로</p>' + contact,
  'support.html': '<header><h1>도움말과 기기 연동</h1><p class="legal-date">2026년 12월 23일 기준</p></header>\n    <nav class="legal-nav" aria-label="도움말 바로가기"><a href="#garmin">가민</a></nav>\n    <h2 id="garmin">가민에 있는 운동이 안 보여요</h2><p>기기 종류와 문제가 생긴 시각을 알려 주세요.</p>' + contact,
};

async function withDist(callback) {
  const dist = await mkdtemp(join(project, '.test-dist-'));
  try {
    await mkdir(join(dist, 'legal'));
    await mkdir(join(dist, 'assets'));
    for (const [name, text] of Object.entries(fixture)) await writeFile(join(dist, name), text);
    await writeFile(join(dist, 'assets/main.js'), 'console.log("same-app");');
    await callback(dist);
  } finally { await rm(dist, { recursive: true, force: true }); }
}

test('latest main default, exact full SHA only, no stale/branch SHA', () => {
  assert.equal(selectSha('', REVIEWED_SHA), REVIEWED_SHA);
  assert.equal(selectSha(REVIEWED_SHA, REVIEWED_SHA), REVIEWED_SHA);
  for (const value of ['main', '0eb26e4', '; echo wrong', 'a'.repeat(40)]) assert.throws(() => selectSha(value, REVIEWED_SHA));
  assert.throws(() => selectSha({}, REVIEWED_SHA));
});

test('OFF environment strips credentials and inherited VITE values; dev dependencies remain installable', () => {
  const env = accountOffEnvironment({ PATH: '/safe/bin', GITHUB_TOKEN: 'fixture-only', VITE_ACCOUNT_PUBLIC_ENABLED: 'true', VITE_UNREVIEWED_KEY: 'fixture-only', NODE_ENV: 'production' });
  assertAccountOff(env);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.VITE_UNREVIEWED_KEY, undefined);
  assert.equal(env.NODE_ENV, undefined);
  assert.equal(env.VITE_SUPABASE_ANON_KEY, '');
  assert.equal(env.VITE_KILL_SHARING, 'true');
  assert.equal(env.VITE_FEATURE_ACCOUNT_JOURNAL, 'false');
  assert.throws(() => assertAccountOff({ ...env, VITE_GOOGLE_AUTH_ENABLED: 'true' }));
});

test('lounge and minigame remote progress stay OFF; unreviewed VITE settings fail closed', () => {
  const env = accountOffEnvironment({ VITE_LOUNGE_PUBLIC_ENABLED: 'true', VITE_LOUNGE_REALTIME_URL: 'https://fixture.invalid', VITE_LOUNGE_PAGE_URL: 'https://fixture.invalid' });
  assert.equal(env.VITE_LOUNGE_PUBLIC_ENABLED, 'false');
  assert.equal(env.VITE_LOUNGE_REALTIME_URL, '');
  assert.equal(env.VITE_LOUNGE_PAGE_URL, '');
  assert.equal(env.VITE_KILL_MINIGAME_PROGRESS, 'true');
  assertAccountOff(env);
  assert.throws(() => assertAccountOff({ ...env, VITE_LOUNGE_PUBLIC_ENABLED: 'true' }));
  assert.throws(() => assertAccountOff({ ...env, VITE_UNREVIEWED_NETWORK_ENABLED: 'true' }), /Unreviewed VITE setting/);
});

test('friend arena is explicitly OFF, discards inherited URLs and requires the exact empty string', () => {
  const base = { VITE_FRIEND_ARENA_URL: 'wss://arena.example.invalid' };
  const env = accountOffEnvironment(base);
  assert.equal(base.VITE_FRIEND_ARENA_URL, 'wss://arena.example.invalid');
  assert.ok(Object.hasOwn(env, 'VITE_FRIEND_ARENA_URL'));
  assert.equal(env.VITE_FRIEND_ARENA_URL, '');
  assertAccountOff(env);
  for (const value of [base.VITE_FRIEND_ARENA_URL, ' ', undefined, null, false]) {
    assert.throws(() => assertAccountOff({ ...env, VITE_FRIEND_ARENA_URL: value }), /Account-OFF contract mismatch: VITE_FRIEND_ARENA_URL/);
  }
});

test('source tests isolate feature fixtures while stripping credentials; production OFF remains unchanged', async () => {
  const production = accountOffEnvironment({ PATH: '/safe/bin', GITHUB_TOKEN: 'fixture-only', VITE_ACCOUNT_PUBLIC_ENABLED: 'true' });
  const before = JSON.stringify(production);
  const env = sourceTestEnvironment({ ...production, GITHUB_TOKEN: 'fixture-only', VITE_UNREVIEWED_KEY: 'fixture-only', VITE_FRIEND_ARENA_URL: 'wss://arena.example.invalid' });
  assert.equal(env.PATH, '/safe/bin');
  assert.equal(env.CI, 'true');
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.ok(Object.keys(env).every(key => !key.startsWith('VITE_')));
  assert.equal(JSON.stringify(production), before);
  assertAccountOff(production);
  const script = await readFile(join(project, 'scripts/prepare-domain.mjs'), 'utf8');
  assert.match(script, /args\[0\] === 'test' \? sourceTestEnvironment\(process\.env\) : env/);
  assert.match(script, /args\[0\] !== 'test'\) assertBuildEnvironment\(commandEnv, accountInput\)/);
  assert.match(script, /env: commandEnv, stdio: 'inherit'/);
});

function canonicalInput() {
  return { canonicalOrigin: 'https://trainoracle.io', gatewayOrigin: 'https://gateway.example.test', environment: {
    VITE_SUPABASE_URL: 'https://existing.example.test', VITE_SUPABASE_ANON_KEY: `sb_publishable_${'x'.repeat(24)}`,
    VITE_ACCOUNT_PUBLIC_ENABLED: 'true', VITE_KILL_ACCOUNT: 'false',
    VITE_FEATURE_ACCOUNT_JOURNAL: 'true', VITE_KILL_ACCOUNT_JOURNAL: 'false',
    VITE_FEATURE_GARMIN_INTEGRATION: 'true', VITE_KILL_GARMIN_INTEGRATION: 'false',
    VITE_ACCOUNT_JOURNAL_GATEWAY_URL: 'https://gateway.example.test/api/account-journal',
    VITE_GARMIN_INTEGRATION_URL: 'https://gateway.example.test/api/garmin-integration',
    VITE_GARMIN_AUTHORIZATION_ORIGIN: 'https://connect.garmin.com',
    VITE_PRIVACY_POLICY_URL: 'https://trainoracle.io/legal/privacy.html', VITE_PRIVACY_POLICY_VERSION: '2026-11-04',
    VITE_TERMS_OF_SERVICE_URL: 'https://trainoracle.io/legal/terms.html', VITE_TERMS_OF_SERVICE_VERSION: '2026-11-04',
    VITE_ACCOUNT_STORAGE_PRIVACY_RELEASE_APPROVED: 'true', VITE_ACCOUNT_STORAGE_PRIVACY_MIGRATION: '0058_storage_withdrawal_erasure',
    VITE_GOOGLE_AUTH_ENABLED: 'true', VITE_KILL_GOOGLE_AUTH: 'false',
  } };
}

test('COROS preview only uses explicit public switches and rejects server settings', () => {
  const input = canonicalInput();
  const inherited = { VITE_FEATURE_COROS_MCP: 'true', VITE_KILL_COROS_MCP: 'false' };
  assert.notEqual(domainBuildEnvironment(inherited, null).VITE_FEATURE_COROS_MCP, 'true');
  assert.notEqual(domainBuildEnvironment(inherited, input).VITE_FEATURE_COROS_MCP, 'true');
  input.environment.VITE_FEATURE_COROS_MCP = 'true';
  assert.throws(() => domainBuildEnvironment({}, input), /CANONICAL_COROS_SWITCH_REQUIRED/);
  for (const kill of ['true', 'false']) {
    input.environment.VITE_KILL_COROS_MCP = kill;
    const out = domainBuildEnvironment({}, input);
    assert.equal(out.VITE_FEATURE_COROS_MCP, 'true');
    assert.equal(out.VITE_KILL_COROS_MCP, kill);
    assert.equal(out.VITE_FEATURE_GARMIN_INTEGRATION, 'true');
  }
  for (const [name, value] of [['VITE_FEATURE_COROS_MCP', '1'], ['VITE_KILL_COROS_MCP', 'no'],
    ['COROS_MCP_STORE_KEY_BASE64', 'fixture'], ['VITE_COROS_MCP_STORE_KEY_BASE64', 'fixture'],
    ['VITE_COROS_MCP_URL', 'https://other.example.test']]) {
    const environment = { ...input.environment, [name]: value };
    assert.throws(() => domainBuildEnvironment({}, { ...input, environment }), /SETTING_REJECTED/);
  }
});

test('canonical account mode is explicit, repository-bound and strips unrelated runner settings', () => {
  const input = canonicalInput();
  const settings = { DOMAIN_ACCOUNT_MODE: 'canonical', DOMAIN_ACCOUNT_CONFIG_JSON: JSON.stringify(input),
    GITHUB_REPOSITORY: 'hojune0330/TRAINORACLE-DOMAIN', GITHUB_REF: 'refs/heads/main' };
  assert.deepEqual(selectDomainAccountInput(settings), input);
  assert.equal(selectDomainAccountInput({ ...settings, DOMAIN_ACCOUNT_MODE: 'off' }), null);
  assert.equal(selectDomainAccountInput({ DOMAIN_ACCOUNT_CONFIG_JSON: 'ignored' }), null);
  for (const patch of [{ GITHUB_REPOSITORY: 'hojune0330/TRAINORACLE' }, { GITHUB_REF: 'refs/heads/gh-pages' },
    { DOMAIN_ACCOUNT_MODE: 'on' }, { DOMAIN_ACCOUNT_CONFIG_JSON: 'not JSON' }]) {
    assert.throws(() => selectDomainAccountInput({ ...settings, ...patch }), /CANONICAL_ACCOUNT_/);
  }
  const env = domainBuildEnvironment({ PATH: '/safe/bin', VITE_FEATURE_SHARING: 'true', VITE_UNREVIEWED_KEY: 'bad', GITHUB_TOKEN: 'bad' }, input);
  assert.equal(env.PATH, '/safe/bin'); assert.equal(env.GITHUB_TOKEN, undefined); assert.equal(env.VITE_UNREVIEWED_KEY, undefined);
  assert.equal(env.VITE_ACCOUNT_PUBLIC_ENABLED, 'true'); assert.equal(env.VITE_FEATURE_GARMIN_INTEGRATION, 'true');
  for (const key of ['VITE_FEATURE_SHARING', 'VITE_FEATURE_SYNC', 'VITE_FEATURE_SELF_HOSTED_COACHING', 'VITE_EMAIL_AUTH_ENABLED']) assert.equal(env[key], 'false');
  assert.equal(env.VITE_KILL_SHARING, 'true');
  assert.throws(() => parseCanonicalAccountInput(' '.repeat(16_385)), /CONFIG_INVALID/);
  const proof = canonicalAccountEvidence(env);
  assert.match(proof.configurationSha256, /^[a-f0-9]{64}$/u);
  assert.equal(JSON.stringify(proof).includes(env.VITE_SUPABASE_ANON_KEY), false);
});

test('password release requires explicit operations evidence and cannot leak into OFF builds', () => {
  const requested = { VITE_PASSWORD_AUTH_ENABLED: 'true', VITE_KILL_PASSWORD_AUTH: 'false', VITE_PASSWORD_AUTH_OPERATIONS_APPROVED: 'true' };
  const off = accountOffEnvironment(requested);
  assert.equal(off.VITE_PASSWORD_AUTH_ENABLED, 'false');
  assert.equal(off.VITE_KILL_PASSWORD_AUTH, 'true');
  assert.equal(off.VITE_PASSWORD_AUTH_OPERATIONS_APPROVED, 'false');
  assertAccountOff(off);
  const input = canonicalInput();
  Object.assign(input.environment, requested);
  assert.equal(domainBuildEnvironment({}, input).VITE_PASSWORD_AUTH_ENABLED, 'true');
  for (const approval of [undefined, 'false']) {
    const withoutEvidence = structuredClone(input);
    if (approval === undefined) delete withoutEvidence.environment.VITE_PASSWORD_AUTH_OPERATIONS_APPROVED;
    else withoutEvidence.environment.VITE_PASSWORD_AUTH_OPERATIONS_APPROVED = approval;
    assert.throws(() => domainBuildEnvironment({}, withoutEvidence), /CANONICAL_ACCOUNT_AUTH_OPERATIONS_REQUIRED/);
  }
  input.environment.VITE_KILL_PASSWORD_AUTH = 'true';
  assert.throws(() => domainBuildEnvironment({}, input), /CANONICAL_ACCOUNT_AUTH_REQUIRED/);
});

test('repository dispatch retains configured canonical accounts while explicit off and invalid configuration stay safe', () => {
  const input = canonicalInput();
  const settings = { DOMAIN_ACCOUNT_MODE: '', DOMAIN_ACCOUNT_CONFIG_JSON: JSON.stringify(input),
    GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_REPOSITORY: 'hojune0330/TRAINORACLE-DOMAIN', GITHUB_REF: 'refs/heads/main' };
  assert.deepEqual(selectDomainAccountInput(settings), input);
  assert.equal(domainBuildEnvironment({}, selectDomainAccountInput(settings)).VITE_ACCOUNT_PUBLIC_ENABLED, 'true');
  assert.equal(selectDomainAccountInput({ ...settings, DOMAIN_ACCOUNT_MODE: 'off' }), null);
  assert.equal(selectDomainAccountInput({ ...settings, DOMAIN_ACCOUNT_MODE: 'off', GITHUB_EVENT_NAME: 'workflow_dispatch' }), null);
  for (const missing of ['', ' ', undefined]) {
    assert.equal(selectDomainAccountInput({ ...settings, DOMAIN_ACCOUNT_CONFIG_JSON: missing }), null);
  }
  assert.equal(selectDomainAccountInput({ ...settings, GITHUB_EVENT_NAME: 'workflow_dispatch' }), null);
  for (const change of [{ DOMAIN_ACCOUNT_CONFIG_JSON: 'invalid JSON' }, { GITHUB_REPOSITORY: 'hojune0330/TRAINORACLE' }, { GITHUB_REF: 'refs/heads/other' }]) {
    assert.throws(() => selectDomainAccountInput({ ...settings, ...change }), /CANONICAL_ACCOUNT_/);
  }
  assert.throws(() => domainBuildEnvironment({}, selectDomainAccountInput({ ...settings, DOMAIN_ACCOUNT_CONFIG_JSON: '{}' })), /CANONICAL_ACCOUNT_CONFIG_INVALID/);
});

test('canonical account can use its exact Supabase project without replacing journal storage', () => {
  const input = canonicalInput();
  input.gatewayOrigin = input.environment.VITE_SUPABASE_URL;
  input.environment.VITE_ACCOUNT_JOURNAL_GATEWAY_URL = '';
  input.environment.VITE_GARMIN_INTEGRATION_URL = `${input.gatewayOrigin}/functions/v1/garmin-integration`;
  const env = domainBuildEnvironment({}, input);
  assert.equal(env.VITE_ACCOUNT_JOURNAL_GATEWAY_URL, '');
  assert.equal(env.VITE_SUPABASE_URL, input.environment.VITE_SUPABASE_URL);
  assert.equal(env.VITE_GARMIN_INTEGRATION_URL, `${input.gatewayOrigin}/functions/v1/garmin-integration`);
  assert.equal(env.VITE_FEATURE_SELF_HOSTED_COACHING, 'false');
  for (const change of [
    value => { value.gatewayOrigin = 'https://other.example.test'; },
    value => { value.environment.VITE_GARMIN_INTEGRATION_URL = 'https://other.example.test/functions/v1/garmin-integration'; },
    value => { value.environment.VITE_GARMIN_INTEGRATION_URL += '/'; },
    value => { value.environment.VITE_GARMIN_INTEGRATION_URL += '?redirect=x'; },
    value => { value.environment.VITE_GARMIN_INTEGRATION_URL = `${value.gatewayOrigin}/functions/v1/account-journal`; },
    value => { value.environment.VITE_ACCOUNT_JOURNAL_GATEWAY_URL = `${value.gatewayOrigin}/api/account-journal`; },
    value => { delete value.environment.VITE_ACCOUNT_JOURNAL_GATEWAY_URL; },
  ]) {
    const altered = structuredClone(input); change(altered);
    assert.throws(() => domainBuildEnvironment({}, altered), /CANONICAL_ACCOUNT_ENDPOINT_INVALID/);
  }
});

test('canonical configuration rejects missing approval, unsafe keys, split gateways and unrelated feature activation', () => {
  for (const change of [
    value => { value.canonicalOrigin = 'https://hojune0330.github.io'; },
    value => { value.gatewayOrigin = 'http://gateway.example.test'; },
    value => { value.environment.VITE_GARMIN_INTEGRATION_URL = 'https://other.example.test/api/garmin-integration'; },
    value => { value.environment.VITE_ACCOUNT_JOURNAL_GATEWAY_URL += '?redirect=x'; },
    value => { value.environment.VITE_GARMIN_AUTHORIZATION_ORIGIN = 'https://evil.example.test'; },
    value => { value.environment.VITE_PRIVACY_POLICY_URL = 'https://other.example.test/privacy'; },
    value => { value.environment.VITE_PRIVACY_POLICY_VERSION = '2026-10-05'; },
    value => { delete value.environment.VITE_ACCOUNT_STORAGE_PRIVACY_RELEASE_APPROVED; },
    value => { value.environment.VITE_SUPABASE_ANON_KEY = `sb_secret_${'x'.repeat(24)}`; },
    value => { value.environment.VITE_SUPABASE_URL = 'https://user:password@example.test'; },
    value => { value.environment.TRAINORACLE_JOURNAL_KEYRING_JSON = '{}'; },
    value => { value.environment.VITE_FEATURE_SHARING = 'true'; },
    value => { value.environment.VITE_GOOGLE_AUTH_ENABLED = 'false'; },
    value => { value.environment.VITE_EMAIL_AUTH_ENABLED = 'true'; value.environment.VITE_KILL_EMAIL_AUTH = 'false'; },
  ]) {
    const input = canonicalInput(); change(input);
    assert.throws(() => domainBuildEnvironment({}, input), /CANONICAL_ACCOUNT_/);
  }
});

test('canonical artifact retains exact application bytes and allows only its validated public key', async () => withDist(async dist => {
  const input = canonicalInput();
  const bytes = `const PUBLIC_KEY=${JSON.stringify(input.environment.VITE_SUPABASE_ANON_KEY)};`;
  await writeFile(join(dist, 'assets/main.js'), bytes);
  const receipt = await prepareDomain(dist, REVIEWED_SHA, 'domain-hosting', input);
  assert.equal(receipt.accountMode, 'canonical'); assert.equal(receipt.backendVerification, 'NOT_CONFIRMED');
  assert.equal(await readFile(join(dist, 'assets/main.js'), 'utf8'), bytes);
  assert.match(await readFile(join(dist, 'migration.html'), 'utf8'), /Garmin 연결/);
  assert.match(await readFile(join(dist, 'migration.html'), 'utf8'), /완전한 복원을 약속하지 않습니다/);
  await verifyDist(dist, REVIEWED_SHA, 'domain-hosting', input);
  await assert.rejects(verifyDist(dist, REVIEWED_SHA, 'domain-hosting'), /Receipt contract/);
  const changed = canonicalInput(); changed.environment.VITE_SUPABASE_ANON_KEY = `sb_publishable_${'y'.repeat(24)}`;
  await assert.rejects(verifyDist(dist, REVIEWED_SHA, 'domain-hosting', changed), /environment mismatch/);
  for (const forbidden of [`sb_secret_${'x'.repeat(24)}`, `sb_publishable_${'y'.repeat(24)}`]) {
    await writeFile(join(dist, 'assets/bad.js'), forbidden);
    await assert.rejects(verifyDist(dist, REVIEWED_SHA, 'domain-hosting', input), /Potential credential/);
  }
}));

test('legacy anon JWT may be public only when it is the exact configured anon role token', async () => withDist(async dist => {
  const token = role => `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ role, ref: 'synthetic-project' })).toString('base64url')}.${'s'.repeat(43)}`;
  const input = canonicalInput(); input.environment.VITE_SUPABASE_ANON_KEY = token('anon');
  await writeFile(join(dist, 'assets/main.js'), input.environment.VITE_SUPABASE_ANON_KEY);
  await prepareDomain(dist, REVIEWED_SHA, 'domain-hosting', input);
  await writeFile(join(dist, 'assets/bad.js'), token('service_role'));
  await assert.rejects(verifyDist(dist, REVIEWED_SHA, 'domain-hosting', input), /Potential credential/);
  input.environment.VITE_SUPABASE_ANON_KEY = token('service_role');
  assert.throws(() => domainBuildEnvironment({}, input), /PUBLIC_CONNECTION_INVALID/);
}));

test('workflow defaults manual account OFF and leaves automatic mode selection to the validated configuration', async () => {
  const workflow = await readFile(join(project, '.github/workflows/publish.yml'), 'utf8');
  // GitHub parses unquoted OFF as a boolean and rejects dispatch input "off".
  assert.match(workflow, /account_mode:[\s\S]*?default: ['"]off['"]/);
  assert.match(workflow, /account_mode:[\s\S]*?options:[\s\S]*?- ['"]off['"]/);
  assert.match(workflow, /DOMAIN_ACCOUNT_MODE: \$\{\{ inputs\.account_mode \|\| '' \}\}/);
  assert.match(workflow, /DOMAIN_ACCOUNT_CONFIG_JSON: \$\{\{ vars\.TRAINORACLE_CANONICAL_ACCOUNT_CONFIG \}\}/);
  assert.match(workflow, /github\.repository == 'hojune0330\/TRAINORACLE-DOMAIN'/);
  assert.doesNotMatch(workflow, /client_payload\.account_mode|continue-on-error|\|\| true/);
});

test('explicit domain-hosting scope preserves mandatory build gates without claiming source regression success', async () => {
  assert.deepEqual(sourceBuildCommands(), [['ci'], ['run', 'typecheck'], ['test'], ['run', 'build']]);
  assert.deepEqual(sourceBuildCommands('domain-hosting'), [['ci'], ['run', 'typecheck'], ['run', 'build']]);
  for (const value of ['skip-all', 'off', '', false, null]) assert.throws(() => sourceBuildCommands(value), /Unknown build verification scope/);
  const workflow = await readFile(join(project, '.github/workflows/publish.yml'), 'utf8');
  assert.match(workflow, /default: source-verified/);
  assert.match(workflow, /DOMAIN_BUILD_SCOPE: \$\{\{ inputs\.deployment_scope \|\| 'source-verified' \}\}/);
  assert.doesNotMatch(workflow, /continue-on-error|\|\| true/);
  await withDist(async dist => {
    const receipt = await prepareDomain(dist, REVIEWED_SHA, 'domain-hosting');
    assert.equal(receipt.verificationScope, 'domain-hosting');
    assert.equal(receipt.sourceRegressionGate, 'separate-not-claimed-as-passed');
    assertAccountOff(receipt.buildEnvironment);
    await verifyDist(dist, REVIEWED_SHA, 'domain-hosting');
    await assert.rejects(verifyDist(dist, REVIEWED_SHA, 'source-verified'), /verification scope mismatch/);
  });
});

test('privacy/terms remain byte-identical except contact', () => {
  for (const name of ['legal/privacy.html', 'legal/terms.html']) assert.equal(patchDocument(name, fixture[name]), fixture[name].replaceAll(OLD_EMAIL, NEW_EMAIL));
});

test('open-source notice carries the unified contact and an already-unified source passes', () => {
  assert.equal(patchDocument('legal/open-source.html', fixture['legal/open-source.html']), fixture['legal/open-source.html'].replaceAll(OLD_EMAIL, NEW_EMAIL));
  const unified = fixture['legal/privacy.html'].replaceAll(OLD_EMAIL, NEW_EMAIL);
  assert.equal(patchDocument('legal/privacy.html', unified), unified);
  assert.throws(() => patchDocument('legal/privacy.html', '<p>no contact</p>'), /Expected contact missing/);
});

test('reviewed support page keeps its own text and receives only the origin notice; anchor drift is rejected', () => {
  const support = patchDocument('support.html', fixture['support.html']);
  assert.match(support, /도움말과 기기 연동/);
  assert.match(support, /2026년 12월 23일 기준/);
  assert.match(support, /가민에 있는 운동이 안 보여요/);
  assert.doesNotMatch(support, /잠정 중단|재개일 미정|2026년 10월 9일/);
  assert.ok(support.includes('<p class="legal-note">새 주소의 계정 로그인·온라인 보관·동기화는 아직 공개하지 않습니다. 기존 기기 기록은 기존 GitHub.io 주소에 남습니다. <a href="./migration.html">기존 주소와 기록 보존 안내</a>를 확인해 주세요.</p>\n\n    <nav class="legal-nav" aria-label="도움말 바로가기">'));
  assert.ok(support.includes('<a href="mailto:' + NEW_EMAIL + '">' + NEW_EMAIL + '</a>'));
  const canonical = patchDocument('support.html', fixture['support.html'], 'canonical');
  assert.ok(canonical.includes('새 주소에서 계정 로그인과 동의한 기록의 계정 보관, Garmin 연결을 제공합니다.'));
  assert.throws(() => patchDocument('support.html', fixture['support.html'].replace('aria-label="도움말 바로가기"', 'aria-label="다른 안내"')), /origin preservation link/);
  const device = patchDocument('legal/device-integrations.html', fixture['legal/device-integrations.html']);
  assert.equal(device, fixture['legal/device-integrations.html'].replaceAll(OLD_EMAIL, NEW_EMAIL));
});

test('migration notice keeps old origin link and disclaims complete restoration, no scripts/redirect', () => {
  const page = migrationPage();
  assert.ok(page.includes(OLD_ORIGIN));
  assert.match(page, /같은 원본의 전체 앱/);
  assert.match(page, /계정 로그인/);
  assert.match(page, /완전한 복원을 약속하지 않습니다/);
  assert.doesNotMatch(page, /http-equiv|<script|location\./i);
});

test('prepare preserves application bytes, produces receipt and verifies every file hash', async () => withDist(async dist => {
  const before = await readFile(join(dist, 'assets/main.js'));
  const receipt = await prepareDomain(dist, REVIEWED_SHA);
  assert.equal(receipt.sourceSha, REVIEWED_SHA);
  assert.equal(receipt.accountMode, 'off');
  assert.equal(receipt.originPreserved, true);
  assert.deepEqual(await readFile(join(dist, 'assets/main.js')), before);
  const index = await readFile(join(dist, 'index.html'), 'utf8');
  assert.equal(index, fixture['index.html'].replaceAll(OLD_ORIGIN, ORIGIN));
  await verifyDist(dist, REVIEWED_SHA);
  await writeFile(join(dist, 'assets/main.js'), 'modified');
  await assert.rejects(verifyDist(dist, REVIEWED_SHA), /hash\/inventory/);
}));

test('receipt mode/SHA and extra files cannot bypass verification', async () => withDist(async dist => {
  await prepareDomain(dist, REVIEWED_SHA);
  await assert.rejects(verifyDist(dist, 'b'.repeat(40)), /Receipt contract/);
  const path = join(dist, 'trainoracle-domain-receipt.json');
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...receipt, accountMode: 'on' }));
  await assert.rejects(verifyDist(dist, REVIEWED_SHA), /Receipt contract/);
  await writeFile(path, JSON.stringify(receipt));
  await writeFile(join(dist, 'unexpected.txt'), 'extra');
  await assert.rejects(verifyDist(dist, REVIEWED_SHA), /hash\/inventory/);
}));

test('credential literals and database exports fail closed without printing their contents', async () => {
  await withDist(async dist => {
    await writeFile(join(dist, 'assets/bad.js'), 'sb_' + 'secret_' + 'x'.repeat(24));
    await assert.rejects(prepareDomain(dist, REVIEWED_SHA), /Potential credential/);
  });
  await withDist(async dist => {
    await writeFile(join(dist, 'user.sqlite'), 'synthetic');
    await assert.rejects(prepareDomain(dist, REVIEWED_SHA), /Forbidden artifact path/);
  });
});

test('workflow has only requested events, isolated repo, safe concurrency and pre-deploy checks', async () => {
  const workflow = await readFile(join(project, '.github/workflows/publish.yml'), 'utf8');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /repository_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s+(?:schedule|push|pull_request):/);
  assert.match(workflow, /hojune0330\/TRAINORACLE-DOMAIN/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /24\.19\.0/);
  assert.doesNotMatch(workflow, /contents: write|git push|secrets\./);
  const upload = workflow.indexOf('uses: actions/upload-pages-artifact');
  const deploy = workflow.indexOf('uses: actions/deploy-pages');
  const verify = workflow.lastIndexOf('node scripts/prepare-domain.mjs verify');
  const mainCheck = workflow.lastIndexOf('node scripts/prepare-domain.mjs assert-main');
  assert.ok(workflow.indexOf('node scripts/prepare-domain.mjs verify') < upload);
  assert.ok(upload < verify && verify < deploy && mainCheck < deploy);
});

test('optional actual read-only source: hosted validator and exact legal-document preservation', { skip: !process.env.TRAINORACLE_TEST_SOURCE }, async () => {
  const source = resolve(process.env.TRAINORACLE_TEST_SOURCE);
  const validator = await import(pathToFileURL(join(source, 'app/scripts/validate-hosted-release-env.mjs')).href);
  assert.deepEqual(validator.validateHostedReleaseEnvironment(accountOffEnvironment()), []);
  assert.deepEqual(validator.validateHostedReleaseEnvironment(domainBuildEnvironment({}, canonicalInput())), []);
  const originals = {};
  for (const file of files) originals[file] = await readFile(join(source, 'app/public', file), 'utf8');
  for (const file of ['legal/privacy.html', 'legal/terms.html']) assert.equal(patchDocument(file, originals[file]), originals[file].replaceAll(OLD_EMAIL, NEW_EMAIL));
  const support = patchDocument('support.html', originals['support.html']);
  assert.match(support, /도움말과 기기 연동/);
  assert.match(support, /가민에 있는 운동이 안 보여요/);
  assert.ok(support.includes('<p class="legal-note">'));
  assert.ok(support.includes('<nav class="legal-nav" aria-label="도움말 바로가기">'));
  const coros = originals['support.html'].match(/<tr><td>COROS<\/td>.*?<\/tr>/)[0];
  assert.ok(support.includes(coros));
  patchDocument('legal/device-integrations.html', originals['legal/device-integrations.html']);
  // Do not write into source: verify input bytes remained untouched.
  for (const file of files) assert.equal(await readFile(join(source, 'app/public', file), 'utf8'), originals[file]);
});
