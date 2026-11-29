---
andw_version: 1
type: project
id: traversal
name: パス検証プロジェクト
documents:
  - id: ok
    role: overview
    path: docs/ok.md
  - id: parent
    role: other
    path: ../outside.md
  - id: absolute
    role: other
    path: C:/Windows/win.ini
  - id: unc
    role: other
    path: //server/share/x.md
  - id: backslash
    role: other
    path: docs\ok.md
  - id: url
    role: other
    path: https://example.invalid/x.md
  - id: missing
    role: testing
    path: docs/missing.md
  - id: device
    role: other
    path: docs/CON.md
---
# パス検証プロジェクト（架空）
