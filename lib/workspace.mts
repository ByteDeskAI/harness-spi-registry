import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { artifact, channel, fields, lock, revision, string, type Artifact, type Fields, type Snapshot, type Registry } from './registry.mts';

const cli = resolve(import.meta.dirname, '../runtime/scripts/harness-spi.mts');
export interface Pair { readonly id: string; readonly version: string; readonly contract: Artifact; readonly tck: Artifact }
export function location(name: string, create = false): string {
  const parts = name.split('/');
  let path = process.cwd();
  for (const part of parts) {
    if (!/^[A-Za-z0-9_@][A-Za-z0-9._@-]{0,149}$/.test(part) || part === 'node_modules') throw Error('Use a relative workspace directory without hidden paths');
    path = join(path, part);
    const stat = lstatSync(path, {throwIfNoEntry:false});
    if (stat && !stat.isDirectory()) throw Error('Expected a workspace directory without symbolic links');
  }
  if (create && existsSync(path)) throw Error('Use a new output directory');
  return path;
}
function local(dir: string, name: string): Artifact {
  const path = join(dir, name);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 250_000) throw Error('Expected a regular file of at most 250 KB');
  return artifact(readFileSync(path, 'utf8'));
}
function spi(...args: string[]): Fields {
  let output: string;
  try {
    output = execFileSync(process.execPath, [cli, ...args, '--json'], {encoding:'utf8', timeout:30000, stdio:['ignore','pipe','pipe']});
  } catch (error) {
    if (!error || typeof error !== 'object' || !('stdout' in error) || !error.stdout) throw Error('Harness SPI command failed');
    output = String(error.stdout);
  }
  const result = fields(JSON.parse(output));
  if (result.ok !== true) throw Error('Harness SPI rejected input: ' + JSON.stringify(result.errors ?? result.error ?? result.checks ?? result).slice(0, 1500));
  return result;
}
export function scratch<T>(run: (dir: string) => T): T {
  const temp = mkdtempSync(join(tmpdir(), 'registry-'));
  try { return run(temp); } finally { rmSync(temp, {recursive:true, force:true}); }
}
export function writePair(dir: string, pair: Pair): void {
  mkdirSync(dir, {recursive:true});
  for (const kind of ['contract','tck'] as const) writeFileSync(join(dir, kind + '.json'), pair[kind].raw, {flag:'wx'});
}
export function validate(name: string): Pair {
  const dir = location(name);
  const contract = local(dir, 'contract.json');
  const tck = local(dir, 'tck.json');
  const id = channel(contract.data.id);
  const version = revision(contract.data.version);
  if (tck.data.contract !== id || tck.data.version !== version || !Array.isArray(tck.data.checks) || !tck.data.checks.length) {
    throw Error('Supply a matching nonempty TCK');
  }
  const pair = { id, version, contract, tck };
  return scratch(temp => {
    writePair(temp, pair);
    spi('contract','lint',temp);
    spi('contract','validate',temp);
    return pair;
  });
}
export function compare(previous: Artifact, current: Artifact): Fields {
  return scratch(temp => {
    const a = join(temp,'before.json');
    const b = join(temp,'after.json');
    writeFileSync(a, previous.raw);
    writeFileSync(b, current.raw);
    return spi('contract','diff',a,b);
  });
}
function deliver(source: string, output: string): void {
  const target = location(output, true);
  mkdirSync(resolve(target, '..'), {recursive:true});
  mkdirSync(target);
  for (const child of readdirSync(source)) cpSync(join(source,child), join(target,child), {recursive:true,force:false,errorOnExist:true});
}
export function init(id: string, output: string): Fields {
  return scratch(temp => {
    spi('contract', 'init', channel(id), '--dir', temp);
    deliver(join(temp, id.replace('/', '__')), output);
    return { id, output };
  });
}
export function generate(snapshot: Snapshot, lang: string, output: string): Fields {
  if (!['ts','py','go'].includes(lang)) throw Error('Choose ts, py or go');
  if (snapshot.status === 'yanked') throw Error('Cannot generate from a yanked version');
  return scratch(temp => {
    const dir = join(temp, 'client');
    const spec = join(temp, 'contract.json');
    writeFileSync(spec, snapshot.contract.raw);
    if (snapshot.tck) writeFileSync(join(temp,'tck.json'),snapshot.tck.raw);
    spi('contract','validate',temp);
    spi('codegen', spec, '--lang', lang, '--out', dir);
    writeFileSync(join(dir,'harness-spi.lock.json'), JSON.stringify(lock(snapshot), null, 2) + '\n', {flag:'wx'});
    deliver(dir, output);
    return { output, lang, trust:snapshot.trust, version:snapshot.entry.resolvedVersion, sha256:snapshot.contract.digest };
  });
}
export async function verify(registry: Registry, name: string): Promise<Fields> {
  const entries = fields(local(location(name), 'harness-spi.lock.json').data.contracts);
  const ids = Object.keys(entries);
  if (!ids.length) throw Error('Empty lockfile');
  for (const id of ids) {
    const pinned = fields(entries[id]);
    const data = await registry.inspect(channel(id), string(pinned.resolvedVersion));
    if (!isDeepStrictEqual(data.entry, pinned) || data.status === 'yanked') throw Error('Lock mismatch or yanked revision for ' + id);
  }
  return { verified: ids };
}
