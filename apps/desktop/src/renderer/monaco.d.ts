declare module 'monaco-editor/editor/editor.main' {
  export * from 'monaco-editor';
}

// The pinned Monaco context-menu service exposes lifecycle events shared by all
// editor surfaces. Keep the internal dependency limited to this adapter.
declare module 'monaco-editor/editor/standalone/browser/standaloneServices' {
  export const StandaloneServices: {
    get<T>(service: unknown): T;
    withServices(callback: () => import('monaco-editor').IDisposable): import('monaco-editor').IDisposable;
  };
}
// What an editor command reports to the person (`editor/monaco-notifications.ts`).
declare module 'monaco-editor/platform/notification/common/notification' {
  export const INotificationService: unknown;
}
declare module 'monaco-editor/platform/contextview/browser/contextView' {
  export const IContextMenuService: unknown;
}
// The key of an editor action as the editor itself writes it, for the app's own menu and command list.
declare module 'monaco-editor/platform/keybinding/common/keybinding' {
  export const IKeybindingService: unknown;
}
declare module 'monaco-editor/platform/contextkey/common/contextkey' {
  export const IContextKeyService: unknown;
}
// The text of a file the editor shows without it being open (`editor/monaco-file-models.ts`).
declare module 'monaco-editor/editor/common/services/resolverService' {
  export const ITextModelService: unknown;
}

// A large file's text enters and leaves its model in pieces (`editor/monaco-large-text.ts`).
declare module 'monaco-editor/editor/common/services/model' {
  export const IModelService: unknown;
}
declare module 'monaco-editor/editor/common/languages/language' {
  export const ILanguageService: unknown;
}
declare module 'monaco-editor/editor/common/model/textModel' {
  export function createTextBufferFactoryFromSnapshot(snapshot: import('monaco-editor').editor.ITextSnapshot): unknown;
}

// Register the ported VS Code action with the real contribution registry so it
// participates in keybindings, getAction() and Monaco's command palette.
declare module 'monaco-editor/editor/browser/editorExtensions' {
  export abstract class EditorAction {
    constructor(options: {
      id: string; label: string; precondition?: undefined;
      kbOpts: { kbExpr: null; primary: number; weight: number };
    });
    abstract run(accessor: unknown, editor: import('monaco-editor').editor.ICodeEditor): void;
  }
  export function registerEditorAction(action: new () => EditorAction): EditorAction;
}
