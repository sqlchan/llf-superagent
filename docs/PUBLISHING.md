# Publishing and distributing llf-superagent

Status: **native DSH 0.3 release `0.3.0`**, source at
[`sqlchan/llf-superagent`](https://github.com/sqlchan/llf-superagent). The release is distributed through a
format-1 plugin-market index hosted in this repository; it is not published to npm yet. The installable
release commit is the source commit that `market/index.json` pins; `v0.3.0` tags the index-update commit
that follows it so the index can name its release commit. The
[v0.3.0 GitHub Release](https://github.com/sqlchan/llf-superagent/releases/tag/v0.3.0) also attaches
`llf-superagent-0.3.0.tgz` as the manual **Add plugin** fallback. The earlier `dsh-superagent` `v0.2.0`
release remains at its own tag and is superseded by this renamed release.

## What a recipient does

1. In DSH Desktop 0.3.0-rc.4 or newer, open **Plugins → Discover** (enable the experimental plugin-market
   bundle if it is not already mounted; enable **Custom plugin indexes** if needed).
2. Choose **Add index source** and add:

   `https://raw.githubusercontent.com/sqlchan/llf-superagent/main/market/index.json`

3. Open the **LLF Superagent** card, choose **Install**, and keep the exact source confirmation DSH shows.
4. Open **Plugins → 已安装 → LLF Superagent** and switch on **启用 LLF Superagent** — DSH installs market
   bundles disabled by design; the switch should turn all five plugin rows on.
5. Open **LLF Superagent** in the sidebar and follow `SETUP.md`.

This is the one-click route. It needs no npm account, no separate DSH profile, no WSL service and no local
build. The index entry points at a commit-pinned Git copy of this repository that includes the built
`lib/` artifacts, so DSH needs only Git access to GitHub.

Alternatives, for a recipient who has not enabled plugin indexes:

- **Plugins → Add plugin** with the GitHub repository URL, a release tarball, or the extracted package
  directory.
- For a non-Desktop profile: `dsh plugin --profile <name> add <spec>`.
- A local checkout of this repository can be installed after `pnpm install && pnpm build`; DSH links the
  directory.

## Index and package facts

- Index: `market/index.json` (format 1; inline SVG icon; no relative icon URL, which Git-sourced indexes
  must not use).
- Package: `llf-superagent@0.3.0`, MIT. `dsh.bundle.patch` is `./cordis.patch.yml`, `dsh.client` is the
  web client bundle, and `engines.dsh` is `^0.3.0-rc.4`.
- Install source is `git` at a 40-hex commit in the `versions[0].source` entry. The source commit includes
  `lib/`; DSH therefore does not need to build the plugin on the recipient's machine.
- `market/index.npm.json` is the equivalent npm-source draft for a future npm publication. Keep the two
  indexes in step if a version is published to both.
- `market/validate-index.mjs` validates either draft against the installed plugin-market schema and
  additionally fills/checks the placeholders. Run it after editing an index:
  `node market/validate-index.mjs market/index.json`.
- Do not put credentials, personal paths, state or tokens in the index, package or repository. The index is
  public; secrets remain in the recipient's CLIs.

## Release checklist (maintainer)

1. Run `pnpm install && pnpm check` (typecheck, 1170 tests on Windows with POSIX-only cases gated, build).
2. Build with `pnpm build`; `lib/` is tracked in this release repository so Git installs are ready to run.
   When preparing a release from a source-only checkout, unignore and commit `lib/`.
3. Commit the release, create an annotated tag such as `v0.3.0`, and record the **40-hex release commit**
   (not the index-update commit).
4. Update `market/index.json` (version, `publishTimestamp`, `source.commit`, repository/homepage URLs) and the
   matching npm draft. Run `node market/validate-index.mjs market/index.json` with no placeholder allowances.
5. Commit the index update, push `main` and the tag, then open the raw index URL in a browser to prove it is
   reachable. In DSH, remove and re-add the index source or refresh Discover to verify the card and install.
6. Keep `docs/PUBLISHING.md` and `market/README.md` in step with the published commit.

For an npm publication later, the package already has the right `files`, `exports`, `engines`, peer
dependencies, and `prepack` build. After `npm login` and `npm publish --access public`, replace the Git index
with `market/index.npm.json`, bump the version in both indexes, and add the published version.

## dshmarket / curated catalog (not done)

The third-party `dshmarket` UI installed in an older profile is not a DSH 0.3-compatible release
(it needs a version that declares 0.3 support); use DSH's native **Discover** for now. The curated
`dsh-plugin-catalog` lists an older, unrelated project named `dsh-superagent`
(`@vfvrpq/dsh-superagent@0.3.3`, a fork of the upstream prototype). This release is `llf-superagent`, so
the former name collision no longer applies. A catalog submission remains optional and is not required for
the native index above.

## Known scope of this release

- The plugin runs inside DSH 0.3. The legacy dedicated-profile/WSL deployment from the original prototype is
  kept in `docs/006-deployment.md` for reference but is not needed for the native plugin.
- GitHub CLI must be runnable by the DSH host on the same machine. On Windows use a native `.exe` or a
  command that resolves to one; on POSIX a shell wrapper can select a dedicated account.
- The Feishu Source is visible and optional. It requires a bot-only `lark-cli` configuration on the DSH
  host; on Windows use a native `lark-cli` executable.
- The native plugin and its state are separate from any earlier DSH 0.2 deployment's state directory. No
  automatic data migration is attempted.
