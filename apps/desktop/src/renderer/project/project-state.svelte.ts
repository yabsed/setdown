import type { GitHistorySelection } from '../../protocol/git-history';
import type { GitOperation } from '../../core/project/git-outcome';
import type {
  GitDiff,
  GitOutcome,
  GitSnapshot,
  ProjectEntry,
  ProjectFolder,
  ProjectSearchResult,
} from '../../protocol/desktop-api';

export type ProjectView = 'explorer' | 'search' | 'git' | 'browser' | 'language' | 'terminal';
export type VisibleProjectEntry = ProjectEntry & {
  depth: number;
  expanded: boolean;
  loading: boolean;
};
/** How the last Git action ended, shown in the Source Control view until dismissed, replaced or no longer true. */
export type GitNotice = GitOutcome & { id: number; root: string };
/** The Git action that is running, with the latest line of Git's progress meter. */
export type GitTask = { operation: GitOperation; label: string; progress: string };
export type GitDiffTabState = {
  history?: GitHistorySelection;
  id: string;
  filePath: string;
  staged: boolean;
  mode: 'rendered' | 'source';
  line: number;
  diff: GitDiff | null;
  loading: boolean;
  previewId: string | null;
  pendingPreviewId: string | null;
  previewLoading: boolean;
  previewDirty: boolean;
};

const STORAGE_KEY = 'setdown:folder-tools';

function restoredState(): {
  visible: boolean;
  open: boolean;
  activeView: ProjectView;
  folder: ProjectFolder | null;
  explorerRootExpanded: boolean;
  expanded: string[];
  searchQuery: string;
  expandedSearchGroups: string[];
  collapsedGitGroups: string[];
} {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    // A view that no longer exists (the list of file manager tabs, removed 2026-11-27) reads as the Explorer.
    const activeView = ['explorer', 'search', 'git', 'browser', 'language', 'terminal'].includes(String(value.activeView))
      ? value.activeView as ProjectView : 'explorer';
    return {
      visible: typeof value.visible === 'boolean' ? value.visible : false,
      open: value.open === true,
      activeView,
      folder: value.folder && typeof value.folder === 'object'
        && typeof (value.folder as ProjectFolder).path === 'string'
        && typeof (value.folder as ProjectFolder).name === 'string'
        ? value.folder as ProjectFolder : null,
      explorerRootExpanded: value.explorerRootExpanded !== false,
      expanded: Array.isArray(value.expanded)
        ? value.expanded.filter((path): path is string => typeof path === 'string') : [],
      searchQuery: typeof value.searchQuery === 'string' ? value.searchQuery : '',
      expandedSearchGroups: Array.isArray(value.expandedSearchGroups)
        ? value.expandedSearchGroups.filter((path): path is string => typeof path === 'string') : [],
      collapsedGitGroups: Array.isArray(value.collapsedGitGroups)
        ? value.collapsedGitGroups.filter((title): title is string => typeof title === 'string') : [],
    };
  } catch {
    return {
      visible: false,
      open: false,
      activeView: 'explorer',
      folder: null,
      explorerRootExpanded: true,
      expanded: [],
      searchQuery: '',
      expandedSearchGroups: [],
      collapsedGitGroups: [],
    };
  }
}

const restored = restoredState();

export const project = $state({
  visible: restored.visible,
  open: restored.open,
  activeView: restored.activeView,
  folder: restored.folder,
  recentFolders: [] as ProjectFolder[],
  explorerRootExpanded: restored.explorerRootExpanded,
  entries: [] as VisibleProjectEntry[],
  expanded: restored.expanded,
  searchQuery: restored.searchQuery,
  searchNotice: '',
  searchResults: [] as ProjectSearchResult[],
  expandedSearchGroups: restored.expandedSearchGroups,
  collapsedGitGroups: restored.collapsedGitGroups,
  searching: false,
  git: null as GitSnapshot | null,
  gitError: '',
  gitDiffTabs: [] as GitDiffTabState[],
  activeGitDiffId: null as string | null,
  gitDiff: null as GitDiff | null,
  gitDiffTarget: null as { filePath: string; staged: boolean } | null,
  gitDiffActive: false,
  gitDiffLoading: false,
  gitDiffMode: 'rendered' as 'rendered' | 'source',
  gitDiffPreviewLoading: false,
  gitDiffPreviewReady: false,
  gitDiffFrozen: false,
  gitDiffSnapshot: '',
  gitDiffLine: 1,
  gitLoading: false,
  gitBusy: false,
  gitTask: null as GitTask | null,
  gitNotice: null as GitNotice | null,
  commitMessage: '',
  error: '',
});

export function rememberProjectState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      visible: project.visible,
      open: project.open,
      activeView: project.activeView,
      folder: project.folder,
      explorerRootExpanded: project.explorerRootExpanded,
      expanded: project.expanded,
      searchQuery: project.searchQuery,
      expandedSearchGroups: project.expandedSearchGroups,
      collapsedGitGroups: project.collapsedGitGroups,
    }));
  } catch {
    // Session storage can be unavailable in hardened browser environments.
  }
}
