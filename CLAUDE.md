# prosefix — instructions for Claude

## Never leave known bugs

A known bug is fixed before the work is called done. That includes bugs a review finds, bugs found while
working on something else, and regressions a fix introduces. Don't park them as "minor", "deferred",
"out of scope" or "ship and fix later", and don't let a process limit (a review-round cap, "one fix wave")
stand in for fixing. If a fix needs the user's decision, ask; don't ship around it.

## Test in real Obsidian

Unit tests can't see Obsidian's CSS, theme variables, its own markdown decorations or the plugin lifecycle. Anything
the user sees (rendering, styles, live preview / source / reading view, modals, commands) is checked in the
sandbox before it's called fixed, and a bug the user reports is reproduced there first. Use the
`obsidian-plugin-sandbox` skill if it's available; this section is enough without it.

The sandbox is a separate Obsidian instance (`--user-data-dir=.obsidian-sandbox/app-data`) with a throwaway vault
(`.obsidian-sandbox/vault`) where prosefix is the only community plugin, linked to this repo's build. It runs
next to the user's Obsidian. Never quit, open or otherwise touch the user's Obsidian or vaults, and never use
`obsidian://` links (they reach the user's instance).

```bash
npm run build                                   # the vault links main.js / styles.css / manifest.json
npm run sandbox start                           # first run sets up; prints Obsidian version + plugins
node scripts/obsidian-sandbox/cdp.mjs open 'Welcome.md'
node scripts/obsidian-sandbox/cdp.mjs mode reading         # live | source | reading
node scripts/obsidian-sandbox/cdp.mjs size 2400 1400      # resize the sandbox window
node scripts/obsidian-sandbox/cdp.mjs keys 'abc{Backspace}'   # real key events into the focused editor
node scripts/obsidian-sandbox/cdp.mjs eval '<js>'          # `app`, `require` are globals; JSON result
node scripts/obsidian-sandbox/cdp.mjs shot .obsidian-sandbox/shot.png   # then Read the PNG
node scripts/obsidian-sandbox/cdp.mjs logs 3000 '<js>'     # console + uncaught errors
npm run sandbox reload                          # after each rebuild
npm run sandbox stop                            # when done (reset deletes the sandbox)
```

- Fixtures live in `test/e2e/vaults/basic/`, the e2e suite's fixture vault (one source for both): its files are
  copied into the sandbox vault. Add a fixture note for each bug you reproduce. Preset plugin settings go in
  `.obsidian/plugins/prosefix/data.json` there; keep it a complete settings file (with any settings-version
  field), or the plugin treats it as an older install and runs its migrations. After changing fixtures:
  `npm run sandbox reset`, then `start`.
- The sandbox runs the same Obsidian version as the user (it copies their newest `obsidian-<ver>.asar`). Trust
  `npm run sandbox status` for the version; the window's user-agent shows only the base installer version.
- Check computed styles and a screenshot, not just the DOM: a class can be present while its colour resolves to
  nothing (a CSS variable Obsidian renamed).

### End-to-end tests

`test/e2e/` holds an automated suite that runs in real, sandboxed Obsidian instances (wdio-obsidian-service), on the
manifest's `minAppVersion` and the latest release. It never touches the user's Obsidian: each run downloads Obsidian
into `.obsidian-cache/` and opens a temporary copy of `test/e2e/vaults/basic/` with its own user-data dir.

```bash
npm run build && npm run test:e2e                     # both versions, one at a time, at nice 19
OBSIDIAN_VERSIONS=latest/latest npm run test:e2e      # one version
npm run test:e2e -- --spec test/e2e/specs/plugin.e2e.ts
```

- Never run it at the same time as another test suite. Locally it runs one Obsidian at a time (`maxInstances` 1);
  CI runs two.
- A bug reproduced in the sandbox becomes an e2e spec (with its fixture note in `test/e2e/vaults/basic/`), and the
  spec must fail with the bug put back before it counts.
- A stray `./data.json` (git-ignored) would replace the fixture vault's plugin settings, so the suite refuses to run.
- Specs never run the real prosefix. `useFakeProsefix(stateDir, env)` in `test/e2e/helpers.ts` points the plugin at
  `test/fixtures/fake-prosefix/prosefix`, which serves `notes/<name>.json` for any note of that name. Its state
  (`started.log` with each call's argv as it starts, `calls.log` with its argv and stdin as it exits, the answer cache,
  `config.toml`) goes in `stateDir`; give each spec or test a fresh one from `mkdtemp`. Other `FAKE_PROSEFIX_*`
  variables are listed at the top of the fake.
- The notes in `test/e2e/vaults/basic/Drafts/` hold the fixtures' `original` texts. A spec that writes them puts
  them back first: the vault copy lives for the whole spec file.
- The plugin remembers prosefix's version by the executable's path and modification time. A test that changes
  `FAKE_PROSEFIX_VERSION` must also touch the fake (or use a copy of it).
- Obsidian 1.15 opens settings in a window of its own, which wdio's `$()` can't reach. Read the settings DOM
  through `executeObsidian` (`app.setting.activeTab.containerEl`).
- Wait on the panel's DOM or the controller (`plugin.controller.flush()` waits for answers in flight), never on
  fixed sleeps.

## Releasing

Releases go out only when the owner says so. Once the plugin is in the community directory, every release keeps its
scorecard (https://community.obsidian.md/plugins/prosefix, "Scorecard" tab) at **Review: Excellent** and
**Health: Excellent**. Its automated scan of each release is part of the bar, alongside the tests.

Before releasing:
1. `npm run lint`: 0 errors and 0 warnings (it also type-checks the e2e suite). The config is Obsidian's
   `eslint-plugin-obsidianmd` recommended set, with typescript-eslint's type-checked rules: what the scorecard's scan
   reports. Don't silence a rule to get there: fix the code. If a finding is a false positive, disable it on that line
   only, with a comment saying why.
2. `npm audit --omit=dev`: no advisories in shipped dependencies.
3. Unit tests (if any), `npm run build`, and a sandbox check of anything user-visible (see "Test in real Obsidian").
4. `npm run test:e2e`: passes on both Obsidian versions (not alongside other suites). The release workflow runs the
   same suite (`.github/workflows/e2e.yml`) and publishes nothing if it fails.

Release: bump the version in `manifest.json`, `package.json` and `versions.json` and tag it (`npm version patch|minor|major` runs version-bump.mjs and tags the version without a "v"; keep `.npmrc`'s `tag-version-prefix=""`), then
`git push origin main` and `git push origin <tag>` alone. Never `--follow-tags`: when more than three tags arrive in
one push, GitHub silently runs no workflow for any of them, so the release never builds. Then confirm the workflow
passed: `gh run list --repo andrewbroz/prosefix-obsidian`.

After the scan of the new release appears on the scorecard (read the page in a browser; the Scorecard tab is
rendered client-side), compare its findings with what lint reported. Anything new is fixed in the next patch,
and if lint missed it, add a rule or check that catches it next time.
