// Bundled icon registries: Pierre symbols, tab icons, Tabler Git glyphs, Pierre file-type icons, and SCM marks.
import type { ImageLoader } from "nitro-ui-renderer/hybrids";
export { ALL_SYMBOL_NAMES, PIERRE_ICON_PAD, symbolIcons, type SymbolIconName } from "./symbols.ts";
export { ALL_OPENAI_ICON_NAMES, openaiIcons, type OpenAIIconEntry } from "./openai.ts";

import tab_bar_chart_fill from "./tabs/bar-chart-fill.svg";
import tab_bar_chart from "./tabs/bar-chart.svg";
import tab_comment_fill from "./tabs/comment-fill.svg";
import tab_comment from "./tabs/comment.svg";
import tab_gear_fill from "./tabs/gear-fill.svg";
import tab_gear from "./tabs/gear.svg";
import tab_pull_request_fill from "./tabs/pull-request-fill.svg";
import tab_pull_request from "./tabs/pull-request.svg";
import tab_squircle_dot_fill from "./tabs/squircle-dot-fill.svg";
import tab_squircle_dot from "./tabs/squircle-dot.svg";

import glyph_browser_app from "./glyphs/browser-app.svg";
import glyph_tabler_circle_dot from "./glyphs/tabler-circle-dot.svg";
import glyph_tabler_file_diff from "./glyphs/tabler-file-diff.svg";
import glyph_tabler_git_branch from "./glyphs/tabler-git-branch.svg";
import glyph_tabler_git_commit from "./glyphs/tabler-git-commit.svg";
import glyph_tabler_git_merge from "./glyphs/tabler-git-merge.svg";
import glyph_tabler_git_pull_request_closed from "./glyphs/tabler-git-pull-request-closed.svg";
import glyph_tabler_git_pull_request_draft from "./glyphs/tabler-git-pull-request-draft.svg";
import glyph_tabler_git_pull_request from "./glyphs/tabler-git-pull-request.svg";
import glyph_tabler_robot from "./glyphs/tabler-robot.svg";
import glyph_tabler_user_exclamation from "./glyphs/tabler-user-exclamation.svg";

import file_agents from "./files/agents.svg";
import file_astro from "./files/astro.svg";
import file_babel from "./files/babel.svg";
import file_bash from "./files/bash.svg";
import file_biome from "./files/biome.svg";
import file_bootstrap from "./files/bootstrap.svg";
import file_browserslist from "./files/browserslist.svg";
import file_bun from "./files/bun.svg";
import file_c from "./files/c.svg";
import file_cpp from "./files/cpp.svg";
import file_csharp from "./files/csharp.svg";
import file_css from "./files/css.svg";
import file_database from "./files/database.svg";
import file_default from "./files/default.svg";
import file_docker from "./files/docker.svg";
import file_elixir from "./files/elixir.svg";
import file_eslint from "./files/eslint.svg";
import file_font from "./files/font.svg";
import file_git from "./files/git.svg";
import file_go from "./files/go.svg";
import file_graphql from "./files/graphql.svg";
import file_html from "./files/html.svg";
import file_image from "./files/image.svg";
import file_javascript from "./files/javascript.svg";
import file_javascript_test from "./files/javascript_test.svg";
import file_json from "./files/json.svg";
import file_kotlin from "./files/kotlin.svg";
import file_markdown from "./files/markdown.svg";
import file_mcp from "./files/mcp.svg";
import file_nextjs from "./files/nextjs.svg";
import file_npm from "./files/npm.svg";
import file_objc from "./files/objc.svg";
import file_oxc from "./files/oxc.svg";
import file_pnpm from "./files/pnpm.svg";
import file_postcss from "./files/postcss.svg";
import file_prettier from "./files/prettier.svg";
import file_python from "./files/python.svg";
import file_react from "./files/react.svg";
import file_rolldown from "./files/rolldown.svg";
import file_ruby from "./files/ruby.svg";
import file_rust from "./files/rust.svg";
import file_sass from "./files/sass.svg";
import file_stylelint from "./files/stylelint.svg";
import file_svelte from "./files/svelte.svg";
import file_svg from "./files/svg.svg";
import file_svgo from "./files/svgo.svg";
import file_swift from "./files/swift.svg";
import file_table from "./files/table.svg";
import file_tailwind from "./files/tailwind.svg";
import file_terraform from "./files/terraform.svg";
import file_text from "./files/text.svg";
import file_typescript from "./files/typescript.svg";
import file_typescript_test from "./files/typescript_test.svg";
import file_video from "./files/video.svg";
import file_vite from "./files/vite.svg";
import file_vitest from "./files/vitest.svg";
import file_vscode from "./files/vscode.svg";
import file_vue from "./files/vue.svg";
import file_wasm from "./files/wasm.svg";
import file_webpack from "./files/webpack.svg";
import file_yml from "./files/yml.svg";
import file_zig from "./files/zig.svg";
import file_zip from "./files/zip.svg";

import sc_azure_devops from "./source-control/azure-devops.svg";
import sc_bitbucket_data_center from "./source-control/bitbucket-data-center.svg";
import sc_bitbucket from "./source-control/bitbucket.svg";
import sc_cursor_origin from "./source-control/cursor-origin.svg";
import sc_forgejo from "./source-control/forgejo.svg";
import sc_gitcafe from "./source-control/gitcafe.svg";
import sc_github from "./source-control/github.svg";
import sc_gitlab from "./source-control/gitlab.svg";
import sc_tanstack_source from "./source-control/tanstack-source.svg";
import sc_tracker_jira from "./source-control/tracker-jira.svg";
import sc_tracker_linear from "./source-control/tracker-linear.svg";

export const tabIcons: Record<string, ImageLoader> = {
  "bar-chart-fill": tab_bar_chart_fill,
  "bar-chart": tab_bar_chart,
  "comment-fill": tab_comment_fill,
  "comment": tab_comment,
  "gear-fill": tab_gear_fill,
  "gear": tab_gear,
  "pull-request-fill": tab_pull_request_fill,
  "pull-request": tab_pull_request,
  "squircle-dot-fill": tab_squircle_dot_fill,
  "squircle-dot": tab_squircle_dot,
};

export const glyphIcons: Record<string, ImageLoader> = {
  "git.branch": glyph_tabler_git_branch,
  "git.merge": glyph_tabler_git_merge,
  "git.pull-request": glyph_tabler_git_pull_request,
  "git.pull-request.closed": glyph_tabler_git_pull_request_closed,
  "git.pull-request.draft": glyph_tabler_git_pull_request_draft,
  "git.commit": glyph_tabler_git_commit,
  "git.issue": glyph_tabler_circle_dot,
  "file.diff": glyph_tabler_file_diff,
  "robot": glyph_tabler_robot,
  "user.exclamation": glyph_tabler_user_exclamation,
  "browser.app": glyph_browser_app,
};

export const fileIcons: Record<string, ImageLoader> = {
  "agents": file_agents,
  "astro": file_astro,
  "babel": file_babel,
  "bash": file_bash,
  "biome": file_biome,
  "bootstrap": file_bootstrap,
  "browserslist": file_browserslist,
  "bun": file_bun,
  "c": file_c,
  "cpp": file_cpp,
  "csharp": file_csharp,
  "css": file_css,
  "database": file_database,
  "default": file_default,
  "docker": file_docker,
  "elixir": file_elixir,
  "eslint": file_eslint,
  "font": file_font,
  "git": file_git,
  "go": file_go,
  "graphql": file_graphql,
  "html": file_html,
  "image": file_image,
  "javascript": file_javascript,
  "javascript_test": file_javascript_test,
  "json": file_json,
  "kotlin": file_kotlin,
  "markdown": file_markdown,
  "mcp": file_mcp,
  "nextjs": file_nextjs,
  "npm": file_npm,
  "objc": file_objc,
  "oxc": file_oxc,
  "pnpm": file_pnpm,
  "postcss": file_postcss,
  "prettier": file_prettier,
  "python": file_python,
  "react": file_react,
  "rolldown": file_rolldown,
  "ruby": file_ruby,
  "rust": file_rust,
  "sass": file_sass,
  "stylelint": file_stylelint,
  "svelte": file_svelte,
  "svg": file_svg,
  "svgo": file_svgo,
  "swift": file_swift,
  "table": file_table,
  "tailwind": file_tailwind,
  "terraform": file_terraform,
  "text": file_text,
  "typescript": file_typescript,
  "typescript_test": file_typescript_test,
  "video": file_video,
  "vite": file_vite,
  "vitest": file_vitest,
  "vscode": file_vscode,
  "vue": file_vue,
  "wasm": file_wasm,
  "webpack": file_webpack,
  "yml": file_yml,
  "zig": file_zig,
  "zip": file_zip,
};

export const sourceControlMarks: Record<string, { readonly image: ImageLoader; readonly tinted: boolean }> = {
  "azure-devops": { image: sc_azure_devops, tinted: false },
  "bitbucket-data-center": { image: sc_bitbucket_data_center, tinted: false },
  "bitbucket": { image: sc_bitbucket, tinted: false },
  "cursor-origin": { image: sc_cursor_origin, tinted: true },
  "forgejo": { image: sc_forgejo, tinted: false },
  "gitcafe": { image: sc_gitcafe, tinted: false },
  "github": { image: sc_github, tinted: true },
  "gitlab": { image: sc_gitlab, tinted: false },
  "tanstack-source": { image: sc_tanstack_source, tinted: true },
  "tracker-jira": { image: sc_tracker_jira, tinted: true },
  "tracker-linear": { image: sc_tracker_linear, tinted: true },
};


export function resolveFileIconKey(filePath: string): string {
  const base = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (!base) return "default";
  if (base === "agents.md") return "agents";
  if (base === "dockerfile" || base.startsWith("docker-compose")) return "docker";
  if (base === "package.json" || base === "package-lock.json") return "npm";
  if (base === "pnpm-lock.yaml" || base === "pnpm-workspace.yaml") return "pnpm";
  if (base === "bun.lock" || base === "bun.lockb" || base === "bunfig.toml") return "bun";
  if (base.startsWith("vite.config")) return "vite";
  if (base.startsWith("vitest.config")) return "vitest";
  if (base.startsWith("tailwind.config")) return "tailwind";
  if (base.startsWith("next.config")) return "nextjs";
  if (base.startsWith("eslint") || base === ".eslintrc") return "eslint";
  if (base.startsWith("prettier") || base === ".prettierrc") return "prettier";
  if (base.startsWith("biome")) return "biome";
  if (base.startsWith("tsconfig") || base.endsWith(".d.ts")) return "typescript";
  if (base.endsWith(".test.ts") || base.endsWith(".spec.ts") || base.endsWith(".test.tsx")) return "typescript_test";
  if (base.endsWith(".test.js") || base.endsWith(".spec.js")) return "javascript_test";
  if (base === ".gitignore" || base === ".gitmodules" || base === ".gitattributes") return "git";
  if (base.includes("mcp")) return "mcp";

  const ext = base.includes(".") ? base.split(".").pop() ?? "" : "";
  switch (ext) {
    case "ts":
      return "typescript";
    case "tsx":
    case "jsx":
      return "react";
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "swift":
      return "swift";
    case "kt":
    case "kts":
      return "kotlin";
    case "rs":
      return "rust";
    case "py":
      return "python";
    case "go":
      return "go";
    case "zig":
      return "zig";
    case "c":
    case "h":
      return "c";
    case "cc":
    case "cpp":
    case "hpp":
      return "cpp";
    case "m":
    case "mm":
      return "objc";
    case "cs":
      return "csharp";
    case "rb":
      return "ruby";
    case "ex":
    case "exs":
      return "elixir";
    case "sh":
    case "zsh":
    case "bash":
      return "bash";
    case "json":
    case "jsonc":
      return "json";
    case "yml":
    case "yaml":
      return "yml";
    case "md":
    case "mdx":
      return "markdown";
    case "html":
    case "htm":
      return "html";
    case "css":
      return "css";
    case "scss":
    case "sass":
      return "sass";
    case "svg":
      return "svg";
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
    case "gif":
      return "image";
    case "mp4":
    case "mov":
    case "webm":
      return "video";
    case "sql":
    case "sqlite":
    case "db":
      return "database";
    case "graphql":
    case "gql":
      return "graphql";
    case "tf":
    case "tfvars":
      return "terraform";
    case "vue":
      return "vue";
    case "svelte":
      return "svelte";
    case "astro":
      return "astro";
    case "wasm":
      return "wasm";
    case "ttf":
    case "otf":
    case "woff":
    case "woff2":
      return "font";
    case "zip":
    case "tar":
    case "gz":
      return "zip";
    case "txt":
    case "log":
      return "text";
    default:
      return "default";
  }
}
