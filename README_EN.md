# DevStats

English | [简体中文](README.md)

This project is an extended version of [anuraghazra/github-readme-stats](https://github.com/anuraghazra/github-readme-stats), adding support for the CNB platform, **AI Stats Agent**, and developer leaderboards, fully adapted for deployment on [Tencent EdgeOne Makers](https://makers.edgeone.ai).

The original project is deployed on Vercel. This version is adapted for EdgeOne Makers Cloud Functions, using a Go runtime for card rendering and a Node.js AI Agent layer, combining a rich interactive Web frontend with ultra-low response latency. The developer profile analysis in AI Stats Agent was also inspired by [hikariming/ghfind](https://github.com/hikariming/ghfind).

## Features

- **AI Stats Agent**: Integrates LLMs to automatically analyze your open-source contributions, generate an objective rating, and support streaming chat and smart README generation.
- **Developer Leaderboards**: Automatically indexes evaluated developers, displaying score rankings, platform badges, and capability radars. Compete with top developers anytime.
- **Dynamic Statistics Cards**: Display GitHub or CNB data (commits, PRs, stars, etc.)
- **Multi-Platform Data Sources**: Natively supports GitHub while seamlessly integrating CNB platform data fetching and card rendering.
- **New React Interactive Panel**: Displays multiple cards side-by-side with one-click configuration, debouncing auto-refresh, and real-time Markdown/HTML code generation.
- **Multiple Themes & Layouts**: Full support for original themes, layouts (compact/normal), and custom styling parameters.
- **Go Cloud Functions Backend**: Uses a Go runtime for card rendering with minimal cold starts and high performance; Agent and leaderboard services use Node.js Cloud Functions.
- **Original API Compatible**: Maintains the same query parameters and usage as the original project.

## Interface Preview

![Dev Stats Website](./docs/static/websiteIndex.webp)

Share Card

![Dev Stats Share Card](./docs/static/cardShare.webp)

Manual Stats Card Rendering:

![Dev Stats Manual Stats Card](./docs/static/makeStatsCardManually.webp)

## AI Stats Agent

AI Stats Agent is the flagship feature of this project, built on top of large language models (LLMs) and deployed as EdgeOne Makers Node.js Cloud Functions. It provides complete AI capabilities for developer profile analysis, smart README generation, and Stats card recommendations.

### Key Capabilities

#### 🤖 Preset Task Buttons

The Agent panel is driven by **preset buttons** — no free-form prompt input required. Simply enter a username and click the corresponding button; the Agent will automatically run the full analysis pipeline and stream live progress via SSE (Server-Sent Events).

Two preset tasks are available:

| Button | Description |
|--------|-------------|
| **Generate Profile README** | Browse the profile page, read the existing Profile README, and output a ready-to-copy Markdown draft |
| **Recommend Card Recipe** | Analyze public data and generate a Stats card configuration applicable to the manual panel |

During execution, the Agent calls the following tools in sequence:

| Tool | Description |
|------|-------------|
| `browser_fetch` | Browse the user's profile page to gather public signals |
| `inspect_github_user` | Fetch GitHub user data: repositories, languages, activity |
| `inspect_cnb_user` | Fetch CNB user data: projects, organizations, public history |
| `fetch_github_profile_readme` | Read the Profile README as self-introduction context |
| `compose_stats_recipe` | Generate a personalized Stats card recipe |
| `compose_readme_draft` | Output a complete README Markdown draft |

#### 📊 Developer Scoring System

The Agent scores developers across 6 dimensions based on public data (each dimension: 1–20 points):

| Dimension | Description |
|-----------|-------------|
| `maturity` | Account age and profile completeness |
| `original_projects` | Original project quality and star counts |
| `contributions` | PRs, commit volume, and contribution depth |
| `influence` | Stars, forks, and followers |
| `activity` | Recent commit density and engagement |
| `community` | Follower count and community involvement |

The composite score maps to five rating tiers:

| Rating | Score Range | Description |
|--------|-------------|-------------|
| 🔥 **夯** | 90–100 | Industry-leading influence, core technical breakthroughs |
| ⭐ **顶流** | 80–89 | Leading prominent open-source flagship projects |
| 💪 **高级** | 70–79 | Solid engineering depth with moderate influence |
| 😐 **平庸** | 50–69 | Regular commits, lacks high-impact flagship work |
| 🌱 **入门** | 10–49 | New profile, mostly forks or basic demos |

#### 📝 Smart README Generation

In "README mode", the Agent will:

1. Fetch the existing Profile README (GitHub mode)
2. Analyze repository list, language distribution, and contribution history
3. Write a complete personal introduction Markdown (promotional summary + objective evaluation + witty roast)
4. Recommend fitting Stats card combinations and embed them in the README
5. Generate structured profile data: `score`, `badges`, `dimension_scores`, and `top_repos`

#### 🏆 Developer Leaderboard

After each analysis, results are automatically written to KV Blob storage and the global leaderboard is updated:

- Indexes all evaluated developers (GitHub & CNB dual-platform)
- Ranked by composite score descending, showing Top 100
- Displays nickname, avatar, score, rating tier, and tags
- Leaderboard data served via `/agents/leaderboard`, rendered in real-time on the frontend

### Agent API Endpoints

| Endpoint | Description |
|----------|-------------|
| `POST /agents/chat` | Streaming SSE conversation, accepts `{ message, state, history }` |
| `GET /agents/chat?id=...` | Poll session results (for non-streaming use cases) |
| `POST /agents/stop` | Interrupt the current Agent run |
| `GET /agents/leaderboard` | Retrieve the developer leaderboard |
| `GET /agents/profile` | Get cached analysis result for a specific user |

### Maintaining the Agent Skill

`skills/dev-stats-agent/` is the single source of truth for Agent behavior. Platform routing, profile scoring/output, and Stats recipe rules live in its `references/` directory. Run `npm run sync:agent-skill` to generate `agents/chat/_skill.ts`; do not edit the generated file directly.

```bash
npm run sync:agent-skill   # Sync the runtime prompt after editing the Skill
npm run check:agent-skill  # Verify the Skill and generated output are aligned
```

`npm run dev` and `npm run build` sync automatically, while `npm run typecheck` rejects stale generated output. See [`AGENTS.md`](./AGENTS.md) for the complete repository maintenance boundaries.

### Environment Variables (Agent)

The Agent feature requires additional LLM access credentials:

| Variable | Description | Required |
|----------|-------------|----------|
| `OPENAI_API_KEY` | LLM API key (supports any OpenAI-compatible API) | ✅ Required for Agent |
| `OPENAI_BASE_URL` | Custom model API base URL (for third-party or domestic models) | Optional |
| `OPENAI_MODEL` | Model name to use | Optional |

## Quick Start

### Docker and iSrvd

The image serves the UI, Go API and streaming Agent on port `8080`. Mount a persistent volume at `/app/data` to keep SQLite profiles and rankings across releases. See the [Compose template](./deploy/compose.yml) and [deployment guide in Chinese](./deploy/README.md).

### One-Click Deploy

You can deploy via [Tencent EdgeOne Makers](https://pages.edgeone.ai/en) with one click.

Click the button below to deploy:

[![Deploy with EdgeOne Makers](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/pages/new?repository-url=https%3A%2F%2Fgithub.com%2FMintimate%2Fdev-stats)

See [Tencent EdgeOne Makers Documentation](https://pages.edgeone.ai/en/document/product-introduction) for more details.

> **Note**: GitHub cards require `GITHUB_TOKEN`. Prefer a fine-grained PAT with read-only access to public repositories; public CNB data does not require a token. See [Environment Variables](#environment-variables).

### Manual Deployment

1. **Fork this repository**
2. **Configure environment variables** (see [Environment Variables](#environment-variables) below)
3. **Deploy to EdgeOne Makers**:
   - Follow the detailed deployment steps below

## Environment Variables

GitHub cards that use GraphQL require a token. The Agent's public REST queries can run anonymously, and the Star History card always uses anonymous requests. GitHub limits anonymous requests by source IP. Public CNB data does not require a token.

### Required Variables

- **`GITHUB_TOKEN`**: GitHub Personal Access Token
  - Reads public statistics; repository write access and private repository access are unnecessary
  - See [Get GitHub Token](#get-github-token-minimum-permissions) below
  - Optional `GITHUB_TOKEN_1`, `GITHUB_TOKEN_2`, etc. provide fallback tokens for the card service after authentication failures or rate limits; the Agent uses the first configured token. Multiple PATs for one account share its quota and do not increase it ([GitHub rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api))

### Optional Variables

- **`CNB_API_TOKEN`**: CNB access token
  - Public cards use CNB's web JSON endpoints and do not require a token
  - The token is only a fallback for future restricted Open API features and is never sent to public web endpoints
- Other environment variables from the original project: [Original Project Documentation](https://github.com/anuraghazra/github-readme-stats#customization)

### Agent Environment Variables

To use the **AI Stats Agent** feature, you also need to configure LLM credentials:

- **`OPENAI_API_KEY`**: LLM API key (supports any OpenAI-compatible API) ✅ **Required for Agent**
- **`OPENAI_BASE_URL`**: Custom model API base URL, supports third-party or domestic model providers (optional)
- **`OPENAI_MODEL`**: Specifies the model name to use (optional)
- **`PUBLIC_SITE_URL`**: Public HTTPS origin of the deployed site, for example `https://your-project.pages.dev`. Agent-exported Stats cards prefer this configured origin. Without it, only a same-origin browser request is accepted as a safe fallback; configure it in production.

> **Note**: EdgeOne Makers loads environment variables after deployment. After changing environment variables, you need to trigger a new deployment for the changes to take effect.

### TDP OIDC Account Import (Optional)

When configured, the AI analysis panel shows a “Get accounts from TDP” shortcut. It uses a one-shot OIDC flow to read the GitHub and CNB usernames linked to the user's `tdp.fan` account and prefill the analysis target. It does not create an application login session or persist OIDC tokens.

- **`TDP_OIDC_CLIENT_ID`**: Client ID issued by the TDP Open Platform
- **`TDP_OIDC_CLIENT_SECRET`**: Client Secret issued by TDP; configure it only on the server
- **`TDP_OIDC_COOKIE_SECRET`**: Independent random value of at least 32 characters for signing short-lived OIDC cookies
- **`TDP_OIDC_ISSUER`**: Optional; defaults to `https://tdp.fan/oidc`
- **`TDP_OIDC_REDIRECT_URI`**: Optional; defaults to `/api/auth/tdp/callback` under `PUBLIC_SITE_URL`

Register the exact production callback URL in TDP:

```text
https://your-domain.example/api/auth/tdp/callback
```

For local development, register `http://127.0.0.1:8088/api/auth/tdp/callback`. Generate a separate cookie secret with `openssl rand -base64 32`. The app requests only the `openid tdp:social` scopes and validates Authorization Code flow, PKCE S256, `state`, and `nonce`.

## Cache Strategy

This project returns `Cache-Control` headers from the functions and configures Pages caching for the main card endpoints in `edgeone.json`:

- `/api`: cached for 1 day by default
- `/api/top-langs`: cached for 6 days by default
- `/api/pin`: cached for 10 days by default
- `/api/gist`: cached for 2 days by default
- `/api/wakatime`: cached for 1 day by default
- `/api/streak` and `/api/contribution-calendar`: cached for 12 hours by default
- `/api/recent-activity`: cached for 1 hour by default
- `/api/profile-summary`, `/api/repo-languages`, and `/api/org`: cached for 1 day by default
- `/api/star-history`: successful responses set a 1-day default via `Cache-Control`. Error responses specify `no-store`.

Each Star History request that reaches the Go function checks GitHub repository metadata once to confirm the repository is still public. Each Go process keeps complete star histories in memory by GitHub repository ID for 5 minutes, up to 32 repositories. Concurrent cache misses for the same repository in that process share one paginated fetch. Light and dark themes and other styles reuse the same history data.

Status endpoints are not configured for platform caching, so PAT health and availability checks do not get cached for too long. High-traffic public instances can still place EdgeOne CDN / Cloudflare or another CDN layer in front of the custom domain for more cache control, purge support, and observability.

For example: I use EdgeOne site acceleration in front of EdgeOne Makers for extra CDN cache control:

![Configure origin site as EdgeOne Makers](./docs/static/CdnOriginToCdnConfig.webp)

Corresponding cache rules:

![Configured origin rules](./docs/static/OriginRulesConfig.webp)

## Technical Architecture

This project is a full-stack Web application:
- **Frontend Interface**: Built with React, offering card previews, Stats Agent chat, code generation, and global leaderboards.
- **Agent and Business Services (TS/Node.js)**: Located in the `agents/` directory, deployed as Cloud APIs via EdgeOne Makers, handling OpenAI/LLM API calls, SSE streaming responses, and KV cache/leaderboard read/write operations. Built-in trusted avatar proxy resolves frontend cross-origin limitations.
- **Card Rendering Engine (Go)**: Located in `cloud-functions/internal`, uses Go to implement ultra-fast SVG rendering, perfectly compatible with original project parameters, and adapted for the CNB platform.

**Card endpoints currently covered by the Go rendering engine:**

- `/api` - GitHub Stats Card
- `/api/top-langs` - Top Languages Card
- `/api/pin` - Repository Pin Card
- `/api/gist` - Gist Card
- `/api/wakatime` - WakaTime Stats Card
- `/api/streak` - Contribution Streak Card
- `/api/profile-summary` - Developer Profile Summary Card
- `/api/contribution-calendar` - Contribution Calendar Card
- `/api/recent-activity` - Recent Public Activity Card
- `/api/repo-languages` - Repository Languages Card
- `/api/star-history` - Public GitHub Repository Star History Card
- `/api/org` - GitHub Organization Stats Card
- `/api/status/up` - PAT availability check
- `/api/status/pat-info` - PAT status details

Go Cloud Functions is now the primary implementation, and Node Functions have been removed. The current Go version prioritizes core data and SVG output while continuing to match common themes, layouts, and display parameters from the original project.

### CNB Data Source

Add `platform=cnb` to a card URL to use CNB. GitHub remains the default, so existing URLs do not change.

```md
![CNB Stats](https://your-domain.example/api?platform=cnb&username=yourusername&show_icons=true)
![CNB Languages](https://your-domain.example/api/top-langs?platform=cnb&username=yourusername&layout=compact)
![CNB Repo](https://your-domain.example/api/pin?platform=cnb&username=yourusername&repo=group/repository)
```

CNB currently supports `/api`, `/api/top-langs`, `/api/pin`, `/api/streak`, `/api/profile-summary`, `/api/contribution-calendar`, `/api/recent-activity`, and `/api/repo-languages`. Gists, star history, and organization stats are GitHub-only. CNB reports primary and secondary languages. Language cards count how many repositories use each language.

## Get GitHub Token (Minimum Permissions)

Use a **fine-grained PAT with public repository access and no additional permissions** by default:

1. Create a dedicated token in [Fine-grained personal access tokens](https://github.com/settings/personal-access-tokens/new) and set an expiration date.
2. Set `Repository access` to `Public repositories only`; do not select private repositories.
3. Add no repository, organization, or account permissions. Keep GitHub's built-in read-only access to public resources.
4. Save the token as the server-side `GITHUB_TOKEN` environment variable in EdgeOne Makers. Keep it out of frontend code and static deployment directories.

GitHub grants fine-grained PATs read access to all public repositories. Public statistics in this project do not require `repo` or `read:user`. See [PAT management](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and [GraphQL authentication](https://docs.github.com/en/graphql/guides/forming-calls-with-graphql).

If you must use a Classic PAT, GitHub's GraphQL documentation calls for `public_repo` to access public repositories. This scope also grants public repository write access, so prefer the fine-grained option above. Do not grant full `repo`, organization administration, or `gist` write access. Consider `read:user` separately only if private/internal contribution statistics are needed, subject to GitHub's visibility settings; public statistics do not require it. See [scope definitions](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and [contribution fields](https://docs.github.com/en/graphql/reference/users#contributionscollection).

If a deployment exposed `/.env`, immediately revoke and replace every credential it contained, including GitHub PATs, LLM API keys, OIDC client secrets, and cookie secrets. Deleting the file or redeploying does not invalidate old credentials. Update the platform environment variables, redeploy, and purge cached sensitive files and any older deployments that remain accessible.

This hardening leaves the Blob store name, keys, JSON structure, and cache read/write logic unchanged. Existing profiles and rankings retain their original behavior. Public-resource filtering applies to subsequent GitHub API collection; it does not automatically sanitize historical caches. If a historical result is confirmed to contain private data, clear and regenerate that user’s affected data.

## Deploy to EdgeOne Makers

1. Log in to Tencent EdgeOne console and create a new Pages project
2. Select GitHub as the code source and link this repository, using `npm run build` as the build command and `dist` as the static output directory
3. Set `GITHUB_TOKEN` to the GitHub Token obtained in the previous step in the project's environment variables
4. Since EdgeOne Makers loads environment variables after deployment, you need to trigger another deployment after configuration for the variables to take effect

For local deployment, use `edgeone makers deploy --name dev-stats` so the CLI builds before publishing. Do not pass `.` or the project root, or upload the source directory as static files. `.gitignore` cannot prevent a static server from serving files already published. `npm run build` checks `public/` and `dist/` before and after building and rejects environment files, source directories, private keys, source maps, and symlinks; the middleware also blocks sensitive paths on every route. After `edgeone makers build`, run `npm run check:deployment` to additionally check the generated static artifacts and middleware coverage.

The verified EdgeOne CLI 1.6.42 local development middleware behaves differently from production, so local responses alone do not validate production protection. Check the generated deployment before publishing, then verify that sensitive paths such as `/.env` and `/.git/config` return 404.

## Usage

After deployment, visit your EdgeOne Makers domain to see the usage documentation. The API interfaces are fully compatible with the original project.

### Available Endpoints

- `/api` - GitHub Stats Card
- `/api/top-langs` - Top Languages Card
- `/api/pin` - Repository Pin Card
- `/api/gist` - Gist Card
- `/api/wakatime` - WakaTime Stats Card
- `/api/streak` - Contribution Streak Card
- `/api/profile-summary` - Developer Profile Summary Card
- `/api/contribution-calendar` - Contribution Calendar Card
- `/api/recent-activity` - Recent Public Activity Card
- `/api/repo-languages` - Repository Languages Card
- `/api/star-history` - Public GitHub Repository Star History Card
- `/api/org` - GitHub Organization Stats Card

For detailed parameters, please refer to the [original project documentation](https://github.com/anuraghazra/github-readme-stats/blob/master/readme.md).

### GitHub Repository Star History

Choose the repository Star History card in the manual editor or call `/api/star-history?username=OWNER&repo=REPO` with the repository owner and name. Set `theme` to a palette such as `catppuccin_mocha` or `catppuccin_latte`. DevStats calls the [GitHub star history API](https://docs.github.com/en/rest/activity/starring#get-repository-star-history) anonymously for public repositories. The curve groups stars that are still active by the date they were added.

## Example Cards

Copy the following code to your README file (replace with your domain and username):

```md
![GitHub Stats](https://your-project.pages.dev/api?username=yourusername&show_icons=true)
![Top Languages](https://your-project.pages.dev/api/top-langs?username=yourusername&layout=compact)
![Star History](https://your-project.pages.dev/api/star-history?username=yourusername&repo=yourrepo&theme=catppuccin_mocha)
```

For more styling and parameter configurations (environment variables), please refer to the [original project documentation](https://github.com/anuraghazra/github-readme-stats#customization).

## Related Links

- [Original Repository](https://github.com/anuraghazra/github-readme-stats) - anuraghazra/github-readme-stats
- [ghfind](https://github.com/hikariming/ghfind) - Inspiration for AI Stats Agent developer profile analysis
- [EdgeOne Makers Documentation](https://pages.edgeone.ai/en/document/product-introduction)
- [EdgeOne Makers Console](https://console.cloud.tencent.com/edgeone/pages)

## License

This project is open-sourced under the MIT license based on the original project. See [LICENSE](LICENSE) file for details.
