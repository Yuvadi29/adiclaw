import type { MCPClientConfig } from "../runtime/client";

/** Tools that only read. Any other tool asks for permission. */
export const GITHUB_READ_ONLY_TOOLS: readonly string[] = [
    "get_file_contents",
    "get_issue",
    "get_pull_request",
    "get_pull_request_comments",
    "get_pull_request_files",
    "get_pull_request_reviews",
    "get_pull_request_status",
    "list_commits",
    "list_issues",
    "list_pull_requests",
    "search_code",
    "search_issues",
    "search_repositories",
    "search_users",
];

export function githubProviderConfig(token: string): MCPClientConfig {
    return {
        name: "github",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        readOnlyTools: GITHUB_READ_ONLY_TOOLS,
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: token },
    };
}
