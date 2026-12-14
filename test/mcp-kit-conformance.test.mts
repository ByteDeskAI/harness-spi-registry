import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { prepare, repository, status, type Github } from '../lib/proposal.mts';
import {
  channel,
  fields,
  Registry,
  revision,
  string as nonEmptyString,
  type Fields,
  type Json,
} from '../lib/registry.mts';
import {
  available,
  execute,
  isReadOnly,
  parseReadOnlyFlag,
  READ_ONLY_ENV,
  READ_ONLY_HEADER,
  rpc,
  tools,
  WRITE_ACTIONS,
  type Settings,
} from '../lib/tools.mts';
import { init, validate } from '../lib/workspace.mts';

interface OperationSpecCli {
  readonly path: readonly string[];
  readonly summary?: string;
}

interface OperationSpecMcp {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly readOnlyDescription?: string;
}

interface OperationSpecPolicy {
  readonly access: 'read' | 'write' | 'destructive';
  readonly audit?: boolean;
  readonly idempotent?: boolean;
}

interface OperationSpecEntry {
  readonly id: string;
  readonly cli: OperationSpecCli;
  readonly mcp: OperationSpecMcp;
  readonly policy: OperationSpecPolicy;
  readonly inputSchema: Fields;
  readonly outputSchema: Fields;
}

interface OperationSpecV1 {
  readonly specVersion: string;
  readonly service: {
    readonly name: string;
    readonly toolPrefix: string;
    readonly version: string;
    readonly description?: string;
  };
  readonly operations: readonly OperationSpecEntry[];
}

interface VendorConfig {
  readonly output: readonly string[];
}

interface StdioSessionResult {
  readonly replies: readonly Fields[];
  readonly stderr: string;
  readonly code: number | null;
}

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '..');
const cliScript = resolve(repoRoot, 'scripts/registry.mts');
const sampleContractId = '@helms-ai/community-example@1';

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'registry-tck-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function runStdioRpc(
  args: readonly string[],
  requests: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<StdioSessionResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [...args], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      const lines = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const replies = lines.map((line) => fields(JSON.parse(line)));
      resolvePromise({ replies, stderr, code });
    });
    for (const line of requests) {
      child.stdin.write(line + '\n');
    }
    child.stdin.end();
  });
}

function assertAllowedKeys(obj: object, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    assert.ok(allowedSet.has(key), `Unexpected key "${key}" in ${label}`);
  }
}

// ============================================================================
// Layer 4: Golden Tool-Schema Parity & OperationSpec v1 Conformance
// ============================================================================

test('Layer 4: operations.spec.json conforms to OperationSpec v1 and matches all 14 MCP tools 1-for-1', () => {
  const spec = JSON.parse(readFileSync(resolve(repoRoot, 'operations.spec.json'), 'utf8')) as OperationSpecV1;
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    readonly name: string;
    readonly version: string;
  };
  const vendor = JSON.parse(readFileSync(resolve(repoRoot, 'vendor.json'), 'utf8')) as VendorConfig;

  assertAllowedKeys(spec, ['specVersion', 'service', 'operations'], 'root');
  assert.equal(spec.specVersion, '1.0.0');

  assertAllowedKeys(spec.service, ['name', 'toolPrefix', 'version', 'description'], 'service');
  assert.match(spec.service.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.match(spec.service.toolPrefix, /^[a-z][a-z0-9_]*$/);
  assert.equal(spec.service.name, pkg.name);
  assert.equal(spec.service.version, pkg.version);
  assert.equal(spec.service.toolPrefix, 'registry');

  assert.equal(spec.operations.length, 14);
  assert.ok(vendor.output.includes('operations.spec.json'), 'vendor.json must include operations.spec.json');

  const emittedTools = tools('contribute');
  assert.equal(emittedTools.length, 14);

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  for (let i = 0; i < spec.operations.length; i++) {
    const op = spec.operations[i];
    const emitted = emittedTools[i];
    assert.ok(op && emitted);

    assertAllowedKeys(op, ['id', 'cli', 'mcp', 'policy', 'inputSchema', 'outputSchema', 'compaction'], op.id);
    assert.match(op.id, /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_-]*)*$/);
    assert.ok(!seenIds.has(op.id), `Duplicate operation id ${op.id}`);
    seenIds.add(op.id);

    assertAllowedKeys(op.cli, ['path', 'summary'], `${op.id}.cli`);
    assert.ok(op.cli.path.length >= 1);
    for (const seg of op.cli.path) {
      assert.match(seg, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }

    assertAllowedKeys(op.mcp, ['name', 'title', 'description', 'readOnlyDescription'], `${op.id}.mcp`);
    assert.match(op.mcp.name, /^[a-z][a-z0-9_]*$/);
    assert.ok(op.mcp.title.length > 0);
    assert.ok(op.mcp.description.length > 0);
    assert.ok(!seenNames.has(op.mcp.name), `Duplicate MCP tool name ${op.mcp.name}`);
    seenNames.add(op.mcp.name);

    assertAllowedKeys(op.policy, ['access', 'audit', 'idempotent'], `${op.id}.policy`);
    assert.ok(['read', 'write', 'destructive'].includes(op.policy.access));
    assert.equal(typeof op.inputSchema, 'object');
    assert.equal(typeof op.outputSchema, 'object');

    // Golden parity against lib/tools.mts
    assert.equal(emitted.name, op.mcp.name);
    assert.equal(emitted.description, op.mcp.description);
    assert.deepEqual(emitted.inputSchema, op.inputSchema);

    const annotations = fields(emitted.annotations);
    assert.equal(annotations.readOnlyHint, op.policy.access === 'read');
    assert.equal(annotations.idempotentHint, op.policy.idempotent === true);
    assert.equal(annotations.destructiveHint, op.policy.access === 'destructive');
  }
});

// ============================================================================
// Layer 3: Live Black-Box Stdio JSON-RPC TCK + CLI <-> MCP Parity
// ============================================================================

test('Layer 3: live stdio JSON-RPC TCK verifies initialize, tools/list, read-only gating, and error codes', async () => {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as { readonly version: string };

  // 1. Standard contribute mode (no read-only guard): 14 tools, per-request x-mcp-read-only strips to 10
  const session = await runStdioRpc(
    [cliScript, 'mcp'],
    [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
        params: { _meta: { [READ_ONLY_HEADER]: 'true' } },
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'registry_init',
          arguments: { id: sampleContractId, out: 'blocked' },
          _meta: { [READ_ONLY_HEADER]: 'true' },
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'unknown/method' }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bad_name', arguments: {} } }),
      'not valid json',
    ],
    { env: { HARNESS_SPI_REGISTRY_MODE: 'contribute', [READ_ONLY_ENV]: '' } },
  );

  assert.equal(session.code, 0, session.stderr);
  assert.equal(session.replies.length, 8); // notification produces no reply

  const initRes = fields(session.replies[0]?.result);
  assert.equal(initRes.protocolVersion, '2025-11-25');
  assert.equal(fields(initRes.serverInfo).name, 'harness-spi-registry');
  assert.equal(fields(initRes.serverInfo).version, pkg.version);

  assert.deepEqual(fields(session.replies[1]?.result), {});

  const fullTools = fields(session.replies[2]?.result).tools;
  assert.ok(Array.isArray(fullTools) && fullTools.length === 14);

  const headerReadOnlyTools = fields(session.replies[3]?.result).tools;
  assert.ok(Array.isArray(headerReadOnlyTools) && headerReadOnlyTools.length === 10);
  const roNames = new Set(headerReadOnlyTools.map((item) => String(fields(item).name)));
  for (const writeAction of WRITE_ACTIONS) {
    assert.ok(!roNames.has('registry_' + writeAction), `Write tool registry_${writeAction} must be hidden under x-mcp-read-only`);
  }

  const blockedCall = fields(session.replies[4]?.result);
  assert.equal(blockedCall.isError, true);
  assert.match(JSON.stringify(blockedCall.content), /read-only guard/i);

  assert.equal(fields(session.replies[5]?.error).code, -32601);
  assert.equal(fields(session.replies[6]?.error).code, -32602);
  assert.equal(fields(session.replies[7]?.error).code, -32700);

  // 2. Process-level HARNESS_SPI_REGISTRY_READ_ONLY=true in contribute mode
  const envRoSession = await runStdioRpc(
    [cliScript, 'mcp'],
    [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'registry_submit', arguments: { dir: 'draft' } },
      }),
    ],
    { env: { HARNESS_SPI_REGISTRY_MODE: 'contribute', [READ_ONLY_ENV]: 'true' } },
  );

  assert.equal(envRoSession.code, 0, envRoSession.stderr);
  const envRoTools = fields(envRoSession.replies[0]?.result).tools;
  assert.ok(Array.isArray(envRoTools) && envRoTools.length === 10);
  const envBlocked = fields(envRoSession.replies[1]?.result);
  assert.equal(envBlocked.isError, true);
  assert.match(JSON.stringify(envBlocked.content), /read-only guard/i);
});

test('Layer 3: CLI and MCP return identical structured data for discover, search, providers, versions, inspect, and validate', async (t) => {
  const workDir = createTempDir(t);
  const originalCwd = process.cwd();
  process.chdir(workDir);
  t.after(() => {
    process.chdir(originalCwd);
  });

  init(sampleContractId, 'draft');
  const pair = validate('draft');
  const prefix = '/v0.1/contracts/@helms-ai__community-example@1/';
  const contractPath = prefix + '1.0.0/contract.json';
  const tckPath = prefix + '1.0.0/tck.json';

  const routes = new Map<string, string>([
    ['/.well-known/harness-spi.json', JSON.stringify({ spiVersion: '0.2' })],
    ['/v0.1/contracts/index.json', JSON.stringify({ items: [{ id: sampleContractId, trust: 'community', status: 'stable' }] })],
    ['/v0.1/providers/index.json', JSON.stringify({ providers: [{ id: 'example-provider', trust: 'community' }] })],
    [
      prefix + 'versions.json',
      JSON.stringify({
        contract: sampleContractId,
        latest: '1.0.0',
        versions: [
          {
            version: '1.0.0',
            trust: 'community',
            status: 'stable',
            contractSha256: pair.contract.digest,
            tckSha256: pair.tck.digest,
          },
        ],
      }),
    ],
    ['/v0.1/integrity.json', JSON.stringify({ files: { [contractPath]: pair.contract.digest, [tckPath]: pair.tck.digest } })],
    [contractPath, pair.contract.raw],
    [tckPath, pair.tck.raw],
  ]);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const body = routes.get(req.url ?? '');
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const registryUrl = `http://127.0.0.1:${addr.port}`;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HARNESS_SPI_REGISTRY_URL: registryUrl,
    HARNESS_SPI_REGISTRY_MODE: 'develop',
    [READ_ONLY_ENV]: 'true',
  };

  interface ParityCase {
    readonly action: string;
    readonly cliArgs: readonly string[];
    readonly mcpArgs: Fields;
  }

  const cases: readonly ParityCase[] = [
    { action: 'discover', cliArgs: [], mcpArgs: {} },
    { action: 'search', cliArgs: ['--query', 'example'], mcpArgs: { query: 'example' } },
    { action: 'providers', cliArgs: ['--query', 'example'], mcpArgs: { query: 'example' } },
    { action: 'versions', cliArgs: ['--id', sampleContractId], mcpArgs: { id: sampleContractId } },
    { action: 'inspect', cliArgs: ['--id', sampleContractId], mcpArgs: { id: sampleContractId } },
    { action: 'validate', cliArgs: ['--dir', 'draft'], mcpArgs: { dir: 'draft' } },
  ];

  const mcpRequests = cases.map((c, idx) =>
    JSON.stringify({
      jsonrpc: '2.0',
      id: idx + 1,
      method: 'tools/call',
      params: { name: 'registry_' + c.action, arguments: c.mcpArgs },
    }),
  );
  const mcpSession = await runStdioRpc([cliScript, 'mcp'], mcpRequests, { cwd: workDir, env });
  assert.equal(mcpSession.code, 0, mcpSession.stderr);
  assert.equal(mcpSession.replies.length, cases.length);

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    assert.ok(c);
    const { stdout: cliRaw } = await execFileAsync(process.execPath, [cliScript, c.action, ...c.cliArgs], {
      cwd: workDir,
      env,
      encoding: 'utf8',
    });
    const cliParsed = fields(JSON.parse(cliRaw));
    assert.equal(cliParsed.ok, true);
    const { ok: _ok, ...cliData } = cliParsed;

    const mcpResult = fields(mcpSession.replies[i]?.result);
    assert.notEqual(mcpResult.isError, true, `MCP call failed for ${c.action}`);
    assert.deepEqual(mcpResult.structuredContent, cliData, `CLI <-> MCP parity mismatch for ${c.action}`);
  }
});

// ============================================================================
// Layer 5: Real .mcp.json Launcher Smoke Test
// ============================================================================

test('Layer 5: real .mcp.json launcher boots cleanly from an external workspace and enforces read-only guard', async (t) => {
  const externalWorkspace = createTempDir(t);
  const mcpConfig = fields(JSON.parse(readFileSync(resolve(repoRoot, '.mcp.json'), 'utf8')));
  const serverEntry = fields(fields(mcpConfig.mcpServers)['harness-spi-registry']);
  const rawArgs = serverEntry.args;
  const envVars = serverEntry.env_vars;
  assert.ok(Array.isArray(rawArgs));
  assert.ok(Array.isArray(envVars) && envVars.includes(READ_ONLY_ENV));

  const launcherArgs = rawArgs.map((arg: Json) => String(arg));

  const session = await runStdioRpc(
    launcherArgs,
    [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'registry_export', arguments: { dir: 'draft', out: 'out' } },
      }),
    ],
    {
      cwd: externalWorkspace,
      env: {
        HARNESS_SPI_REGISTRY_ROOT: repoRoot,
        HARNESS_SPI_REGISTRY_MODE: 'contribute',
        [READ_ONLY_ENV]: 'true',
      },
    },
  );

  assert.equal(session.code, 0, session.stderr);
  assert.equal(session.replies.length, 4);
  assert.equal(fields(fields(session.replies[0]?.result).serverInfo).name, 'harness-spi-registry');
  const listed = fields(session.replies[1]?.result).tools;
  assert.ok(Array.isArray(listed) && listed.length === 10);
  assert.deepEqual(fields(session.replies[2]?.result), {});
  const exportRes = fields(session.replies[3]?.result);
  assert.equal(exportRes.isError, true);
  assert.match(JSON.stringify(exportRes.content), /read-only guard/i);
});

// ============================================================================
// Unit Coverage: Read-Only Guard, Proposal, Registry & Tools Edge Cases
// ============================================================================

test('read-only guard helpers handle booleans, strings, headers, metadata, and env precedence', async () => {
  assert.equal(parseReadOnlyFlag(true), true);
  assert.equal(parseReadOnlyFlag('true'), true);
  assert.equal(parseReadOnlyFlag(' TRUE '), true);
  assert.equal(parseReadOnlyFlag('1'), true);
  assert.equal(parseReadOnlyFlag('false'), false);
  assert.equal(parseReadOnlyFlag(0), false);
  assert.equal(parseReadOnlyFlag(undefined), false);

  assert.equal(isReadOnly({ readOnly: true }), true);
  assert.equal(isReadOnly({ readOnly: false }), false);
  assert.equal(isReadOnly({ headers: { 'X-MCP-Read-Only': 'true' } }), true);
  assert.equal(isReadOnly({ headers: { 'x-mcp-read-only': 'false' } }), false);
  assert.equal(isReadOnly({}, { _meta: { [READ_ONLY_HEADER]: true } }), true);
  assert.equal(isReadOnly({}, { headers: { [READ_ONLY_HEADER]: '1' } }), true);
  assert.equal(isReadOnly({}, { params: { _meta: { [READ_ONLY_HEADER]: 'true' } } }), true);
  assert.equal(isReadOnly({}, { params: { headers: { [READ_ONLY_HEADER]: '1' } } }), true);

  assert.deepEqual(['read', 'develop', 'contribute'].map((m) => available(m, true).length), [6, 8, 10]);

  const reg = new Registry('https://harness-spi.helms.ai', async () => Response.json({ spiVersion: '0.2' }));
  const roSettings: Settings = { registry: reg, mode: 'contribute', readOnly: true };
  await assert.rejects(execute('init', { id: sampleContractId, out: 'out' }, roSettings), /read-only guard/i);
  await assert.rejects(execute('generate', { id: sampleContractId, lang: 'ts', out: 'out' }, roSettings), /read-only guard/i);
  await assert.rejects(execute('export', { dir: 'draft', out: 'out' }, roSettings), /read-only guard/i);
  await assert.rejects(execute('submit', { dir: 'draft' }, roSettings), /read-only guard/i);

  // RPC invalid request / invalid params / status without policy
  assert.equal(fields((await rpc({ jsonrpc: '1.0', id: 1, method: 'ping' }, roSettings))?.error).code, -32600);
  assert.equal(fields((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping', params: ['bad'] }, roSettings))?.error).code, -32602);
  const statusErr = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'registry_status', arguments: { number: '1' } } }, roSettings);
  assert.equal(fields(statusErr?.result).isError, true);
  assert.match(JSON.stringify(fields(statusErr?.result).content), /No supported contribution policy/);
});

test('proposal status, repository validation, and prepare error paths', async (t) => {
  const dir = createTempDir(t);
  const cwd = process.cwd();
  process.chdir(dir);
  t.after(() => process.chdir(cwd));

  const mockGithub: Github = {
    request(path: string): Fields {
      if (path === 'repos/Helms-AI/harness-spi-community/pulls/7') {
        return { html_url: 'https://github.com/Helms-AI/harness-spi-community/pull/7', state: 'open', merged: false, draft: true };
      }
      throw Error('unexpected path ' + path);
    },
  };
  const pr = status('Helms-AI/harness-spi-community', '7', mockGithub);
  assert.deepEqual(pr, {
    number: '7',
    url: 'https://github.com/Helms-AI/harness-spi-community/pull/7',
    state: 'open',
    merged: false,
    draft: true,
  });
  assert.throws(() => status('Helms-AI/harness-spi-community', 'abc', mockGithub), /Invalid pull request number/);

  const customDest = { type: 'git-pull-request' as const, repository: 'https://github.com/acme/contracts', branch: 'main' };
  assert.equal(repository('https://registry.acme.example', customDest, 'https://github.com/acme/contracts'), 'acme/contracts');
  assert.throws(() => repository('https://registry.acme.example', customDest, undefined), /Unapproved repository/);

  init(sampleContractId, 'draft');
  const noPolicyReg = new Registry('https://harness-spi.helms.ai', async () => Response.json({ spiVersion: '0.2' }));
  await assert.rejects(prepare(noPolicyReg, 'draft'), /No supported contribution policy/);

  // Non-canonical formatting rejected by prepare
  const policyReg = new Registry('https://harness-spi.helms.ai', async () =>
    Response.json({
      spiVersion: '0.2',
      contributions: {
        protocolVersion: '1.0',
        namespace: '@helms-ai/community-',
        acceptedArtifacts: ['contract', 'tck'],
        methods: [{ type: 'git-pull-request', repository: 'https://github.com/Helms-AI/harness-spi-community', branch: 'main' }],
      },
    }),
  );
  const rawContract = readFileSync('draft/contract.json', 'utf8');
  writeFileSync('draft/contract.json', rawContract.trimEnd()); // missing final newline
  await assert.rejects(prepare(policyReg, 'draft'), /two-space JSON with a final newline/);

  // Wrong prefix rejected by prepare
  const otherPrefixReg = new Registry('https://registry.acme.example', async () =>
    Response.json({
      spiVersion: '0.2',
      contributions: {
        protocolVersion: '1.0',
        namespace: '@acme/',
        acceptedArtifacts: ['contract', 'tck'],
        methods: [{ type: 'git-pull-request', repository: 'https://github.com/acme/contracts', branch: 'main' }],
      },
    }),
  );
  writeFileSync('draft/contract.json', rawContract);
  await assert.rejects(prepare(otherPrefixReg, 'draft'), /Expected prefix @acme\//);
});

test('registry validation helpers and search/versions error handling', async () => {
  assert.throws(() => fields('not-an-object'), /Expected a JSON object/);
  assert.throws(() => fields([]), /Expected a JSON object/);
  assert.throws(() => nonEmptyString('   '), /Expected a nonempty string/);
  assert.throws(() => channel('bad-id'), /Expected a Harness SPI contract ID/);
  assert.throws(() => revision('not-semver'), /Invalid revision/);

  const errReg = new Registry('http://127.0.0.1:4199', async (input) => {
    const url = String(input);
    if (url.endsWith('/.well-known/harness-spi.json')) {
      return Response.json({ spiVersion: '0.2', endpoints: { search: '/v0.1/search' } });
    }
    if (url.includes('/v0.1/search?')) {
      return new Response('server error', { status: 500 });
    }
    if (url.endsWith('/versions.json')) {
      return Response.json({ contract: 'wrong', versions: [] });
    }
    return new Response('not found', { status: 404 });
  });

  await assert.rejects(errReg.search('test'), /HTTP 500/);
  await assert.rejects(errReg.versions(sampleContractId), /Invalid channel manifest/);
});
