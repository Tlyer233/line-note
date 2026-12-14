import 'vscode'
declare module 'vscode' {
  interface CommentController {
    readonly activeCommentThread: CommentThread | undefined
  }
  interface CommentThread {
    hide(): Thenable<void>
  }
  interface WebviewEditorInset extends Disposable {
    readonly editor: TextEditor
    readonly line: number
    readonly height: number
    readonly webview: Webview
    readonly onDidDispose: Event<void>
  }
  namespace window {
    function createWebviewTextEditorInset(
      editor: TextEditor,
      line: number,
      height: number,
      options?: WebviewOptions,
    ): WebviewEditorInset
  }
}
