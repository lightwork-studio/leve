/** Calls the GitHub API for this repository, with a path below `/repos/<owner>/<name>`. */
export type Api = <T>(path: string, method?: "GET" | "POST") => Promise<T>;

export type Run = {
  id: number;
  event: string;
  conclusion: string | null;
  run_attempt: number;
  run_number: number;
  head_branch: string;
  head_sha: string;
  head_repository: { full_name: string; owner: { login: string } } | null;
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
  const request = async <T>(path: string, method: string) => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${GH_TOKEN}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    const body = await response.text();
    return (body ? JSON.parse(body) : undefined) as T;
  };
  return async <T>(path: string, method = "GET") => {
    // A failed lookup costs a build or a full check, so reads get a second try.
    if (method !== "GET") return request<T>(path, method);
    return request<T>(path, method).catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return request<T>(path, method);
    });
  };
}
