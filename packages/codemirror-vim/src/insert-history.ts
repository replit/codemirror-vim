import {Annotation, EditorState, Prec, StateEffect, StateField, Transaction} from "@codemirror/state";
import {EditorView} from "@codemirror/view";
import {isolateHistory} from "@codemirror/commands";

// null: outside insert mode; false: the next edit starts a block;
// true: subsequent edits may join the block.
const setInsertHistory = StateEffect.define<boolean>();
const insertEdit = Annotation.define<boolean>();

const insertHistoryState = StateField.define<boolean | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setInsertHistory)) value = effect.value ? false : null;
    }
    if (value === null) return null;

    if (tr.docChanged) {
      // Never join an unrelated edit (including remote or untracked edits).
      return tr.annotation(insertEdit) === true &&
        tr.annotation(isolateHistory) !== "full" &&
        tr.annotation(isolateHistory) !== "after";
    }
    if (tr.annotation(isolateHistory) ||
        (tr.isUserEvent("select") && !tr.newSelection.eq(tr.startState.selection))) {
      // Explicit isolation or cursor movement starts a new Vim undo block.
      // Selection changes accompanying edits and popup-only effects do not.
      return false;
    }
    return value;
  }
});

export function startInsertHistory(view: EditorView) {
  if (!view.state.readOnly && view.state.field(insertHistoryState) === null)
    view.dispatch({effects: setInsertHistory.of(true)});
}

export function endInsertHistory(view: EditorView) {
  if (view.state.field(insertHistoryState) !== null)
    view.dispatch({effects: setInsertHistory.of(false)});
}

export const insertHistory = [
  insertHistoryState,
  Prec.highest(EditorState.transactionFilter.of(tr => {
    const started = tr.startState.field(insertHistoryState);
    const isolation = tr.annotation(isolateHistory);
    if (started === null || !tr.docChanged ||
        tr.annotation(Transaction.remote) ||
        tr.annotation(Transaction.addToHistory) === false ||
        isolation === "full" || isolation === "after" ||
        !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;

    const first = !started || isolation === "before";
    // CodeMirror only exposes unconditional merging via composition events.
    // Reuse the workaround in cm_adapter.ts, including native typing
    // and Enter, which otherwise bypass that adapter. Preserve the original
    // event types for completion, paste and deletion (other extensions rely
    // on those). They continue to use CodeMirror's native grouping policy.
    const typing = tr.isUserEvent("input.type") ||
      tr.annotation(Transaction.userEvent) === "input";
    return [{
      annotations: first
        ? [insertEdit.of(true), isolateHistory.of("before")]
        : [insertEdit.of(true)],
      userEvent: typing
        ? (first ? "input.type.compose.start" : "input.type.compose")
        : undefined
    }, tr];
  }))
];
