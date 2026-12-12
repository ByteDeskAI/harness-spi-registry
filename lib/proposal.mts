import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { GitProposal } from '../runtime/lib/contributions.mts';
import { digest, fields, official, string, type Fields, type Registry } from './registry.mts';
import { location, validate, writePair, type Pair } from './workspace.mts';

export interface Plan {
  readonly registry: string;
  readonly destination: GitProposal;
  readonly path: string;
  readonly pair: Pair;
  readonly approval: string;
}
export interface Github {
  request(path: string, body?: Fields): Fields;
}
export const github: Github = {
  request(path, body) {
    const args = ['api', '--hostname', 'github.com', path];
    if (body) args.push('--method','POST','--input','-');
    try {
      const raw = execFileSync('gh', args, { timeout: 30000, encoding: 'utf8', input: body && JSON.stringify(body),
        stdio: ['pipe','pipe','pipe'], env: {...process.env, GH_PROMPT_DISABLED: '1'} });
      return fields(JSON.parse(raw));
    } catch {
      throw Error('GitHub request failed for ' + path + '. Check gh authentication, fork readiness and branch availability.');
    }
  }
};
export async function prepare(registry: Registry, name: string): Promise<Plan> {
  const pair = validate(name);
  const {policy} = await registry.discover();
  if (!policy) throw Error('No supported contribution policy. Use export for manual review.');
  if (!pair.id.startsWith(policy.namespace)) throw Error('Expected prefix ' + policy.namespace);
  if (pair.version.includes('-') || 'trust' in pair.contract.data || 'publisher' in pair.contract.data ||
      pair.contract.data.owner !== policy.namespace.split('/')[0] || pair.contract.data.namespace !== 'org') {
    throw Error('Use stable SemVer and matching org ownership without trust or publisher claims');
  }
  if (registry.url === official && !/^@helms-ai\/community-[a-z][a-z0-9-]{0,51}@/.test(pair.id)) throw Error('Invalid community name');
  for (const file of [pair.contract, pair.tck]) {
    if (file.raw !== JSON.stringify(file.data, null, 2) + '\n') throw Error('Use two-space JSON with a final newline');
  }
  const destination = policy.methods[0];
  const path = proposalPath(pair);
  const approval = digest(JSON.stringify([registry.url, destination, path, pair.contract.digest, pair.tck.digest]));
  return { registry: registry.url, destination, path, pair, approval };
}
function proposalPath(pair: Pair): string {
  return 'contracts/' + pair.id.replace('/', '__') + '/' + pair.version;
}
export function exportPair(name: string, output: string): Fields {
  const pair = validate(name);
  const path = proposalPath(pair);
  writePair(join(location(output, true), path), pair);
  return { output, path, contractSha256:pair.contract.digest, tckSha256:pair.tck.digest };
}
export function repository(registry: string, destination: GitProposal, trusted?: string): string {
  const expected = registry === official ? 'https://github.com/Helms-AI/harness-spi-community' : trusted;
  if (!expected || expected !== destination.repository || !/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(expected) ||
    (registry === official && destination.branch !== 'main')) throw Error('Unapproved repository or branch. Use export for manual submission.');
  return expected.slice('https://github.com/'.length);
}
function sha(input: unknown): string {
  const value = string(input);
  if (!/^[a-f0-9]{40}$/.test(value)) throw Error('Invalid Git object');
  return value;
}
export function status(repo: string, number: string, api: Github = github): Fields {
  if (!/^[1-9]\d*$/.test(number)) throw Error('Invalid pull request number');
  const pr = api.request('repos/' + repo + '/pulls/' + number);
  return { number, url:string(pr.html_url), state:string(pr.state), merged:pr.merged === true, draft:pr.draft === true };
}
export function submit(plan: Plan, approval: string | undefined, trusted?: string, api: Github = github): Fields {
  if (!approval || approval !== plan.approval) throw Error('Explicit approval of this exact proposal is required');
  const { destination, pair, path } = plan;
  const repo = repository(plan.registry, destination, trusted);
  const upstream = 'repos/' + repo;
  const login = string(api.request('user').login);
  if (!/^[a-zA-Z0-9-]+$/.test(login)) throw Error('Invalid GitHub login');
  const metadata = api.request(upstream);
  if (metadata.full_name !== repo || metadata.private !== false || metadata.archived !== false) throw Error('Expected an active public repository');
  const base = api.request(upstream + '/commits/' + destination.branch);
  const parent = sha(base.sha);
  const baseTree = sha(fields(fields(base.commit).tree).sha);
  const tree = api.request(upstream + '/git/trees/' + baseTree + '?recursive=1');
  if (tree.truncated !== false || !Array.isArray(tree.tree)) throw Error('Cannot verify the base tree');
  for (const entry of tree.tree) {
    const node = fields(entry);
    const file = string(node.path);
    if (file === path || file.startsWith(path + '/') || (path.startsWith(file + '/') && node.type !== 'tree')) {
      throw Error('The revision already exists or conflicts with a base path');
    }
  }
  const fork = api.request(upstream + '/forks', {default_branch_only:true});
  const target = login + '/' + repo.split('/')[1];
  if (fork.full_name !== target) throw Error('Unexpected fork destination');
  const forkApi = 'repos/' + target;
  const verified = api.request(forkApi);
  if (verified.full_name !== target || verified.fork !== true || fields(verified.parent).full_name !== repo) throw Error('Unexpected fork parent');
  const change = api.request(forkApi + '/git/trees', {base_tree:baseTree,tree: ['contract','tck'].map(kind => ({
    path:path + '/' + kind + '.json', mode:'100644', type:'blob', content:kind === 'contract' ? pair.contract.raw : pair.tck.raw,
  }))});
  const title = 'feat: propose ' + pair.id + ' ' + pair.version;
  const commit = api.request(forkApi + '/git/commits', {message:title, tree:sha(change.sha), parents:[parent]});
  const branch = 'proposal/' + approval.slice(0,20);
  api.request(forkApi + '/git/refs', {ref:'refs/heads/' + branch, sha:sha(commit.sha)});
  const result = api.request(upstream + '/pulls', {title, base:destination.branch, head:login + ':' + branch, draft:true,
    body:'Contract and conformance tests for review.\n\nProposal SHA-256: ' + approval +
      '\n\n- [ ] Explain intended use and compatibility\n- [ ] Review examples and privacy\n- [ ] Confirm test coverage and licensing'});
  return { url:string(result.html_url), number:result.number ?? null, branch, draft:true };
}
