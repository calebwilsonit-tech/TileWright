# Tilewright MCP

A local AI client can use the tools in Tilewright’s assistant against the open project. The client can inspect the current scene, build 3D nodes, edit project files and TypeScript behaviors, run Play, send game input, and see the viewport and game state.

Start Tilewright with `--enable-mcp`, then open your project. You can add the flag to a desktop shortcut. Tilewright opens the Assistant panel when the client proposes a change. Use **Apply** or **Reject** there. Scene changes can be undone with **Undo this** on their proposal card or the usual editor Undo command. File edits have an undo on their proposal card.

## Generate and optimize models

Use a live editor session. Start with `local_3d_status` and `blender_status`. Request `install_blender` if needed.
The optional `install_local_3d` takes no arguments. A person must also accept the licences in the editor's
separate window. There is no consent parameter. A rejected or missing installation leaves Code available.

- Call `generate_asset` with `{"method":"code","kind":"character","name":"keeper","prompt":"green elf"}`.
- For free-form generation use `{"method":"local","kind":"prop","name":"jar","drawing":"art/jar.png"}`.
  Add a prompt to use the drawing as a style reference.
- For a person use `{"method":"local","kind":"character","name":"ann","prompt":"a woman of forty with short red hair, wearing a green coat"}`.
  It has a generated face, hair and body, 52 face shapes and three clips. `read_model_recipe` lists its face sliders and
  `edit_model` turns them, for example `{"model":"assets/models/ann.glb","changes":{"face.jawWidth":1.05}}`.
- Call `reduce_model` with `{"model":"assets/models/jar.glb","name":"jar-small","kind":"prop","use":"background","lods":[1,0.4,0.12]}`.

Installation, generation and reduction return after the request is queued. Poll `local_3d_status` for the
running step, final paths or failure. Use `cancel_3d_job` to stop the project's job. To resume a download,
request installation again. `uninstall_local_3d` asks the person before removing managed files.
See [asset tools](asset-tools.md) for hardware, license restrictions and supported shapes.

## Installed app

Find `resources/tilewright-mcp.cjs` beside the installed editor executable. The script runs under Node.js 20 or later. It also runs under the installed editor executable with `ELECTRON_RUN_AS_NODE=1`.

- **Linux tar.gz**. Extract the install and use its `resources/tilewright-mcp.cjs`.
- **Linux AppImage**. Launch the AppImage with `--enable-mcp`. To get a stable path to the stdio script, run `./Tilewright-linux.AppImage --appimage-extract 'resources/tilewright-mcp.cjs'` and point the client at the script under `squashfs-root/resources`. Replace the script when updating Tilewright.
- **Windows**. Use `resources\tilewright-mcp.cjs` under the installation folder selected by the installer, or under the extracted ZIP. Start the app with `& 'C:\path\to\Tilewright.exe' --enable-mcp` in PowerShell.

The stdio script discovers the running editor using the current OS account. On Linux it looks under `${XDG_CONFIG_HOME:-$HOME/.config}/Tilewright/mcp`. On Windows it uses `%APPDATA%\Tilewright\mcp`. Each editor writes its own `session-<pid>.json` and removes it on normal shutdown. If several editors are running, pass `--session` and the file for the editor you want. Reconnect your MCP client after restarting the editor.

For an editor started with `--user-data-dir=/path/to/profile`, use `--session /path/to/profile/mcp/session-<pid>.json`. The filename uses the editor's process ID.


## Claude Code

Use the absolute path to your script. The command also works in PowerShell with Windows paths.

```sh
claude mcp add --scope user --transport stdio tilewright -- node "/path/to/resources/tilewright-mcp.cjs"
claude mcp list
```

You can use the bundled executable on Windows by adding `--env ELECTRON_RUN_AS_NODE=1` before `--transport` and replacing `node` with the absolute path to `Tilewright.exe`. Use `/mcp` in Claude Code to reconnect after changing which plugins the project uses. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp)

## Codex

Use the Codex CLI or add the server to your user `config.toml`.

```sh
codex mcp add tilewright -- node "/path/to/resources/tilewright-mcp.cjs"
codex mcp list
```

Allow time for you to review and approve a request in the editor.

```toml
[mcp_servers.tilewright]
command = "node"
args = ["/path/to/resources/tilewright-mcp.cjs"]
tool_timeout_sec = 240
```

For the bundled Windows executable, use single-quoted paths in TOML and set the environment variable for this server only.

```toml
[mcp_servers.tilewright]
command = 'C:\path\to\Tilewright.exe'
args = ['C:\path\to\resources\tilewright-mcp.cjs']
tool_timeout_sec = 240

[mcp_servers.tilewright.env]
ELECTRON_RUN_AS_NODE = "1"
```

[Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## Source checkout

Run `npm run build -w @tilewright/editor`. Start the editor using the local Electron binary and a known profile.

```sh
./node_modules/.bin/electron packages/editor --enable-mcp --user-data-dir="$PWD/.mcp-profile"
codex mcp add tilewright -- node "$PWD/packages/editor/dist/main/tilewright-mcp.cjs" --session "$PWD/.mcp-profile/mcp/session-<pid>.json"
```

## Using the tools

- Call `project_overview` to find the active scene and `get_plugin_assistant_notes` to read instructions from enabled plugins. Use `list_3d_nodes` to inspect IDs and parenting, and `get_3d_look` to see the environment and materials.
- Use `create_3d_node` and `update_3d_node` for transforms, primitive or imported meshes, materials, lights, cameras, bodies, colliders and vehicle settings. 3D coordinates use Y up. Child transforms are relative to the parent.
- Use `video_to_animation` to convert a project `.mp4` or `.webm` video into a trimmed, seamlessly looped `.mocap.json` animation clip (with optional `startSec`/`endSec`, `autoTrimLoop`, `crossfadeSec`, `mode`, `fps`, and `target` 3D character node assignment with approval & undo).
- Use `list_garments`, `make_garment` and `fit_garment` for clothes, and `update_3d_node` with `mesh.outfit` (the whole list of `.garment.json` files) to put them on or take them off.
- Use `write_script` for game behaviors. `typecheck_scripts` checks TypeScript against the engine API without running it. Other project text has `read_project_file` and `write_project_file`. Engine-managed files use their dedicated editor tools.
- Use `start_play`, `send_game_input`, `get_game_state`, `read_console` and `stop_play` to exercise the game. `screenshot` returns the visible viewport as a PNG. Use `view: "window"` to include panels and overlaid game UI.
- Use `save_scene` to write the edited scene to disk.

## Permissions

The editor binds its private bridge to loopback and generates a session token on launch. The token lives in the profile’s user-only MCP directory. Keep the launcher under the same OS account as the editor. No key or token goes in client configuration.

Live edits, deletes and code execution use the editor’s human approval cards, even if the built-in assistant is set to run ordinary edits automatically. **Look only** blocks changes and **Plan first** requires a plan before editing. A plan belongs to the client that submitted it. Each external plan change has its own approval and undo where supported. Play and script execution also respect project script trust. File tools work inside the open project and honor its assistant deny patterns. Generic file edits refuse dot-prefixed paths and require explicit approval for scripts and manifests. A request cancelled before approval cannot apply its pending proposal.

## Headless inspection

Configure the same stdio script with `--project /absolute/path/to/project` to inspect saved files while the editor is closed. It supports project overview, folder listing, text and script reads, and the saved start scene’s 3D nodes and environment. Start the live editor for approvals, mutations, simulation, and screenshots.
