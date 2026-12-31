# dsh-multi-workspace

> Version: `0.2.1`


Multi-folder workspaces for DeepSeek Harness 0.4. A workspace keeps its main folder and can carry additional folders in the official workspace environment. The host's session environment registers those folders as session write roots, so the file tools and the shell reach every folder under the same workspace.

Requires DSH `>= 0.4.0-rc.1` and Node.js `>= 20`. The plugin core is platform-neutral; the legacy ACL cleanup script is Windows-only.

## Install

```bash
# from a checkout or local directory
pnpm add D:/path/to/dsh-multi-workspace

# or from a packed tarball
pnpm pack
pnpm add ./kittensleepwalk-dsh-multi-workspace-0.2.1.tgz
```

The package ships a `cordis.patch.yml` bundle. Add `@kittensleepwalk/dsh-multi-workspace` to `dsh.profile.bundles` in the profile and restart DSH. The profile dependencies entry must point at this package (`link:` is supported).

## What changed in DSH 0.4

DSH 0.4 stores workspace folders in `workspaceRegistry.environments.resources`; the first resource is the main folder. `dsh-session-environment` reads that environment during a session and grants the folders to the sandbox. The plugin therefore no longer changes Windows ACLs, sandbox policies, filesystem methods, or the model prompt.

The host half provides only what the official layer does not:

- migrates the 0.3 `multi-workspace/config.json` folder list and pinned paths into official environments and workspace ids;
- keeps the workspace pin order across restarts and applies it with `workspaceRegistry.insertBefore`; dragging inside the pinned area updates the saved order;
- serves a fallback route for opening all folders when the official open-in-app launcher is unavailable;
- archives every session in a workspace, asking the registry to stop busy sessions.

## Workspace menu

The workspace row context menu is normalized to seven visible entries. The same menu opens from the row's three-dot button. The pinned area is shown in the UI as the favorites area. Its two pin entries switch with the workspace's current pinned state: the first row shows Add to favorites with an up arrow and a top bar outside the area, and Remove from favorites with a down arrow and a bottom bar inside it; the second row uses a pin icon in both states.

| Entry | Behavior |
| --- | --- |
| Rename | Renames the workspace through the official workspace service. |
| Open folders | Opens the main folder and every additional folder in the folder manager selected in DSH's open-in-app preferences. |
| Pin action (outside the favorites area) | Add to favorites adds the workspace to the favorites area at its top; Top of normal keeps the workspace out of favorites and places it first in the normal area. |
| Pin action (inside the favorites area) | Remove from favorites removes the workspace from the favorites area and places it first in the normal area; Top of favorites only reorders within the favorites area and puts the workspace first there without adding another pinned layer. |
| Workspace settings | Opens the official Edit project dialog when the host provides that menu action; otherwise opens the plugin's own folder dialog. |
| Archive workspace | Archives every session in the workspace. A busy workspace is retried with activity stopped; sessions that still fail are reported in `skipped`. |
| Delete workspace | Uses the official workspace delete action. |

Dragging inside the favorites area changes and saves the pinned order without changing membership; a drag that leaves the favorites boundary is snapped back. Dragging outside the favorites area keeps its relative order within the normal area.

The plugin hides unrelated entries that other plugins contribute to the workspace menu and keeps the official Rename, Edit project, and Delete actions only when they can be identified. If the menu cannot be rewritten into seven rows after three attempts, it falls back to appending Open folders and Workspace settings while leaving the other entries visible.

## Data and migration

State lives in `<DSH_HOME>/multi-workspace/config.json`:

```json
{
  "version": 2,
  "workspaces": {},
  "pinnedWorkspaceIds": ["workspace-id"],
  "legacyPinnedPaths": []
}
```

- Folder membership is no longer stored in this file. It is read from and written to the official workspace environment. The plugin's own dialog and the official Edit project dialog edit the same environment.
- On startup the plugin matches a legacy `workspaces` key (the old main-folder path) to a workspace's default environment and copies the legacy extra folders that still exist. Missing folders are skipped.
- Legacy `pinned` paths are converted to workspace ids. The legacy fields are cleared after a successful pass. A failed pass leaves the legacy data in place for the next startup.
- `pinnedWorkspaceIds` lists the members of the favorites area; its order is the display order inside that area. The first sync after startup follows the saved order; a later drag inside the favorites area writes the registry order back to that field.
- The main folder is always the first environment resource. A folder that is already present is not added twice, and the main folder cannot be removed.
- The plugin never edits workspace folders directly on disk; all membership changes go through `workspaceRegistry.environments.setResources` or the official workspace client service.

## HTTP routes

Host routes accept loopback requests only and are served through DSH's web server.

| Route | Method | Purpose |
| --- | --- | --- |
| `/dsh-multi-workspace/menu/open-all` | POST | Fallback: open every live folder with the platform file manager. |
| `/dsh-multi-workspace/menu/pin` | POST | Run a pin action for `{workspaceId}` or a legacy `workspace` path; `action` is `enter`, `leave`, `pinned-first`, or `unpinned-first`, and omitting it keeps the legacy toggle behavior. |
| `/dsh-multi-workspace/menu/pinned` | GET | Adopt the order produced by dragging inside the favorites area, keep the pinned block at the top, and return the pinned ids and workspace summaries. |
| `/dsh-multi-workspace/menu/archive` | POST | Archive all sessions of a workspace. |
| `/dsh-multi-workspace/health` | GET | Report platform, config path, home, config version, pinned count, and migration state. |

Errors use `{ "ok": false, "error": "code", "message": "..." }`. Common codes are `forbidden` (non-loopback request), `workspace-unknown`, `no-folders`, `registry-unavailable` (HTTP 409), and `bad-request`.

## Interaction with the official environment

Folders added or removed in Workspace settings become active for the workspace environment at once in the registry. A session reads its environment at the start of a step, so a running session picks up the change on its next step. Existing sessions of the workspace share the default environment; sessions with their own environment are not rewritten by this plugin.

The host's native folder permissions still apply. A folder that DSH cannot access remains in the environment but the official layer will report or skip it; the plugin's dialog lists unavailable directories reported by the client workspace service.

## Legacy ACL cleanup

DSH 0.4 no longer creates per-folder Windows ACL grants. Machines that ran the 0.3 plugin may still carry grants from that version. `tools/acl-cleanup.mjs` remains for that purpose and takes the old install directory and home directory; it is not loaded by the plugin at runtime. Read its header before using it. On 0.4 the plugin clears `workspaces` after migration, so run the cleanup before upgrading if old grants need to be revoked.

## Tests

```bash
node --test test/host-0.4.test.mjs
node --check lib/index.js
node --check lib/client.js
```

The host test uses a fake workspace registry and web server. It covers legacy folder and pin migration, pin toggling, the four favorites-area actions, adoption of a drag inside the favorites area and snap-back across the boundary, archive retry with `stopActivity`, and the health response. The client test covers settings copy, menu labels, and icon definitions; client DOM behavior is validated in a running DSH 0.4 instance.

## Verification status

The host test covers migration and routes with in-memory replacements for the official registry, environment store, and web server. Client DOM rewriting, the official Edit project dialog, and open-in-app launching depend on a running DSH 0.4 GUI and are not covered by automated tests.

## License

MIT
