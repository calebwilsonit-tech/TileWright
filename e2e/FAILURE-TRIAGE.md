# Headless test triage, 2026-12-27

The reference run reported 62 passed, 57 failed and 2 skipped. After building,
with `ELECTRON_RUN_AS_NODE` removed, `TMPDIR` in this worktree and CI snapshot
updates disabled, the full headless run reported 85 passed, 25 failed and 13
skipped. Eleven additional skips are compatibility pictures: no Linux golden
images are committed. The live assistant and packaged export tests also skipped.
A separate keyring experiment briefly overlapped this run and used the same
TMPDIR; recheck affected timing-sensitive tests separately. The first failure in
a test can mask further failures.

Six stale-test failures were fixed and passed on individual recheck: M3 build,
M3 UI, M5 prefabs, both menu recordings and the plugin examples. The tool-panel
layout and product name changed, while the menu recording needed exact expected
defaults for five newly introduced settings.

Thirteen failures require secure key storage, which Electron reported as
unavailable: M11 assistant; M14 assistant story; M15 assistant tools; P2
assistant; all four P3 assistant tests; P4 assistant diagnostics, drawing,
files and plan; and the P4 provider-key security test. An isolated GNOME
keyring was accessible to `secret-tool`, but Electron still refused key
storage. These failures do not test the rest of the assistant behavior.

M12 export could not create a ZIP because `zip` is absent from PATH. M13
acceptance could not find `dungeon-built-linux.png` in CI mode. These are test
environment/baseline gaps, not passed coverage.

The remaining failures observed in the full run were:

- M14 tutorial: a Dockview sash intercepted the Finish button. The tutorial
  overlay is positioned in `packages/editor/src/renderer/styles.css:1415`.
- P2 point-and-click: the editor mode toolbar intercepted the game's Use
  button (`packages/editor/src/renderer/panels/ViewportPanel.tsx:163` and
  `packages/editor/src/renderer/styles.css:2084`).
- P3 plugin versioning: syncing a source folder can overwrite the old version's
  manifest (`packages/editor/src/main/plugins.ts:62`); the list then hides that
  version because its manifest no longer matches the version folder (`:129`).
- P2 logic: after play, the graph panel intercepted the selected Wait node's
  click. The graph canvas clips overflow (`packages/editor/src/renderer/styles.css:1541`);
  whether the test should pan the canvas or the editor should keep the node
  accessible remains unresolved.

All four interaction and plugin-version failures reproduced on a separate run
without the overlapping keyring experiment.

The compatibility suite's 18 remaining failures are documented in
`compat/README.md`; newly exporting an older project now adds a branding splash.
The 3D template traces do not constitute visual rendering coverage.
