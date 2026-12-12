import { createHash } from 'node:crypto';
import type { RegistryLockEntry, RegistryLockfile } from '../runtime/lib/types.mts';
import { contributionPolicy, type ContributionPolicy } from '../runtime/lib/contributions.mts';

export const official = 'https://harness-spi.helms.ai';
export type Json = string | number | boolean | null | Json[] | Fields;
export interface Fields { [key: string]: Json }
export interface Artifact { readonly data: Fields; readonly raw: string; readonly digest: string }
export interface Snapshot {
  readonly contract: Artifact;
  readonly tck: Artifact | null;
  readonly entry: RegistryLockEntry;
  readonly trust: string;
  readonly status: string;
}
export interface Discovery { readonly registry: string; readonly manifest: Fields; readonly policy: ContributionPolicy | null }
export function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
export function fields(input: unknown): Fields {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a JSON object');
  // This boundary only receives JSON parsed from disk, stdin or the wire.
  return input as Fields;
}
export function string(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw Error('Expected a nonempty string');
  return input;
}
export function channel(input: unknown): string {
  const id = string(input);
  if (!/^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9]\d*|0\.(?:0|[1-9]\d*))$/.test(id)) {
    throw Error('Expected a Harness SPI contract ID with channel');
  }
  return id;
}
export function revision(input: unknown): string {
  const v = string(input);
  if (v.length > 100 || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(v)) throw Error('Invalid revision');
  return v;
}
export function artifact(raw: string): Artifact {
  return { data: fields(JSON.parse(raw)), raw, digest: digest(raw) };
}
async function read(response: Response): Promise<Artifact> {
  if (!response.ok || !response.body) throw Error('Registry returned HTTP ' + response.status);
  const bytes: Uint8Array[] = [];
  let total = 0;
  for await (const block of response.body) {
    total += block.byteLength;
    if (total > 8_388_608) throw Error('Registry response exceeds 8 MiB');
    bytes.push(block);
  }
  return artifact(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(bytes)));
}
export class Registry {
  readonly url: string;
  private readonly send: typeof fetch;
  constructor(endpoint: string, send: typeof fetch = fetch) {
    const url = new URL(endpoint);
    if (url.username || url.password || url.search || url.hash ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
      throw Error('Use HTTPS or a loopback development registry without embedded credentials');
    }
    this.url = url.href.replace(/\/+$/, '');
    this.send = send;
  }
  private async get(path: string): Promise<Artifact> {
    return read(await this.send(this.url + path, { redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) }));
  }
  async discover(): Promise<Discovery> {
    const manifest = (await this.get('/.well-known/harness-spi.json')).data;
    string(manifest.spiVersion);
    let policy: ContributionPolicy | null = null;
    if (manifest.contributions !== undefined) {
      try { policy = contributionPolicy(manifest.contributions); } catch { /* unsupported proposal format, reads still work */ }
    }
    return { registry: this.url, manifest, policy };
  }
  async search(query: string, providers = false): Promise<Fields> {
    const data = (await this.get('/v0.1/' + (providers ? 'providers' : 'contracts') + '/index.json')).data;
    const entries = data.items ?? data.providers;
    if (!Array.isArray(entries)) throw Error('Missing catalog entries');
    const terms = query.toLowerCase().trim().split(/\s+/);
    const matches = entries.filter(item => {
      const source = JSON.stringify(item).toLowerCase();
      return terms.every(term => source.includes(term));
    });
    return { registry: this.url, count: matches.length, items: matches.slice(0, 100) };
  }
  async versions(id: string): Promise<Fields> {
    const result = (await this.get('/v0.1/contracts/' + channel(id).replace('/', '__') + '/versions.json')).data;
    if (result.contract !== id || !Array.isArray(result.versions)) throw Error('Invalid channel manifest');
    return result;
  }
  async inspect(id: string, version?: string): Promise<Snapshot> {
    const versions = await this.versions(id);
    const v = revision(version ?? versions.latestStable ?? versions.latest);
    const row = fields(Array.isArray(versions.versions) && versions.versions.find(item => fields(item).version === v));
    const prefix = '/v0.1/contracts/' + id.replace('/', '__') + '/' + v + '/';
    const integrity = fields((await this.get('/v0.1/integrity.json')).data.files);
    const fetchFile = async (name: 'contract' | 'tck'): Promise<Artifact> => {
      const path = prefix + name + '.json';
      const file = await this.get(path);
      if (file.digest !== row[name + 'Sha256'] || file.digest !== integrity[path]) throw Error('SHA-256 mismatch for ' + path);
      if (file.data[name === 'contract' ? 'id' : 'contract'] !== id || file.data.version !== v) throw Error('Artifact identity mismatch');
      return file;
    };
    const contract = await fetchFile('contract');
    const tck = row.tckSha256 || row.tckUrl ? await fetchFile('tck') : null;
    const entry: RegistryLockEntry = { contract: id, resolvedVersion: v, resolvedUri: this.url + prefix + 'contract.json',
      contractSha256: contract.digest, tckUrl: tck ? this.url + prefix + 'tck.json' : null, tckSha256: tck?.digest ?? null };
    return { contract, tck, entry, trust: string(row.trust ?? 'unknown'), status: string(row.status ?? 'unknown') };
  }
}
export function lock(snapshot: Snapshot): RegistryLockfile {
  return { spiVersion: '0.2', generatedAt: new Date().toISOString(), contracts: { [snapshot.entry.contract]: snapshot.entry } };
}
