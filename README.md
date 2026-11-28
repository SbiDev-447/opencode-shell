# OpenCode Usage Sidebar

A TUI-only OpenCode plugin that appends a compact usage block to the existing
sidebar. It shows official Go usage windows, any official Console budgets, the
availability of a Zen usage report, and cache-hit percentages for the latest
assistant reply and the current session.

The plugin appends to `sidebar.content`; it does not replace or remove the
sidebar content provided by OpenCode or other plugins.

## Supported versions

| Component | Version |
| --- | --- |
| OpenCode | 2.4.2 (target version; newer versions unverified) |
| `@opencode/plugin` | `>=2.4.2` (host-provided peer) |
| `@opentui/core`, `@opentui/solid` | `>=0.8.0` (host-provided peers) |
| `solid-js` | `>=1.9.0` (host-provided peer) |
| Node.js, local development only | `>=22.12.0` |

The plugin targets the OpenCode v2 TUI plugin API and uses the generated
`context.client.experimental.usage.limits(...)` call for Go usage. That endpoint
is experimental, so response shapes may change between OpenCode releases. Newer
OpenCode versions may work but have not been verified.

`@opencode/plugin`, `@opentui/core`, `@opentui/solid`, and `solid-js` are peer
dependencies supplied by the OpenCode host. Do not bundle duplicate copies of
these runtime packages into the plugin.

## Install and load in the TUI

This is a local TypeScript TUI plugin. There is no build step: OpenCode loads
`src/tui/index.tsx` through `exports["./tui"]` in `package.json`.

TUI-only local plugins are loaded from the **global** OpenCode CLI configuration
at `~/.config/opencode/cli.json`, not from a project-local `cli.json`. Add the
plugin directory to the top-level `plugins` array:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    "/absolute/path/to/PluginsForOpencode-usage-sidebar"
  ]
}
```

The entry must be an absolute path to the directory that contains this
`package.json`; it is not a path to an individual `.tsx` file. Keep the rest of
your existing global configuration unchanged.

Local `.tsx` edits hot-reload in the TUI. When the entrypoint is replaced,
OpenCode runs its cleanup routine, which stops polling and aborts in-flight
requests before mounting the new version.

OpenCode v2.4.2 watches a valid `cli.json` and applies configuration changes
live, so no restart is normally required. Restart the TUI only if a
configuration or runtime limitation prevents the saved change from being
applied.

### Disable or remove

To disable the plugin while keeping the directory entry, append its plugin ID
(after the directory path) with a leading minus sign:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    "/absolute/path/to/PluginsForOpencode-usage-sidebar",
    "-usage-sidebar"
  ]
}
```

Use the plugin ID `usage-sidebar`, not the package name
`opencode-usage-sidebar`. To remove the plugin completely, delete both entries
from the array.

## What the sidebar shows

```text
Usage
Go
5h window: 12.3% used · resets 2026-11-27 20:00Z
Weekly: 24.0% used · resets 2026-12-01 00:00Z
Monthly: 41.5% used · resets 2026-12-31 00:00Z
Console budget team: $4.00 / $20.00 (combined, all) · resets 2026-12-01 00:00Z
Zen: not available
Cache hit latest reply: 70.0%
Cache hit session: 62.5%
[refresh]
```

The view also has explicit loading, stale, unavailable, and error states. A
failed refresh keeps the last successful provider snapshot and labels it
`(stale)` with its last-updated timestamp. `[refresh]` is a mouse control.

## Data sources and limitations

### Go usage

Go windows come from the local OpenCode client through
`context.client.experimental.usage.limits({ location })`. The adapter expects
the rolling five-hour, weekly, and monthly meters when present, including the
percentage used, an optional limit-reached flag, and an optional reset time.

- The endpoint is experimental and workspace/location dependent. A workspace
  without Go usage, a missing `go` object, malformed fields, or a failed request
  is treated as a normal unavailable or error state rather than invented data.
- Console budgets returned in the same response are shown separately as
  **Console budget** entries with their identifier, spend, limit, scope,
  coverage, and reset time when available. Budget identifiers are stripped of
  control/ANSI sequences and capped at 80 characters, and only the documented
  `scope` and `coverage` values are displayed.
- When a response contains Console budgets but no Go windows, the budgets stay
  visible and the Go allowance is explicitly reported as `Go: not available`.
- A Console budget is a spend limit. It is **not** a Go credit, Go account
  balance, or wallet balance. The plugin never presents it as one.
- The plugin never reads credential files or asks for an API key. Requests are
  made through the host-provided OpenCode client.

### Zen usage

The documented Zen usage export (`7d`, `30d`, and `90d`) requires a Console
`oc_sk_...` API key with Usage Read permission. The documented TUI plugin
context does not provide a way to supply that key, and this plugin deliberately
does not read secrets or call private OpenChamber endpoints. The current adapter
returns `unavailable` without making any request; `30d` is only the intended
report range if a documented, secret-free route becomes available. Zen
therefore displays `Zen: not available`.

If such a route is added, the adapter can be extended to show the official
report. Until then, no Zen report or balance is fabricated.

### Cache-hit percentages

Cache metrics come from OpenCode session and assistant-message token data:

- **Latest reply** uses the most recent assistant message with token usage.
- **Session** uses the accumulated token usage reported for the current
  session.

Both values refresh from OpenCode events as messages complete. On first mount,
the plugin reads the current session and recent assistant messages to seed the
values.

## Refresh behavior

- Provider usage is refreshed every **180 seconds while the sidebar is
  mounted**. When the sidebar is hidden or unmounted, OpenCode disposes the
  component, the interval is cleared, and in-flight requests are aborted.
- When the sidebar opens or remounts, a provider snapshot younger than
  **15 seconds** is reused instead of fetching again. An older snapshot is
  restored as `(stale)` and triggers an immediate refresh.
- The `[refresh]` control forces a refresh of both providers. Concurrent
  refreshes are coalesced into one request.
- Failed refreshes retain the previous successful data as `(stale)` and keep its
  original last-updated timestamp, even when that snapshot is older than the
  15-second reuse window; successful refreshes replace both the displayed data
  and the in-memory snapshot.
- An authoritative `unavailable` response clears that provider's cached
  snapshot, so a remount cannot restore older data as current.
- Cache values update independently from provider polling, so unavailable Go or
  Zen data never hides the cache metrics.

## Cache-hit formula

Cache hits use cache reads as a share of prompt tokens:

```text
cache.read / (input + cache.read + cache.write) * 100
```

Output and reasoning tokens are intentionally excluded. The denominator is the
reported input plus cache-read plus cache-write tokens.

A missing token record or a zero denominator displays `—`. A reported `0.0%` is
also possible when the provider reports no cache reads; the label reflects the
reported usage rather than claiming that caching is unsupported.

## Local development

Install dependencies only if they are not already present, then run the local
checks:

```sh
pnpm install
pnpm test
pnpm typecheck
```

The direct binary equivalents, which do not invoke a package manager, are:

```sh
./node_modules/.bin/vitest run
./node_modules/.bin/tsc --noEmit
```

Other scripts:

```sh
pnpm test:watch
```

There is no build step, linter, or formatter configured. The entrypoint is
loaded as TSX by the host.

The headless TUI smoke test uses OpenTUI's `testRender` and is gated on
`process.versions.bun`. It therefore runs under Bun `>=1.3.14`, or the embedded
Bun in the OpenCode binary, and ordinary Node.js runs skip it. OpenTUI's native
library also declares Node.js `>=26.4.0` support, but this test's Node gate is
not enabled or verified. Run the smoke with a supported Bun runtime:

```sh
bun ./node_modules/vitest/vitest.mjs run src/tui/UsageSidebar.test.tsx
```

If only the OpenCode binary is installed, its embedded Bun can run the same
command:

```sh
BUN_BE_BUN=1 opencode ./node_modules/vitest/vitest.mjs run src/tui/UsageSidebar.test.tsx
```

Ordinary Node.js runs skip only that headless TUI smoke and still run the
remaining tests, including on Node.js versions that may otherwise satisfy
OpenTUI's native requirement. Enabling the Node gate would require a code change
and verification first.

Tests run with mocked OpenCode contexts and token data. They do not read
credentials, call provider APIs, or start a model request.

## Troubleshooting

- **The sidebar block does not appear:** confirm the plugin directory is listed
  in the global `~/.config/opencode/cli.json` under `plugins`, that the path is
  absolute and points to this directory, and that the file is valid and saved.
  OpenCode v2.4.2 normally applies valid configuration changes live; restart the
  TUI only if the change is not picked up.
- **`Go: not available`:** the experimental usage endpoint returned no usable
  Go allowance windows for the current workspace/location, or the workspace has
  no Go usage to report. Console budgets from the same response may still be
  shown separately.
- **`Zen: not available`:** expected with the documented TUI authentication, as
  described above.
- **Both cache values show `—`:** no assistant token data or accumulated session
  token data is available yet, or the prompt-token denominator is zero.
- **Values are labeled `(stale)`:** the most recent refresh failed or the cached
  snapshot is older than the 15-second reuse window, so the last successful
  snapshot is retained and timestamped while a refresh runs.
