import { EditorView, basicSetup } from "codemirror";
import { CodeMirror, Vim, vim } from "..";
import { xml } from "@codemirror/lang-xml";
import { javascript } from "@codemirror/lang-javascript";
import {vimTests} from "@replit/codemirror-vim-core/test/vim_test.js"
import { indentUnit } from "@codemirror/language";
import { EditorState, Compartment, Transaction, StateEffect } from "@codemirror/state";
import {indentWithTab, history, undoDepth, redoDepth, insertNewlineAndIndent, deleteCharBackward, cursorCharLeft, isolateHistory} from "@codemirror/commands";
import {autocompletion, startCompletion, closeCompletion, completionStatus, acceptCompletion, pickedCompletion} from "@codemirror/autocomplete";
import { keymap, drawSelection } from "@codemirror/view";

import * as View from "@codemirror/view";

/**@type {any}*/
var disabled = {
  vim_ex_set_filetype: 1,
  vim_ex_set_filetype_null: 1,
  
  vim_zb_to_bottom: 1,
  vim_zt_to_top: 1,
  "vim_zb<zz": 1,
};

describe("Vim extension", () => {
  /**@type {HTMLDivElement}*/
  var root;
  var Pos = CodeMirror.Pos;
  function addRoot() {
    if (!root) {
      root = document.createElement("div");
      root.id = "testground";
      root.style.height = "300px";
      root.style.position = "fixed";
      root.style.top = "100px";
      root.style.right = "100px";
      root.style.width = "500px";
    }
    document.body.appendChild(root);
  }
  addRoot();
  /**@type {EditorView|null}*/
  var lastView;
  function CM(place, options) {
    addRoot();
    if (lastView) lastView.destroy();

    var view = new EditorView({
      doc: options.value,
      extensions: [
        vim({}),
        basicSetup,
        options.mode == "xml" ? xml() : javascript(),
        EditorState.tabSize.of(options.tabSize || options.indentUnit || 4),
        indentUnit.of(
          options.indentWithTabs ? "\t" : " ".repeat(options.indentUnit || 2)
        ),
        options.lineWrapping && EditorView.lineWrapping,
        keymap.of([indentWithTab]),
    ].filter(Boolean),
      parent: root,
    });
    lastView = view;
    window.view = view;

    view.cm.getInputField()._handleInputEventForTest = function (text) {
      view.cm.replaceSelection(text);
    };

    view.dom.style.backgroundColor = "white";
    view.cm.setSize(420, 300);
    // without calling refresh cursor movement commands of codemirror 6 do not work
    view.cm.refresh();

    return view.cm;
  }

  Object.defineProperty(CM, "isMac",  {
    get() { return CodeMirror.isMac },
    set(value) { CodeMirror.isMac = value },
    configurable: true,
  });
  CM.defineMode = () => {};
  CM.on = CodeMirror.on;
  CM.off = CodeMirror.off;
  CM.Vim = Vim;
  CM.Pos = function (a, b) {
    return new Pos(a, b);
  };
  CM.commands = CodeMirror.commands;
  // workaround for cm6 not indenting after unclosed {
  CM.commands.newlineAndIndent = function (cm) {
    var oldCursor = cm.getCursor();
    var oldLine = cm.getLine(oldCursor.line).slice(0, oldCursor.ch);
    var indent = /^\s*/.exec(oldLine)?.[0];
    if (/[{[(]$/.test(oldLine)) {
      if (cm.getOption("indentWithTabs")) {
        indent += "\t";
      } else {
        indent += " ".repeat(cm.getOption("indentUnit"));
      }
    }
    cm.replaceSelection("\n" + indent);
  };
  var onlyType = /\bonly=(\w+)\b/.exec(location.search)?.[1];
  /**
   * @param {string} name
   * @param {() => void} fn
   */
  function transformTest(name, fn) {
    if (disabled[name]) {
      return it.skip(name, function () {});
    }
    if (onlyType && localStorage[name] && localStorage[name] !== onlyType)
      return;
    return it(name, async function () {
      if (onlyType) localStorage[name] = "fail";
      await fn();
      if (onlyType) localStorage[name] = "pass";
      if (lastView) {
        // TODO without calling destroy old cm instances throw errors and break the test runner
        lastView.destroy();
        lastView = null;
      }
    });
  }
  vimTests(CM, transformTest);

  // Use real CM6 input transactions, not the shared test harness's
  // cm.replaceSelection helper (which goes through the adapter's workaround).
  describe("insert undo history", () => {
    let view;
    const effect = StateEffect.define();
    function create(doc = "", extensions = []) {
      view = new EditorView({doc, extensions: [vim(), history(), ...extensions], parent: root});
      return view;
    }
    function key(k) { Vim.handleKey(view.cm, k, "user"); }
    function type(text, time = Date.now()) {
      view.dispatch(view.state.replaceSelection(text), {
        userEvent: "input.type", annotations: Transaction.time.of(time)
      });
    }
    function doc() { return view.state.doc.toString(); }
    afterEach(() => { if (view) view.destroy(); view = undefined; });

    it("groups newlines and pauses in a single insert undo block", () => {
      create("original");
      key("i");
      const time = Date.now();
      type("first", time);
      insertNewlineAndIndent(view);
      type("second", time + 2000);
      insertNewlineAndIndent(view);
      type("third", time + 4000);
      key("<Esc>");
      eq(doc(), "first\nsecond\nthirdoriginal");
      eq(undoDepth(view.state), 1);
      key("u");
      eq(doc(), "original");
      eq(redoDepth(view.state), 1);
      key("<C-r>");
      eq(doc(), "first\nsecond\nthirdoriginal");
      eq(view.state.selection.main.head, 0);
    });

    it("does not split for effect-only transactions such as opening autocomplete", async () => {
      create("", [autocompletion({
        activateOnTyping: false,
        override: [context => ({from: context.pos, options: [{label: "suggestion"}]})]
      })]);
      key("i");
      const time = Date.now();
      type("a", time);
      eq(startCompletion(view), true);
      // Let the completion provider resolve without sleeping to simulate a pause.
      for (let i = 0; completionStatus(view.state) !== "active" && i < 50; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      eq(completionStatus(view.state), "active");
      eq(undoDepth(view.state), 1);
      eq(closeCompletion(view), true);
      view.dispatch({effects: effect.of(null)});
      type("b", time + 2000);
      key("<Esc>");
      eq(undoDepth(view.state), 1);
      key("u");
      eq(doc(), "");
    });

    it("keeps consecutive insert sessions separate, even with adjacent edits", () => {
      create();
      key("i"); type("abc"); key("<Esc>");
      key("a"); type("def"); key("<Esc>");
      eq(undoDepth(view.state), 2);
      key("u"); eq(doc(), "abc");
      key("u"); eq(doc(), "");
      key("<C-r>"); eq(doc(), "abc");
      key("<C-r>"); eq(doc(), "abcdef");
    });

    it("groups the preparatory edits of cw, o and O with typed input", () => {
      create("old text");
      key("c"); key("w"); type("new", Date.now() + 2000); key("<Esc>");
      eq(doc(), "new text");
      eq(undoDepth(view.state), 1);
      key("u"); eq(doc(), "old text");
      key("o"); type("below", Date.now() + 2000); key("<Esc>");
      eq(doc(), "old text\nbelow");
      eq(undoDepth(view.state), 1);
      key("u"); eq(doc(), "old text");
      key("O"); type("above", Date.now() + 2000); key("<Esc>");
      eq(doc(), "above\nold text");
      eq(undoDepth(view.state), 1);
      key("u"); eq(doc(), "old text");
    });

    it("splits after explicit cursor movement but not automatic cursor changes", () => {
      create();
      key("i"); type("abc");
      cursorCharLeft(view);
      type("x"); key("<Esc>");
      eq(doc(), "abxc");
      eq(undoDepth(view.state), 2);
      key("u"); eq(doc(), "abc");
      key("u"); eq(doc(), "");
    });

    it("preserves history boundaries from external document changes", () => {
      create();
      key("i"); type("abc");
      view.dispatch({changes: {from: 0, insert: "remote "},
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)]});
      type("def"); key("<Esc>");
      key("u"); eq(doc(), "remote abc");
      key("u"); eq(doc(), "remote ");
    });

    it("respects explicit history isolation", () => {
      create();
      key("i"); type("a");
      view.dispatch(view.state.replaceSelection("b"), {
        userEvent: "input.type", annotations: isolateHistory.of("full")
      });
      type("c"); key("<Esc>");
      eq(undoDepth(view.state), 3);
      key("u"); eq(doc(), "ab");
      key("u"); eq(doc(), "a");
    });

    it("keeps effect-only explicit isolation", () => {
      create();
      key("i"); type("a");
      view.dispatch({annotations: isolateHistory.of("full")});
      type("b"); key("<Esc>");
      eq(undoDepth(view.state), 2);
      key("u"); eq(doc(), "a");
    });

    it("does not add an empty undo event on entering and leaving insert mode", () => {
      create();
      key("i"); type("a"); key("<Esc>");
      key("a"); key("<Esc>");
      eq(undoDepth(view.state), 1);
      key("a"); type("b"); key("<Esc>");
      eq(undoDepth(view.state), 2);
      key("u"); eq(doc(), "a");
    });

    it("keeps native deletion metadata and continues adjacent typing", () => {
      let seenDeletion = false;
      create("", [EditorView.updateListener.of(update => {
        if (update.transactions.some(tr => tr.isUserEvent("delete.backward")))
          seenDeletion = true;
      })]);
      key("i"); type("abc");
      deleteCharBackward(view);
      eq(seenDeletion, true);
      type("d"); key("<Esc>");
      eq(doc(), "abd");
      eq(undoDepth(view.state), 1);
      key("u"); eq(doc(), "");
    });

    it("preserves completion acceptance annotations", async () => {
      let seenCompletion = false;
      create("", [
        autocompletion({
          activateOnTyping: false,
          interactionDelay: 0,
          override: [context => ({from: context.pos, options: [{label: "suggestion"}]})]
        }),
        EditorView.updateListener.of(update => {
          if (update.transactions.some(tr =>
            tr.isUserEvent("input.complete") && tr.annotation(pickedCompletion)))
            seenCompletion = true;
        })
      ]);
      key("i"); type("a");
      eq(startCompletion(view), true);
      for (let i = 0; completionStatus(view.state) !== "active" && i < 50; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      eq(acceptCompletion(view), true);
      eq(seenCompletion, true);
      key("<Esc>");
      eq(doc(), "asuggestion");
      key("u"); eq(doc(), "a");
    });

    it("retains normal-mode undo outside insert mode", () => {
      create("abc");
      key("x");
      eq(doc(), "bc");
      key("u"); eq(doc(), "abc");
    });
  });

  // extra tests 
  it("should update cursor blinkrate", function() {

    let compartement = new Compartment();
    var view = new EditorView({
      doc: "hello world",
      extensions: [
        vim({
          status: true
        }),
        basicSetup,
        compartement.of([
          drawSelection({cursorBlinkRate: 100})
        ])
    ].filter(Boolean),
      parent: root,
    }); 

    let vimCursorLayer = view.dom.querySelector(".cm-vimCursorLayer");
    if (!View.getDrawSelectionConfig) {
      eq(vimCursorLayer.style.animationDuration, "1200ms");
      return;
    }
    eq(vimCursorLayer.style.animationDuration, "100ms");
    view.dispatch({
      effects: compartement.reconfigure(drawSelection({cursorBlinkRate: 1000}))
    });
    vimCursorLayer = view.dom.querySelector(".cm-vimCursorLayer");
    eq(vimCursorLayer.style.animationDuration, "1000ms");
  })
});




function eq(a, b, _reason) {
  if(a != b)
    throw failure("Expected " + a +  " to be equal to " + b, eq);
}
function is(a) {
  if (!a) throw failure("Expected " + a +  " to be truthy", is);
}
function failure(message, root) {
  var error = new Error(message);
  if (Error.captureStackTrace)
    Error.captureStackTrace(error, root);
  return error;
}
