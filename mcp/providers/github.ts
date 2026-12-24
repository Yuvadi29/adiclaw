import type { MCPClientConfig } from "../runtime/client";

export const githubProviderConfig: MCPClientConfig = {
    name: "github",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    readOnlyTools: [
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
    ],
    env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_PERSONAL_ACCESS_TOKEN || "",
    }
};