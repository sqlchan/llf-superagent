# LLF Superagent plugin-market index

`index.json` is the format-1 index used by DSH's native **Plugins → Discover** page. It is hosted from
this repository and points to a commit-pinned Git install of `llf-superagent`:

`https://raw.githubusercontent.com/sqlchan/llf-superagent/main/market/index.json`

## Recipient steps

1. In DSH 0.3 Desktop, open **Plugins → Discover** (enable the experimental plugin-market bundle if your
   profile does not show it) and enable **Custom plugin indexes**.
2. Choose **Add index source** and paste the raw URL above.
3. Open the **LLF Superagent** card and choose **Install**; keep the exact source confirmation DSH displays.
4. Open **Plugins → 已安装 → LLF Superagent** and switch on **启用 LLF Superagent** (market installs start disabled by design).
5. Open **LLF Superagent** in the sidebar and follow `SETUP.md`.

If **Discover** reports that it cannot read the index, DSH could not reach `raw.githubusercontent.com`. DSH follows the `HTTP_PROXY` / `HTTPS_PROXY` environment variables rather than the operating system's proxy settings: set them in `~/.dsh/.env` (or `%USERPROFILE%\.dsh\.env` on Windows) and restart DSH, or use this jsDelivr mirror of the same index:

`https://cdn.jsdelivr.net/gh/sqlchan/llf-superagent@main/market/index.json`

The index contains a display title, description, author, homepage, repository, inline SVG icon and one
version entry (`0.3.0`). The version's `source` is a Git URL plus the 40-hex release commit, which includes
the built `lib/` bundle. No npm publication or local build is required on the recipient's side.

`index.npm.json` is the equivalent configuration for a future npm publication. It is not the active index
until a package is published and the commit is updated.

## Maintainer notes

- Keep `versions[0].version`, `package.json` `version` and `source.commit` consistent with the release.
- Never include credentials, personal absolute paths or machine-specific data. The index is public.
- Validate after editing: `node market/validate-index.mjs market/index.json` (omit
  `--allow-placeholders` for a release). The validator reports the fields it checked.
- Full release steps, distribution routes and known gaps are in `docs/PUBLISHING.md`.
