/** Calls the GitHub API for this repository, with a path below `/repos/<owner>/<name>`. */
export type Api = <T>(path: string, method?: "GET" | "POST") => Promise<T>;

export type Run = {
  id: number;
  event: string;
  path: string;
  conclusion: string | null;
  run_attempt: number;
  run_number: number;
  head_branch: string;
  head_sha: string;
  head_repository: { owner: { login: string } } | null;
  repository: { full_name: string };
  referenced_workflows?: { path: string; ref?: string; sha: string }[] | null;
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
 * The merge commit that a pull request's CI run tested, whose workflow it also ran. GitHub records
 * it with the workflows that ci.yml calls, so nothing the run executes can change it.
 */
export function testedMerge(run: Run): { pull: number; commit: string } | undefined {
  if (run.event !== "pull_request" || run.path !== ".github/workflows/ci.yml") return undefined;
  for (const { path, ref, sha } of run.referenced_workflows ?? []) {
    const pull = /^refs\/pull\/(\d+)\/merge$/.exec(ref ?? "")?.[1];
    if (pull && path.startsWith(`${run.repository.full_name}/.github/workflows/`))
      return { pull: Number(pull), commit: sha };
  }
  return undefined;
}
