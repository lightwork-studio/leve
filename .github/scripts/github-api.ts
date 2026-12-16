/** Calls the GitHub API for this repository, with a path below `/repos/<owner>/<name>`. */
export type Api = <T>(path: string, method?: "GET" | "POST") => Promise<T>;

export type Run = {
  id: number;
  event: string;
  path: string;
  conclusion: string | null;
  run_attempt: number;
  head_branch: string;
  head_sha: string;
  head_repository: { owner: { login: string } } | null;
};

export type Job = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: unknown[];
};

export function githubApi(): Api {
  const { GITHUB_API_URL = "https://api.github.com", GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  if (!GITHUB_REPOSITORY || !GH_TOKEN) throw new Error("Set GITHUB_REPOSITORY and GH_TOKEN.");
  return async <T>(path: string, method = "GET") => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${GH_TOKEN}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    const body = await response.text();
    return (body ? JSON.parse(body) : undefined) as T;
  };
}

/**
 * Whether two commits have the same `.github` directory. A run's job names are only as honest as
 * the workflow that made them, so a pull request's earlier run counts only if it ran the workflow
 * that is under review now.
 */
export async function sameWorkflows(api: Api, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const directory = async (commit: string) => {
    const { tree } = await api<{ tree: { path: string; sha: string }[] }>(`/git/trees/${commit}`);
    return tree.find((entry) => entry.path === ".github")?.sha;
  };
  const [first, second] = await Promise.all([directory(a), directory(b)]);
  return first !== undefined && first === second;
}
