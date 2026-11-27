# Contributing to prosefix

Thanks for helping. Bug reports and feature requests go in
[GitHub issues](https://github.com/andrewbroz/prosefix-obsidian/issues).

## Setup

```bash
npm ci
npm run build        # type-checks, then writes main.js
```

To try a build, copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/prosefix/`,
or use the sandbox below.

## Before you open a pull request

- `npm run lint` passes with no errors or warnings. It runs the same checks as Obsidian's review of community
  plugins. Fix what it reports rather than turning a rule off.
- `npm run build && npm run test:e2e` passes. It runs the plugin in real Obsidian (the oldest version the plugin
  supports and the latest), downloading them into `.obsidian-cache/` on first run; your own Obsidian and vaults are
  never touched. A bug fix comes with a spec in `test/e2e/specs/` that fails without the fix.
- Anything you can see in Obsidian (rendering, styles, the editor, modals, settings) is checked in Obsidian
  itself. `npm run sandbox start` opens a separate Obsidian with a throwaway vault where this is the only
  plugin; see `scripts/obsidian-sandbox/`.
- Keep each file's line endings as they are.

Keep pull requests focused on one change, and say in the description what it fixes and how you checked it.
