# ANDW

**A desktop app for reading Markdown written by AI — beautifully.**

[日本語](README.md)

ANDW is a desktop app specialised in opening a project's documents (Markdown) and presenting them in a readable way. It is not a general-purpose editor, an IDE, or a task-management tool. Ordinary viewing, display and export only read your original Markdown files and do not change them. Files are written only when you explicitly confirm an action on a confirmation screen: creating a new `ANDW.md`, appending documents to an existing `ANDW.md`, or **restoring a document** from an earlier version. A restore replaces the selected Markdown file itself.

> **Status: v0.1.1 (released).** Windows 11 x64 only. **The Windows 11 x64 installer (`ANDW-Setup-0.1.1-x64.exe`, not code-signed) is available from [v0.1.1 on GitHub Releases](https://github.com/satoruterashima/andw-desktop/releases/tag/v0.1.1).** You can also build and run ANDW from source (see [Run from source](#run-from-source)).
>
> The version of this source tree is **0.1.2 (in development, not released)**. No 0.1.2 installer is distributed.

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
| Using the installer | Nothing else is needed (no Node.js) |
| Node.js (building from source) | 22 (the version used in CI) |
| Package manager | npm (Electron and other dependencies are fetched by `npm ci`) |
| E2E tests (optional) | Python and PyMuPDF (needed by both the `fonts` and `pdf-boundary` tests) |

## Install (Windows 11 x64)

1. From the official [Release v0.1.1](https://github.com/satoruterashima/andw-desktop/releases/tag/v0.1.1), download `ANDW-Setup-0.1.1-x64.exe` and `ANDW-Setup-0.1.1-x64.exe.sha256`.
2. In PowerShell, run the following and check that the value matches the one in the `.sha256` file:

   ```powershell
   Get-FileHash .\ANDW-Setup-0.1.1-x64.exe -Algorithm SHA256
   ```

3. Run the installer. **It is not code-signed, so Microsoft Defender SmartScreen may show a warning (for example, "Windows protected your PC").** After checking that you downloaded it from the Releases page above and that the SHA-256 matches, choose "More info" → "Run anyway".
4. No administrator rights are needed (it installs for the current user only). You can change the install folder. No desktop shortcut is created. Start ANDW from the Start menu.

**Updating:** there is no auto-update. Run the installer of a newer version to update. As of v0.1.1, updating over an existing installation with an installer of a different version has not been tested on a real machine; back up the data folder (below) before updating.

**Uninstalling:** use Windows Settings → Apps → Installed apps. Settings and history (`%APPDATA%\ANDW`) and the folders of the documents you opened are kept. To remove everything, also delete `%APPDATA%\ANDW`.

See [docs/installer/INSTALL_GUIDE.md](docs/installer/INSTALL_GUIDE.md) (in Japanese) for details.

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
| `npm run dist:win` | Build the Windows installer into `release/` (not code-signed, nothing is uploaded). See [docs/installer/BUILD_AND_PACKAGE.md](docs/installer/BUILD_AND_PACKAGE.md) (in Japanese) |

CI (GitHub Actions) runs the type check and the unit tests. E2E tests are run locally on Windows.

## Usage (overview)

1. Launch the app and open a folder that contains your documents.
2. The Markdown files in the folder are displayed. If an `ANDW.md` exists, documents are organised by role.
3. Switch themes and turn animations on or off in settings.
4. Export (PDF / HTML) from "Export" in the document view (`Ctrl+P` opens the print preview).

## Where data is stored

Settings, metadata (categories and tags), local history, and pre-restore backups are stored in the Windows application-data area (Electron's `userData`, normally `%APPDATA%\ANDW`), not in the folder where the source is placed or in the install folder. **They are not encrypted.** To remove everything, also delete that data folder. The installed ANDW and ANDW run from source use the same data folder.

## Known limitations

- Windows 11 x64 only. macOS, Linux, Windows 10 and ARM64 are not supported.
- The installer is **not code-signed** (SmartScreen may show a warning). There is no auto-update and no Microsoft Store distribution. Updates are manual.
- The installer installs for the current user only (no all-users installation).
- As of v0.1.1, updating with an installer of a different version over an existing installation has not been tested on a real machine.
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
| [installer/INSTALL_GUIDE](docs/installer/INSTALL_GUIDE.md) | Using the Windows installer |
| [installer/BUILD_AND_PACKAGE](docs/installer/BUILD_AND_PACKAGE.md) | Building the installer |
| [installer/INSTALLER_LICENSES](docs/installer/INSTALLER_LICENSES.md) | Third-party licenses in the installer |
| [15_AGENT_VISUAL_DOC_STANDARD](docs/15_AGENT_VISUAL_DOC_STANDARD.md) | Standard for visual documents generated by AI agents |

## License

ANDW itself is released under the **MIT License** ([LICENSE](LICENSE), `Copyright (c) 2026 SATO Works`). The MIT License covers the parts that ANDW's rights holder is able to license under it.

Bundled fonts (SIL Open Font License 1.1), npm dependencies, and Electron / Chromium are **under their own licenses**. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for the list.

The Windows installer contains NSIS and third-party plug-ins (StdUtils and nsis7z [7-Zip] under the GNU LGPL; UAC under zlib). Their notices and license texts are installed in `licenses\installer\` in the install folder, and the sources of the LGPL parts are attached to the Release page. The 0.1.1 installer also contains WinShell, labelled only "Freeware"; it is not included from 0.1.2. See [docs/installer/INSTALLER_LICENSES.md](docs/installer/INSTALLER_LICENSES.md) for details.

## Contact and contributions

- Bugs and suggestions: [GitHub Issues](https://github.com/satoruterashima/andw-desktop/issues) (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- **Do not report security problems in an Issue.** See [SECURITY.md](SECURITY.md).
- Pull requests are welcome, but nothing is merged automatically. Submitted changes are reviewed by the maintainer before being applied, and contributors' credit is respected (see [CONTRIBUTING.md](CONTRIBUTING.md) for how).
