// Schlanker Client für die GitHub-REST-API (nur was das Haushaltsbuch braucht).

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
  get isAuth() { return this.status === 401 || this.status === 403; }
  get isConflict() { return this.status === 409 || this.status === 422; }
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class GitHub {
  constructor({ owner, repo, token, branch = null }) {
    Object.assign(this, { owner, repo, token, branch });
  }

  async request(method, path, body) {
    const res = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GitHubError(res.status, data.message || res.statusText);
    return data;
  }

  async ensureBranch() {
    if (!this.branch) this.branch = (await this.request('GET', '')).default_branch || 'main';
    return this.branch;
  }

  async listFiles() {
    // Alle Dateien des Repos mit Blob-SHA. Leeres Repo -> [].
    const branch = await this.ensureBranch();
    try {
      const data = await this.request('GET', `/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      if (data.truncated) console.warn('Dateiliste gekürzt (sehr viele Dateien)');
      return data.tree.filter((n) => n.type === 'blob').map(({ path, sha }) => ({ path, sha }));
    } catch (err) {
      if (err.status === 409 || err.status === 404) return []; // leer bzw. Branch fehlt
      throw err;
    }
  }

  async readBlob(sha) {
    const data = await this.request('GET', `/git/blobs/${sha}`);
    return base64ToUtf8(data.content);
  }

  async readFile(path) {
    // -> {sha, text} oder null, falls nicht vorhanden
    const branch = await this.ensureBranch();
    try {
      const data = await this.request('GET', `/contents/${path}?ref=${encodeURIComponent(branch)}`);
      return { sha: data.sha, text: base64ToUtf8(data.content) };
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  async writeFile(path, text, message, sha = undefined) {
    const branch = await this.ensureBranch();
    const data = await this.request('PUT', `/contents/${path}`, {
      message, branch, content: utf8ToBase64(text), ...(sha ? { sha } : {}),
    });
    return data.content.sha;
  }

  async deleteFile(path, sha, message) {
    const branch = await this.ensureBranch();
    await this.request('DELETE', `/contents/${path}`, { message, branch, sha });
  }
}
