import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { RootSnapshot, SetupTarget } from '../shared/model';
import type { CopySetupResult, SetupAddCommitResult, SetupCommitResult } from '../shared/ipc';
import { offerForDocument, type RegistrationOffer } from '../shared/setup-add';
import { SETUP_MODE_LABEL } from '../shared/setup-prompt';
import { EMPTY_METADATA, collectTags, tagsOf, withDocTags, type RootMetadata } from '../shared/metadata';
import { EMPTY_HISTORY, canGoBack, canGoForward, goBack, goForward, pushPlace, recordScroll, type HistoryState, type Place } from '../shared/history';
import { dockAfterContentChange, nextDocked } from '../shared/dock';
import { buildSearchItems } from '../shared/search';
import { useAppearance } from './hooks/useAppearance';
import { cssDurationMs } from './motion';
import { parseMarkdown } from './markdown/parse';
import type { LinkHandlers } from './markdown/MarkdownView';
import { TitleBar } from './components/TitleBar';
import { Toolbar } from './components/Toolbar';
import { Dock } from './components/Dock';
import { Welcome } from './components/Welcome';
import { SetupWizard } from './components/SetupWizard';
import { treeHasDir } from '../shared/code-paths';
import { planPanels } from '../shared/panel-layout';
import { Sidebar } from './components/Sidebar';
import { Overview } from './components/Overview';
import { FolderView } from './components/FolderView';
import { SourcePane } from './components/SourcePane';
import { SearchPalette } from './components/SearchPalette';
import { OrganizeDialog } from './components/OrganizeDialog';
import { GitHistoryDialog } from './components/GitHistoryDialog';
import { DocumentPane, type DocState } from './components/DocumentPane';
import type { TagEditor } from './components/DocTags';
import { Outline } from './components/Outline';
import type { SpecTarget } from './markdown/spec-index';
import { locateSpecTarget, fallbackOf } from './markdown/spec-locate';
import { SettingsDialog } from './components/SettingsDialog';
import { Toast, type ToastMessage } from './components/Toast';
import { PrintPreview, type PrintTarget } from './components/PrintPreview';
import { ROLE_META } from './roles';
import { afterimage, installRichFx, richFxOn, sweepLine } from './fx/rich';
import { installScenes } from './fx/scenes';
import { createSyncLoop, type SyncLoop } from './root-sync';

export function App() {
  const appearance = useAppearance();
  const { settings, update, motion } = appearance;

  const [snapshot, setSnapshot] = useState<RootSnapshot | null>(null);
  const [setupFor, setSetupFor] = useState<{ rootId: string; target: SetupTarget; mode: 'create' | 'add'; docPath?: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<DocState | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Escape closes the palette's <dialog> at once, but searchOpen only follows on its `close` event (next frame). A request
  // made in between would set true on true and be lost, so the already-closed state is applied first.
  const openSearch = useCallback(() => {
    if (document.querySelector('dialog.palette:not([open])')) flushSync(() => setSearchOpen(false));
    setSearchOpen(true);
  }, []);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printTarget, setPrintTarget] = useState<PrintTarget | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [metadata, setMetadata] = useState<RootMetadata>(EMPTY_METADATA);
  const [metaSaveFailed, setMetaSaveFailed] = useState(false);
  const metadataRef = useRef<RootMetadata>(EMPTY_METADATA);
  const [hist, setHist] = useState<HistoryState>(EMPTY_HISTORY);
  const [docked, setDocked] = useState(false);
  const [progress, setProgress] = useState(0);
  const [sourceWidth, setSourceWidth] = useState(settings.layout.sourceWidth);
  // The source pane stays mounted for its exit animation after the setting turns off.
  const [sourceMounted, setSourceMounted] = useState(settings.layout.sourcePane);

  const scrollRef = useRef<HTMLElement>(null);
  const pendingFragment = useRef<string | null>(null);
  const pendingScroll = useRef<number | null>(null);
  const loadSeq = useRef(0);
  const histRef = useRef<HistoryState>(EMPTY_HISTORY);
  const selectedRef = useRef<string | null>(null);
  const docRef = useRef<DocState | null>(null);
  const metaSeq = useRef(0);
  const widthTimer = useRef<number | undefined>(undefined);
  selectedRef.current = selectedPath;
  docRef.current = doc;

  const notify = useCallback((tone: ToastMessage['tone'], text: string) => setToast({ id: Date.now(), tone, text }), []);
  // Print preview / PDF / HTML export: a snapshot of the document that is actually on screen is captured on open.
  const canPrint = doc?.status === 'ready' && selectedPath !== null && doc.parsed.tree.children.length > 0;
  const openPrint = useCallback(() => {
    if (doc?.status !== 'ready' || doc.parsed.tree.children.length === 0) return;
    setPrintTarget({ path: doc.path, modifiedAt: doc.result.modifiedAt, parsed: doc.parsed });
  }, [doc]);
  const openPrintRef = useRef(openPrint);
  openPrintRef.current = openPrint;
  const printOpenRef = useRef(false);
  printOpenRef.current = printTarget !== null;
  /** Which modal dialogs are IN USE (React state, not the DOM: a closing dialog is still `open` in the DOM for a moment). */
  const modalInUseRef = useRef(false);
  modalInUseRef.current = settingsOpen || searchOpen || organizeOpen || historyOpen || printTarget !== null || setupFor !== null;

  const commitHistory = useCallback((next: HistoryState) => {
    histRef.current = next;
    setHist(next);
  }, []);

  const loadDocument = useCallback(async (rootId: string, path: string) => {
    const seq = ++loadSeq.current;
    setDoc({ status: 'loading', path });
    const result = await window.andw.readDocument(rootId, path);
    if (seq !== loadSeq.current) return; // a newer selection won
    if (!result.ok) {
      setDoc({ status: 'error', path, result });
      return;
    }
    setDoc({ status: 'ready', path: result.path, result, parsed: parseMarkdown(result.content) });
  }, []);

  const jumpTo = useCallback(
    (id: string) => {
      const el = document.getElementById(id);
      if (!el) {
        notify('info', 'リンク先の見出しが見つかりません。');
        return;
      }
      el.scrollIntoView({ behavior: motion === 'on' ? 'smooth' : 'auto', block: 'start' });
      el.focus({ preventScroll: true });
    },
    [motion, notify],
  );

  /** Shows a place without touching history (history callers decide whether to record). */
  const applyPlace = useCallback(
    (place: Place, restoreScroll?: number) => {
      if (!snapshot) return;
      if (place.kind === 'doc') {
        const already = docRef.current?.status === 'ready' && docRef.current.path === place.path && selectedRef.current === place.path;
        setFolderPath(null);
        setSelectedPath(place.path);
        if (already) {
          // Same document (e.g. an outline-anchor entry): only move the scroll position.
          // A restored position — including 0 — wins over the entry's anchor; only a fresh navigation uses the anchor.
          if (restoreScroll !== undefined) scrollRef.current?.scrollTo({ top: restoreScroll });
          else if (place.anchor) requestAnimationFrame(() => jumpTo(place.anchor!));
          else scrollRef.current?.scrollTo({ top: 0 });
          return;
        }
        pendingFragment.current = restoreScroll !== undefined ? null : place.anchor ?? null;
        // Applied when the new document is on screen (after the old one has left): restored position, else the anchor, else the top.
        pendingScroll.current = restoreScroll !== undefined ? restoreScroll : place.anchor ? null : 0;
        void loadDocument(snapshot.rootId, place.path);
        return;
      }
      loadSeq.current++;
      setSelectedPath(null);
      setDoc(null);
      setFolderPath(place.kind === 'folder' ? place.path : null);
      pendingScroll.current = null;
      requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: restoreScroll ?? 0 }));
    },
    [snapshot, loadDocument, jumpTo],
  );

  /** User navigation: remember where we were, record the new place, show it. */
  const go = useCallback(
    (place: Place) => {
      const base = recordScroll(histRef.current, scrollRef.current?.scrollTop ?? 0);
      commitHistory(pushPlace(base, place));
      applyPlace(place);
    },
    [applyPlace, commitHistory],
  );

  const back = useCallback(() => {
    const base = recordScroll(histRef.current, scrollRef.current?.scrollTop ?? 0);
    const r = goBack(base);
    if (!r) return;
    commitHistory(r.state);
    applyPlace(r.entry.place, r.entry.scrollTop);
  }, [applyPlace, commitHistory]);

  const forward = useCallback(() => {
    const base = recordScroll(histRef.current, scrollRef.current?.scrollTop ?? 0);
    const r = goForward(base);
    if (!r) return;
    commitHistory(r.state);
    applyPlace(r.entry.place, r.entry.scrollTop);
  }, [applyPlace, commitHistory]);

  const select = useCallback((path: string, fragment: string | null = null) => go({ kind: 'doc', path, anchor: fragment }), [go]);
  const showOverview = useCallback(() => go({ kind: 'overview' }), [go]);
  const openFolderView = useCallback((path: string) => go({ kind: 'folder', path }), [go]);

  /** In-document anchor (outline / #link): an entry of its own, so Back returns to where you were. */
  const jumpAnchor = useCallback(
    (id: string) => {
      const path = selectedRef.current;
      if (path) {
        const base = recordScroll(histRef.current, scrollRef.current?.scrollTop ?? 0);
        commitHistory(pushPlace(base, { kind: 'doc', path, anchor: id }));
      }
      jumpTo(id);
    },
    [commitHistory, jumpTo],
  );

  /** A V-04 index entry: the exact element when it can be located, else its section heading. History records the section anchor. */
  const jumpSpec = useCallback(
    (target: SpecTarget) => {
      const fallback = fallbackOf(target);
      const el = scrollRef.current ? locateSpecTarget(scrollRef.current, target) : null;
      if (!el) {
        if (fallback) jumpAnchor(fallback);
        else notify('info', 'リンク先が見つかりません。');
        return;
      }
      const path = selectedRef.current;
      if (path && fallback) {
        const base = recordScroll(histRef.current, scrollRef.current?.scrollTop ?? 0);
        commitHistory(pushPlace(base, { kind: 'doc', path, anchor: fallback }));
      }
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.scrollIntoView({ behavior: motion === 'on' ? 'smooth' : 'auto', block: 'start' });
      el.focus({ preventScroll: true });
    },
    [commitHistory, jumpAnchor, motion, notify],
  );

  const openingRef = useRef(false);
  const openFolder = useCallback(async () => {
    if (openingRef.current) return; // a ref, not state: two presses in the same frame cannot start two dialogs
    openingRef.current = true;
    setOpening(true);
    setOpenError(null);
    try {
      const result = await window.andw.openFolder();
      if (result.status === 'busy') return;
      if (result.status === 'opened') {
        loadSeq.current++;
        setSetupFor(null); // a wizard of the previous folder must not be carried over to the new one
        setSnapshot(result.snapshot);
        setSelectedPath(null);
        setFolderPath(null);
        setDoc(null);
        metadataRef.current = EMPTY_METADATA;
        setMetadata(EMPTY_METADATA);
        commitHistory(pushPlace(EMPTY_HISTORY, { kind: 'overview' }));
      } else if (result.status === 'error') {
        setOpenError(result.message);
        if (snapshot) notify('warning', result.message);
      }
    } catch {
      setOpenError('フォルダを開けませんでした。');
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  }, [snapshot, notify, commitHistory]);

  const reload = useCallback(async () => {
    if (!snapshot || reloading) return;
    setReloading(true);
    const result = await window.andw.reloadRoot(snapshot.rootId);
    setReloading(false);
    if (!result.ok) {
      notify('warning', result.message);
      return;
    }
    setSnapshot(result.snapshot);
    if (selectedPath) void loadDocument(result.snapshot.rootId, selectedPath);
    notify('success', '最新の内容に更新しました。');
  }, [snapshot, reloading, selectedPath, loadDocument, notify]);

  // ---- Automatic reflection of external changes -------------------------------------------------------------------
  // Main watches the opened root (read-only) and sends debounced notices. Here they are merged into ONE sync loop (no chains):
  // re-scan the tree (sidebar / ANDW.md definitions), then silently re-read the selected document when it may have changed.
  const rootIdRef = useRef<string | null>(null);
  rootIdRef.current = snapshot?.rootId ?? null;
  // Retry counter / "told the user once" marker of refreshDocument (the queue itself lives in the sync loop, see root-sync.ts).
  const syncState = useRef({ retries: 0, noticeFor: '' as string });

  const refreshDocument = useCallback(
    async (rootId: string, path: string): Promise<void> => {
      const stale = () => rootIdRef.current !== rootId || selectedRef.current !== path;
      const previous = docRef.current;
      const previousText = previous?.status === 'ready' && previous.path === path ? previous.result.content : null;
      let res = await window.andw.readDocument(rootId, path);
      // A save in progress (truncate-then-write, delete-then-create, a lock): a few short retries before believing it.
      for (let attempt = 1; attempt <= 3 && !stale(); attempt++) {
        const emptied = res.ok && res.content.trim() === '' && previousText !== null && previousText.trim() !== '';
        const transient = !res.ok && (res.code === 'not-found' || res.code === 'read-failed');
        if (!emptied && !transient) break;
        await new Promise((r) => setTimeout(r, 150 * attempt));
        res = await window.andw.readDocument(rootId, path);
      }
      if (stale()) return;
      const st = syncState.current;
      if (res.ok) {
        st.retries = 0;
        st.noticeFor = '';
        const cur = docRef.current;
        if (cur?.status === 'ready' && cur.path === res.path && cur.result.content === res.content) return; // nothing visible changed
        // Same path, ready → ready: swapped in place (no document-switch animation, scroll position and history untouched).
        setDoc({ status: 'ready', path: res.path, result: res, parsed: parseMarkdown(res.content) });
        // Local history (opt-in per folder): the document changed on disk — the main process debounces, re-reads and saves it only if it is on and stable.
        void Promise.resolve(window.andw.snapshotCapture({ rootId, path: res.path })).catch(() => undefined);
        return;
      }
      if (res.code === 'read-failed') {
        // Keep showing the last good content (never blank / wrong), tell the user once, and try again shortly.
        if (st.noticeFor !== path) {
          st.noticeFor = path;
          notify('warning', '文書を読み込めませんでした。直前の内容を表示しています（自動で再試行します）。');
        }
        if (st.retries < 3) {
          st.retries += 1;
          window.setTimeout(() => {
            if (rootIdRef.current !== rootId) return;
            syncLoopRef.current?.request(rootId, { paths: [path] });
          }, 2000 * st.retries);
        }
        return;
      }
      // Gone / moved / no longer readable here: say so instead of pretending the old text is the current file.
      setDoc({ status: 'error', path, result: res });
      if (st.noticeFor !== path) {
        st.noticeFor = path;
        notify('warning', res.code === 'not-found' ? '表示中の文書が削除または移動されました。' : res.message);
      }
    },
    [notify],
  );

  // The queue is keyed by root and structural notices revalidate the selection (src/renderer/root-sync.ts).
  const refreshDocumentRef = useRef(refreshDocument);
  refreshDocumentRef.current = refreshDocument;
  const syncLoopRef = useRef<SyncLoop | null>(null);
  if (syncLoopRef.current === null) {
    syncLoopRef.current = createSyncLoop({
      currentRootId: () => rootIdRef.current,
      selectedPath: () => selectedRef.current,
      reload: (rootId) => window.andw.reloadRoot(rootId),
      applyReload: (rootId, result) => {
        if (result.ok) setSnapshot((prev) => (prev && prev.rootId === rootId && JSON.stringify(prev) === JSON.stringify(result.snapshot) ? prev : result.snapshot));
      },
      refresh: (rootId, path) => refreshDocumentRef.current(rootId, path),
    });
  }

  useEffect(() => {
    const off = window.andw.onRootChanged((n) => {
      if (!n || typeof n.rootId !== 'string' || n.rootId !== rootIdRef.current || !Array.isArray(n.paths)) return; // a stale / foreign notice
      if (n.kind === 'problem') {
        notify('info', typeof n.message === 'string' ? n.message.slice(0, 200) : 'フォルダの監視を再接続しています。');
        return;
      }
      syncLoopRef.current?.request(n.rootId, { paths: n.paths.filter((p): p is string => typeof p === 'string'), rescan: n.rescan === true, structural: n.structural === true });
    });
    return off;
  }, [notify]);

  // ANDW.md creation wizard: one target at a time, for the folder that was open when it started.
  const closeSetup = useCallback(() => setSetupFor(null), []);
  const startSetup = useCallback((target: SetupTarget) => { if (rootIdRef.current) setSetupFor({ rootId: rootIdRef.current, target, mode: 'create' }); }, []);
  /** From the note on a document that no ANDW.md entry covers: the folder and the document are the ones that note was shown for. */
  const registerDocument = useCallback((offer: Exclude<RegistrationOffer, { mode: 'none' }>, shownRootId: string) => {
    if (rootIdRef.current !== shownRootId) return;
    setSetupFor((cur) => cur ?? { rootId: shownRootId, target: offer.target, mode: offer.mode, docPath: offer.docPath });
  }, []);
  const registrationFor = useCallback((path: string): RegistrationOffer | null => (snapshot ? offerForDocument(snapshot, path) : null), [snapshot]);
  const refreshAfterSetup = useCallback((rootId: string) => {
    if (rootIdRef.current === rootId) syncLoopRef.current?.request(rootId, { paths: [], rescan: true, structural: true });
  }, []);
  const setupCreated = useCallback(
    (rootId: string, result: Extract<SetupCommitResult, { ok: true }> | Extract<SetupAddCommitResult, { ok: true }>) => {
      if (rootIdRef.current !== rootId) return; // another folder is on screen now: say nothing about this one
      const fresh = result.snapshot;
      if (fresh && fresh.rootId === rootId) setSnapshot(fresh);
      else refreshAfterSetup(rootId);
      const verb = 'addedCount' in result ? '文書をANDW.mdに追加しました。' : 'ANDW.mdを作成しました。';
      notify('success', fresh ? `${verb}確認済みの内容と一致しています。` : `${verb}（画面の再読込には失敗しました。「再読込」で最新の状態にしてください）。`);
    },
    [notify, refreshAfterSetup],
  );

  /** Copies target-scoped setup instructions. Only on a button press; main re-reads the state and refuses a stale one. */
  const copySetup = useCallback(
    async (target: SetupTarget) => {
      const rootId = rootIdRef.current;
      if (!rootId) return;
      let result: CopySetupResult;
      try {
        result = await window.andw.copySetupInstructions(rootId, target.targetId, { status: target.status, kind: target.kind, dirPath: target.dirPath, definitionPath: target.definitionPath, fingerprint: target.fingerprint });
      } catch {
        result = { ok: false, code: 'copy-failed', message: 'コピーできませんでした。' };
      }
      if (rootIdRef.current !== rootId) return; // another folder was opened meanwhile: say nothing about the old one
      if (result.ok) {
        notify('success', `${SETUP_MODE_LABEL[result.mode]}をクリップボードにコピーしました（対象: ${target.name}）。AIエージェントに貼り付けてください。ANDWはファイルを変更していません。`);
        return;
      }
      notify('warning', result.message);
      if (result.code === 'stale' || result.code === 'target-not-found' || result.code === 'unavailable') syncLoopRef.current?.request(rootId, { paths: [], rescan: true, structural: true }); // quiet refresh of the state shown
    },
    [notify],
  );

  // Category / tag metadata for the open root (local to ANDW, never written into the documents).
  useEffect(() => {
    if (!snapshot) return;
    let alive = true;
    window.andw.getMetadata(snapshot.rootId).then(
      (m) => {
        if (!alive) return;
        metadataRef.current = m;
        setMetadata(m);
      },
      () => {
        if (!alive) return;
        metadataRef.current = EMPTY_METADATA;
        setMetadata(EMPTY_METADATA);
      },
    );
    return () => {
      alive = false;
    };
  }, [snapshot?.rootId]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveMetadata = useCallback(
    (next: RootMetadata) => {
      if (!snapshot) return;
      metadataRef.current = next;
      setMetadata(next);
      const seq = ++metaSeq.current;
      window.andw.setMetadata(snapshot.rootId, next).then(
        (saved) => {
          if (seq !== metaSeq.current) return;
          setMetaSaveFailed(false);
          metadataRef.current = saved;
          setMetadata(saved);
        },
        () => {
          if (seq !== metaSeq.current) return;
          setMetaSaveFailed(true);
          notify('warning', 'カテゴリ/タグを保存できませんでした。このままでは再起動すると失われます。');
        },
      );
    },
    [snapshot, notify],
  );

  // Runs when a document is actually on screen (after any exit animation): restore scroll / jump to a pending anchor.
  const handleShown = useCallback(
    (shown: DocState) => {
      if (shown.status !== 'ready') return;
      if (pendingScroll.current !== null) {
        const top = pendingScroll.current;
        pendingScroll.current = null;
        // Immediately (the document is already in the DOM): a rAF here could land after the user's first scroll.
        scrollRef.current?.scrollTo({ top });
      } else if (pendingFragment.current) {
        const fragment = pendingFragment.current;
        pendingFragment.current = null;
        requestAnimationFrame(() => jumpTo(fragment));
      }
    },
    [jumpTo],
  );

  const links: LinkHandlers = useMemo(
    () => ({
      onAnchor: (fragment) => jumpAnchor(fragment),
      onDocument: (path, fragment) => select(path, fragment),
      onExternal: (url) => void window.andw.openExternal(url),
      onBlocked: (message) => notify('warning', message),
      onFolder: (path) => openFolderView(path),
      hasFolder: (path) => (snapshot ? treeHasDir(snapshot.tree, path) : false),
    }),
    [jumpAnchor, select, notify, openFolderView, snapshot],
  );

  const entryFor = useCallback(
    (path: string | null) => {
      if (!snapshot || !path) return null;
      for (const project of snapshot.projects) {
        const found = project.documents.find((d) => d.path === path);
        if (found) return { doc: found, project };
      }
      return null;
    },
    [snapshot],
  );
  const entry = useMemo(() => entryFor(selectedPath), [entryFor, selectedPath]);

  /**
   * Tag editor for a given document path. The pane asks for the path it is actually SHOWING (during a staged switch that is
   * still the old document), so an old body never appears with the new document's role/project/tags.
   */
  const tagEditorFor = useCallback(
    (path: string): TagEditor | null => {
      const e = entryFor(path);
      if (!e || !snapshot) return null;
      return {
        tags: tagsOf(e.doc, e.project.id, metadata),
        suggestions: collectTags(snapshot.projects, metadata).map((t) => t.name),
        saveFailed: metaSaveFailed,
        onChange: (tags: string[]) => saveMetadata(withDocTags(metadataRef.current, e.project.id, e.doc.id, tags)),
      };
    },
    [entryFor, snapshot, metadata, metaSaveFailed, saveMetadata],
  );

  const sourceOpen = settings.layout.sourcePane;
  // Narrow-window plan (ADR-044): while the source pane is open and the document would be too narrow, the right panel and then the
  // left sidebar fold away; closing the source (or a wider window) restores them. A panel the user toggled by hand is never overridden.
  const [viewW, setViewW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setViewW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const [leftManual, setLeftManual] = useState<boolean | null>(null);
  const [rightManual, setRightManual] = useState<boolean | null>(null);
  useEffect(() => { if (!sourceOpen) setRightManual(null); }, [sourceOpen]); // the choice made beside the source ends with it (it is persisted already)
  const panels = planPanels({ vw: viewW, sourceOpen, sourceWidth, outlineWanted: settings.layout.outlinePanel && Boolean(doc), rightManual, leftManual });
  const outlineOpen = panels.right && Boolean(doc);
  const outlineFolded = panels.autoRight && Boolean(doc); // still mounted, 0 px wide: the grid keeps its column count so the source track animates
  const toggleOutline = useCallback(() => {
    if (sourceOpen) {
      const next = !outlineOpen;
      setRightManual(next);
      if (next !== settings.layout.outlinePanel) void update({ layout: { outlinePanel: next } });
    } else void update({ layout: { outlinePanel: !settings.layout.outlinePanel } });
  }, [update, sourceOpen, outlineOpen, settings.layout.outlinePanel]);
  const toggleSidebar = useCallback(() => setLeftManual(!panels.left), [panels.left]);
  const toggleSource = useCallback(() => void update({ layout: { sourcePane: !sourceOpen } }), [update, sourceOpen]);

  // Rich only: delegated press / hover / keyboard FX. Every handler re-checks richFxOn(), so switching level needs no re-install.
  useEffect(() => installRichFx(), []);
  useEffect(() => installScenes(), []);

  // Rich only: the boundary of the source pane carries a light line while it opens / closes (mask + line, not a plain slide).
  const sourceFirst = useRef(true);
  useEffect(() => {
    if (sourceFirst.current) {
      sourceFirst.current = false;
      return;
    }
    if (!richFxOn()) return;
    let id = 0;
    let tries = 0;
    const play = () => {
      const pane = document.querySelector('.source-pane');
      if (!pane) {
        // The pane mounts one render after the setting flips; wait a few frames for it.
        if (++tries < 10) id = requestAnimationFrame(play);
        return;
      }
      const r = pane.getBoundingClientRect();
      if (r.width < 40) return;
      const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      if (sourceOpen) sweepLine(rect, { ms: 560 });
      else {
        afterimage(rect, { dx: -24, ms: 320 });
        sweepLine(rect, { ms: 360, reverse: true });
      }
    };
    id = requestAnimationFrame(play);
    return () => cancelAnimationFrame(id);
  }, [sourceOpen]);

  useEffect(() => {
    if (sourceOpen) {
      setSourceMounted(true);
      return;
    }
    const ms = cssDurationMs('--andw-dur-sheet');
    if (ms <= 0) {
      setSourceMounted(false);
      return;
    }
    const id = window.setTimeout(() => setSourceMounted(false), ms);
    return () => window.clearTimeout(id);
  }, [sourceOpen]);

  // Source pane width: smooth locally while dragging, persisted shortly after.
  useEffect(() => setSourceWidth(settings.layout.sourceWidth), [settings.layout.sourceWidth]);
  const resizeSource = useCallback(
    (width: number) => {
      setSourceWidth(width);
      window.clearTimeout(widthTimer.current);
      widthTimer.current = window.setTimeout(() => void update({ layout: { sourceWidth: width } }), 300);
    },
    [update],
  );

  // Toolbar ⇄ dock: scrolling down docks, scrolling up (or near the top) restores the toolbar.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !snapshot) return;
    let last = el.scrollTop;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const top = el.scrollTop;
        const max = el.scrollHeight - el.clientHeight;
        setProgress(max > 0 ? Math.min(1, top / max) : 0);
        // Capture before updating `last`: React runs the updater later, and a closure over `last` would see delta 0.
        const before = last;
        last = top;
        setDocked((prev) => nextDocked(prev, before, top));
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [snapshot]);

  // Navigation / content swap can leave us at the top (or on a page too short to scroll) without any scroll event:
  // make sure the toolbar is back in those cases. A restored scroll position (> top) keeps / sets the dock via the scroll event.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => setDocked((prev) => dockAfterContentChange(prev, el.scrollTop, el.scrollHeight > el.clientHeight + 1)));
    return () => cancelAnimationFrame(id);
  }, [selectedPath, folderPath, doc?.status, doc?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const modalInUse = () => modalInUseRef.current && document.querySelector('dialog[open]') !== null;
    const onKey = (e: KeyboardEvent) => {
      if (printOpenRef.current) return; // the print preview is modal: nothing behind it reacts to the keyboard
      // A modal that is IN USE owns the keyboard: no global shortcut may act on the screen behind it. In use = its React open state is true AND its
      // dialog is really open. A dialog that is only playing its closing animation (state already false, DOM still open ~220ms) does not count, and
      // neither does one that was just closed natively (Escape: DOM closed, the state catches up a moment later): Ctrl+K / Ctrl+O pressed right after work.
      if (modalInUse()) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        openPrintRef.current();
      } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        toggleSource();
      } else if (ctrl && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        // Switching folders is stricter: also while a dialog is still closing (its DOM is open), a folder switch behind it could carry its state over.
        if (document.querySelector('dialog[open]')) return;
        void openFolder();
      } else if (ctrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (snapshot) openSearch();
      } else if (ctrl && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (ctrl && e.key === '\\') {
        e.preventDefault();
        toggleOutline();
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        back();
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        forward();
      } else if (e.key === 'F5' || (ctrl && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        void reload();
      }
    };
    // Mouse "back"/"forward" buttons.
    const onMouse = (e: MouseEvent) => {
      if (printOpenRef.current || modalInUse()) return;
      if (e.button === 3) { e.preventDefault(); back(); }
      else if (e.button === 4) { e.preventDefault(); forward(); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
    };
  }, [openFolder, reload, toggleOutline, toggleSource, back, forward, snapshot]);

  const searchItems = useMemo(() => (snapshot ? buildSearchItems(snapshot, metadata) : []), [snapshot, metadata]);
  const toTop = useCallback(() => scrollRef.current?.scrollTo({ top: 0, behavior: motion === 'on' ? 'smooth' : 'auto' }), [motion]);

  if (!appearance.loaded) return <div className="boot" aria-busy="true" />;

  const showSource = Boolean(snapshot) && sourceOpen; // drives the grid track (animates to 0 when closing)
  const crumbPath = selectedPath ?? folderPath ?? '';
  const nav = { canBack: canGoBack(hist), canForward: canGoForward(hist), onBack: back, onForward: forward, onSearch: openSearch };
  const classes = ['app', snapshot ? 'has-root' : '', snapshot && (outlineOpen || outlineFolded) && doc ? 'has-outline' : '', snapshot && outlineFolded ? 'outline-folded' : '', snapshot && !panels.left ? 'left-hidden' : '', snapshot && (panels.autoLeft || panels.autoRight) ? 'panels-folded' : '', showSource ? 'has-source' : '', docked && snapshot ? 'is-docked' : ''].filter(Boolean).join(' ');

  return (
    <div className={classes} style={{ ['--source-w' as string]: `${sourceWidth}px` }}>
      <a className="skip-link" href="#main-content" onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>
        本文へ移動
      </a>
      <TitleBar hasRoot={Boolean(snapshot)} {...(snapshot ? { rootName: snapshot.folderName } : {})} opening={opening} onOpen={openFolder} onSettings={() => setSettingsOpen(true)} />
      {snapshot && (
        <Toolbar
          {...nav}
          rootTitle={snapshot.title}
          path={crumbPath}
          isFile={selectedPath !== null}
          docked={docked}
          reloading={reloading}
          outlineOpen={outlineOpen}
          sourceOpen={sourceOpen}
          canOrganize={snapshot.projects.length > 0}
          canPrint={canPrint}
          canHistory={doc?.status === 'ready' && selectedPath !== null}
          onHistory={() => setHistoryOpen(true)}
          onPrint={openPrint}
          onFolder={openFolderView}
          onOpen={openFolder}
          onReload={reload}
          sidebarOpen={panels.left}
          overviewActive={selectedPath === null && folderPath === null}
          onOverview={showOverview}
          onToggleSidebar={toggleSidebar}
          onToggleOutline={toggleOutline}
          onToggleSource={toggleSource}
          onOrganize={() => setOrganizeOpen(true)}
          onSettings={() => setSettingsOpen(true)}
        />
      )}
      {!snapshot ? (
        <Welcome opening={opening} error={openError} onOpen={openFolder} />
      ) : (
        <div className="workbench">
          <Sidebar
            hidden={!panels.left}
            key={snapshot.rootId}
            snapshot={snapshot}
            selectedPath={selectedPath}
            onSelect={(p) => select(p)}
            onShowOverview={showOverview}
            overviewActive={selectedPath === null && folderPath === null}
            metadata={metadata}
            onOrganize={() => setOrganizeOpen(true)}
          />
          <div className="source-slot" aria-hidden={!sourceOpen || undefined}>
            {sourceMounted && (
              <SourcePane
                content={doc?.status === 'ready' ? doc.result.content : null}
                path={doc?.status === 'ready' ? doc.path : null}
                width={sourceWidth}
                onResize={resizeSource}
                onClose={toggleSource}
                closing={!sourceOpen}
              />
            )}
          </div>
          <main id="main-content" className="canvas" ref={scrollRef} tabIndex={-1}>
            <div className="canvas-inner">
              {doc ? (
                <DocumentPane state={doc} entryFor={entryFor} rootId={snapshot.rootId} theme={appearance.theme} links={links} onRetry={() => selectedPath && select(selectedPath)} onShown={handleShown} tagEditorFor={tagEditorFor} registrationFor={registrationFor} onRegister={registerDocument} />
              ) : folderPath !== null ? (
                <FolderView snapshot={snapshot} path={folderPath} onFolder={openFolderView} onDocument={(p) => select(p)} />
              ) : (
                <Overview snapshot={snapshot} onSelect={(p) => select(p)} onCopySetup={copySetup} onStartSetup={startSetup} />
              )}
            </div>
          </main>
          {(outlineOpen || outlineFolded) && doc && <Outline state={doc} entry={entry} quick={snapshot?.kind === 'quick'} scrollRef={scrollRef} onJump={jumpAnchor} onJumpSpec={jumpSpec} folded={outlineFolded} />}
        </div>
      )}
      {snapshot && (
        <Dock
          {...nav}
          visible={docked}
          rootTitle={snapshot.title}
          path={crumbPath}
          isFile={selectedPath !== null}
          progress={progress}
          sourceOpen={sourceOpen}
          canPrint={canPrint}
          onPrint={openPrint}
          onFolder={openFolderView}
          onToggleSource={toggleSource}
          onSettings={() => setSettingsOpen(true)}
          onTop={toTop}
        />
      )}
      {snapshot && setupFor && setupFor.rootId === snapshot.rootId && <SetupWizard key={`${setupFor.rootId}:${setupFor.target.targetId}:${setupFor.mode}:${setupFor.docPath ?? ''}`} snapshot={snapshot} target={setupFor.target} mode={setupFor.mode} {...(setupFor.docPath !== undefined ? { preselect: setupFor.docPath } : {})} onClose={closeSetup} onCreated={setupCreated} onRefresh={refreshAfterSetup} />}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} appearance={appearance} rootId={snapshot?.rootId ?? null} docPath={selectedPath} />
      {snapshot && <SearchPalette open={searchOpen} items={searchItems} onClose={() => setSearchOpen(false)} onPick={(p) => select(p)} />}
      {snapshot && <OrganizeDialog open={organizeOpen} onClose={() => setOrganizeOpen(false)} projects={snapshot.projects} entry={entry} metadata={metadata} onChange={saveMetadata} saveFailed={metaSaveFailed} />}
      {snapshot && <GitHistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} rootId={snapshot.rootId} docPath={doc?.status === 'ready' ? doc.path : null} onRestored={(path) => { void refreshDocument(snapshot.rootId, path); }} />}
      {snapshot && printTarget && (
        <PrintPreview target={printTarget} role={entryFor(printTarget.path) ? ROLE_META[entryFor(printTarget.path)!.doc.role].label : null} projectName={entryFor(printTarget.path)?.project.name ?? null} rootId={snapshot.rootId} onClose={() => setPrintTarget(null)} onNotify={(tone, text) => setToast({ id: Date.now(), tone, text })} />
      )}
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}
