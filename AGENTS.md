# Guidelines

- For new DOM/browser API usage, use `app.ownerDocument` and `app.ownerWindow` instead of globals; without `app`, derive them from the mounted node's `ownerDocument` and its `defaultView`.
- When overriding properties of an existing type, prefer `Merge<Base, Overrides>` from `@excalidraw/common/utility-types` over `Omit<Base, keyof Overrides> & Overrides`.

# VS Code embed (OpenLabs sandbox)

- The OpenLabs token (`OPENLABS_TOKEN`) is read only in `api/sandbox.mjs` via `process.env`. Never read it in client code, never add it to `VITE_`-prefixed vars or tracked `.env*` files; the browser talks only to `/api/sandbox`.
- VS Code elements persist a stable marker URL (`VSCODE_MARKER_URL`) in `link` — never the expiring preview URL. `renderEmbeddable` renders `VSCodeEmbed`, which fetches a fresh preview link when the user opens the card.
- Sandbox operations must be idempotent: `ensure` starts/resumes the machine, installs code-server only when missing, and starts it only when not already serving. Only an explicit `stop` (or the platform's 30-minute idle stop) stops the machine.
- Props passed to `<Excalidraw>` are forwarded **explicitly** in `packages/excalidraw/index.tsx`: add new props to both the destructuring and the `<App ... />` element, or they silently never reach the app.
- Local dev: `node scripts/dev-api.mjs` (reads `OPENLABS_TOKEN` from the shell) plus `pnpm start`; Vite proxies `/api` to `:3010`.
- Keep the scene save format unchanged: VS Code elements stay standard `embeddable` elements with the marker `link`; no schema changes.
- Admin UI: `/admin.html` is a static page copied from `excalidraw-app/public`. Admin actions (`stop`/`restart`/`test`) require `adminKey` = first 16 hex chars of `sha256(OPENLABS_TOKEN)`, derived server-side in `api/sandbox.mjs` — never store the key in Vercel env vars or Git.

# Crowdin (translations)

Crowdin is the source of truth for `packages/excalidraw/locales/*.json` (except `en.json`). The GitHub integration reads `en.json` from `master` (Crowdin branch `master`, hence `-b master` on every CLI command) and pushes translations to `l10n_master`; edits committed straight to locale files are overwritten on its next sync.

Workflow for changing translations:

1. Check out `l10n_master` and pull. Older locale files would be imported as extra translations and can override translators' newer fixes.
2. Edit the locale JSON files; keep `{{placeholders}}` and tags intact.
3. Upload each edited language: `crowdin upload translations -b master -l <lang> --import-eq-suggestions --preserve-hierarchy`.
   - `--preserve-hierarchy` is required: without it the CLI looks for `en.json` at the root of the Crowdin branch and fails ("Source file … does not exist"), even though `--dryrun` passes.
   - `-l` takes one language (repeated flags keep only the last); without it, every language is uploaded.
   - `--import-eq-suggestions` keeps translations identical to the English source (key names like `Ctrl`, `Tab`, product names); otherwise Crowdin skips them as untranslated.
   - Uploads land as unapproved suggestions. A string with an approved translation keeps exporting the approved one, so changing an approved translation also needs an approval (Crowdin editor, or the API: add the translation, then `POST /approvals`).
4. Sync back: `crowdin download -b master` in the same checkout. The output matches the integration's files byte for byte, so its next sync finds nothing to push.
5. Check `git diff`: the edited files should match your edits exactly (a mismatch means Crowdin still exports another translation). Commit and push to `l10n_master`; CI recomputes `percentages.json`.
