# ANDW

**A desktop app for reading Markdown written by AI — beautifully.**

[日本語](README.md)

ANDW is a desktop app specialised in opening a project's documents (Markdown) and presenting them in a readable way. It is not a general-purpose editor, an IDE, or a task-management tool. Ordinary viewing, display and export only read your original Markdown files and do not change them. Files are written only when you explicitly confirm an action on a confirmation screen: creating a new `ANDW.md`, appending documents to an existing `ANDW.md`, or **restoring a document** from an earlier version. A restore replaces the selected Markdown file itself.

> **Status: v0.1.0 (initial version).** Windows 11 x64 only. **No prebuilt downloads (ZIP / installer) are provided.** You build it from source.

## Features

- **Readable Markdown**: GitHub-flavoured tables (GFM), code, and long Japanese text.
- **Mermaid diagrams**: Mermaid code blocks are rendered as diagrams in an isolated environment. If rendering fails, the original code is shown.
- **Four themes**: Dark (default) / Light / Blueprint / Paper. Animations can be turned off in settings (the OS "reduce motion" setting is also honoured).
- **PDF / HTML export**: export the document you are viewing as an A4 PDF, or as static HTML (an `<name>.html` file together with a `<name>_assets/` folder holding images and diagrams). The HTML can be viewed offline, but the HTML file alone is not self-contained; keep it together with the assets folder.
- **Organising documents with `ANDW.md`**: a metadata file that classifies the documents in a folder by role (requirements, design, specification, and so on). The spec is [docs/06_ANDW_SPEC.md](docs/06_ANDW_SPEC.md) (in Japanese), the schema is [schema/andw-v1.schema.json](schema/andw-v1.schema.json), and examples are in [examples/](examples/). Folders without an `ANDW.md` can still be read as they are.
- **Follows file changes**: changes in the opened folder are detected and the view is updated.
- **History, diff and restore**: browse Git commit history and diffs between versions, and use local snapshots (enabled per folder). Restoring an earlier version rewrites the current Markdown file after you confirm (the previous content is backed up in the app's data area).
- **Safe by design**: raw HTML and arbitrary scripts inside Markdown are not executed. See [docs/10_SECURITY_PRIVACY.md](docs/10_SECURITY_PRIVACY.md) (in Japanese).

## Requirements

| Item | Details |
| --- | --- |
| OS | Windows 11 **x64** (Windows 10 and ARM64 are not officially supported) |
| Node.js | 22 (the version used in CI) |
| Package manager | npm (Electron and other dependencies are fetched by `npm ci`) |
| E2E tests (optional) | Python and PyMuPDF (needed by both the `fonts` and `pdf-boundary` tests) |

## Run from source

Open PowerShell in the folder that contains this file (the repository root) and run:

```powershell
npm ci
npm start
```

`npm start` builds the app and then launches it.

## Development and test commands

| Command | Description |
| --- | --- |
| `npm run typecheck` | Type check |
| `npm test` | Unit tests (Vitest) |
| `npm run build` | Build |
| `npm run test:e2e` | E2E tests (Playwright + Electron; opens real windows). The `fonts` and `pdf-boundary` tests require Python and PyMuPDF |

CI (GitHub Actions) runs the type check and the unit tests. E2E tests are run locally on Windows.

## Usage (overview)

1. Launch the app and open a folder that contains your documents.
2. The Markdown files in the folder are displayed. If an `ANDW.md` exists, documents are organised by role.
3. Switch themes and turn animations on or off in settings.
4. Export (PDF / HTML) from "Export" in the document view (`Ctrl+P` opens the print preview).

## Where data is stored

Settings, metadata (categories and tags), local history, and pre-restore backups are stored in the Windows application-data area (Electron's `userData`), not in the folder where the source is placed. **They are not encrypted.** To remove everything, also delete that data folder.

## Known limitations

- Windows 11 x64 only. macOS, Linux, Windows 10 and ARM64 are not supported.
- No prebuilt distribution, installer, code signing or auto-update is provided (and none is promised). Updates are manual.
- This is an initial version; features and screens may change without notice.
- User-supplied CSS themes and Google Drive integration are **not implemented** (ideas are described in [docs/09_GOOGLE_DRIVE_FUTURE.md](docs/09_GOOGLE_DRIVE_FUTURE.md)).
- The app bundles BIZ UDPGothic (subset, for Japanese text) and JetBrains Mono NL (for code display).

## Documentation

Detailed design and specifications are in Japanese, in [docs/](docs/).

| File | Contents |
| --- | --- |
| [01_PRODUCT_REQUIREMENTS](docs/01_PRODUCT_REQUIREMENTS.md) | Product requirements |
| [02_SCOPE_ROADMAP](docs/02_SCOPE_ROADMAP.md) | Scope and roadmap |
| [03_ARCHITECTURE](docs/03_ARCHITECTURE.md) | Technical architecture |
| [04_VISUAL_DESIGN](docs/04_VISUAL_DESIGN.md) | Screen design |
| [05_THEME_MOTION](docs/05_THEME_MOTION.md) | Themes and motion |
| [06_ANDW_SPEC](docs/06_ANDW_SPEC.md) | ANDW.md specification |
| [07_RENDER_EXPORT](docs/07_RENDER_EXPORT.md) | Rendering and PDF / HTML export |
| [08_FILE_INDEX_HISTORY](docs/08_FILE_INDEX_HISTORY.md) | File watching and history |
| [09_GOOGLE_DRIVE_FUTURE](docs/09_GOOGLE_DRIVE_FUTURE.md) | Future ideas (not implemented) |
| [10_SECURITY_PRIVACY](docs/10_SECURITY_PRIVACY.md) | Security and privacy |
| [11_QA_ACCEPTANCE](docs/11_QA_ACCEPTANCE.md) | Acceptance test plan |
| [12_WORKFLOWS](docs/12_WORKFLOWS.md) | Workflow diagrams |
| [14_ADR](docs/14_ADR.md) | Design decision records |
| [15_AGENT_VISUAL_DOC_STANDARD](docs/15_AGENT_VISUAL_DOC_STANDARD.md) | Standard for visual documents generated by AI agents |

## License

ANDW itself is released under the **MIT License** ([LICENSE](LICENSE), `Copyright (c) 2026 SATO Works`). The MIT License covers the parts that ANDW's rights holder is able to license under it.

Bundled fonts (SIL Open Font License 1.1), npm dependencies, and Electron / Chromium are **under their own licenses**. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for the list.

## Contact and contributions

- Bugs and suggestions: [GitHub Issues](https://github.com/satoruterashima/andw-desktop/issues) (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- **Do not report security problems in an Issue.** See [SECURITY.md](SECURITY.md).
- Pull requests are welcome, but nothing is merged automatically. Submitted changes are reviewed by the maintainer before being applied, and contributors' credit is respected (see [CONTRIBUTING.md](CONTRIBUTING.md) for how).
