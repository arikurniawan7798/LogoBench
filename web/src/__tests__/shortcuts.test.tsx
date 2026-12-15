import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createShortcutMatcher, isTypingTarget, SHORTCUTS_KEY, type KeyLike } from "../shortcuts";
import { ShortcutsProvider, ShortcutsButton } from "../components/Shortcuts";
import { THEME_KEY } from "../theme";
import type { Route } from "../router";

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  target: document.body,
  timeStamp: 0,
  ...extra,
});

describe("createShortcutMatcher", () => {
  it("maps ? to help and t to the theme", () => {
    const m = createShortcutMatcher();
    expect(m(key("?", { shiftKey: true }))).toEqual({ type: "help" });
    expect(m(key("t"))).toEqual({ type: "theme" });
  });

  it("g then a letter goes to a page, within the time window only", () => {
    const m = createShortcutMatcher(1000);
    expect(m(key("g", { timeStamp: 0 }))).toEqual({ type: "pending" });
    expect(m(key("c", { timeStamp: 500 }))).toEqual({ type: "go", page: "compare" });
    expect(m(key("g", { timeStamp: 600 }))).toEqual({ type: "pending" });
    expect(m(key("h", { timeStamp: 600 + 1001 }))).toBeNull();
    for (const [letter, page] of [
      ["h", "home"],
      ["c", "compare"],
      ["f", "forms"],
      ["t", "tools"],
      ["s", "settings"],
    ] as const) {
      m(key("g"));
      expect(m(key(letter))).toEqual({ type: "go", page });
    }
  });

  it("g followed by an unknown key cancels the sequence (and that key does nothing)", () => {
    const m = createShortcutMatcher();
    m(key("g"));
    expect(m(key("x"))).toBeNull();
    expect(m(key("c"))).toBeNull();
  });

  it("digits 1 to 7 pick a project tab", () => {
    const m = createShortcutMatcher();
    expect(m(key("1"))).toEqual({ type: "tab", index: 0 });
    expect(m(key("7"))).toEqual({ type: "tab", index: 6 });
    expect(m(key("8"))).toBeNull();
    expect(m(key("0"))).toBeNull();
  });

  it("/ focuses search", () => {
    expect(createShortcutMatcher()(key("/"))).toEqual({ type: "search" });
  });

  it("ignores Ctrl, Cmd and Alt combinations, and Shift except for ?", () => {
    const m = createShortcutMatcher();
    expect(m(key("t", { ctrlKey: true }))).toBeNull();
    expect(m(key("t", { metaKey: true }))).toBeNull();
    expect(m(key("t", { altKey: true }))).toBeNull();
    expect(m(key("T", { shiftKey: true }))).toBeNull();
    expect(m(key("1", { ctrlKey: true }))).toBeNull();
  });

  it("ignores keys typed into fields", () => {
    const m = createShortcutMatcher();
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    for (const target of [input, textarea, select, editable]) {
      expect(isTypingTarget(target)).toBe(true);
      expect(m(key("t", { target }))).toBeNull();
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    expect(isTypingTarget(checkbox)).toBe(false);
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
  });
});

/* ---------- provider ---------- */

const home: Route = { page: "home" };
const project: Route = { page: "project", id: "p1", tab: "review" };

function setup(route: Route = home) {
  const user = userEvent.setup();
  const view = render(
    <ShortcutsProvider route={route}>
      <ShortcutsButton />
      <input aria-label="Filter logos" data-shortcut-search="" />
      <input aria-label="Other field" />
    </ShortcutsProvider>,
  );
  return { user, ...view };
}

beforeEach(() => {
  window.location.hash = "";
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});
afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("ShortcutsProvider", () => {
  it("? opens the Keyboard shortcuts dialog listing the shortcuts; Esc closes it and focus returns", async () => {
    const { user } = setup();
    const button = screen.getByRole("button", { name: /keyboard shortcuts/i });
    button.focus();
    await user.keyboard("?");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveTextContent(/go to compare/i);
    expect(dialog).toHaveTextContent(/cycle the theme/i);
    expect(dialog).toHaveTextContent(/show this help/i);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("the sidebar button opens the dialog too", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: /keyboard shortcuts/i }));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("g c navigates to Compare; typing in a field does not", async () => {
    const { user } = setup();
    await user.keyboard("gc");
    expect(window.location.hash).toBe("#/compare");
    window.location.hash = "";
    await user.click(screen.getByLabelText("Other field"));
    await user.keyboard("gs");
    expect(window.location.hash).toBe("");
    expect(screen.getByLabelText("Other field")).toHaveValue("gs");
  });

  it("digits switch project tabs only on a project page", async () => {
    const { user, unmount } = setup(project);
    await user.keyboard("5");
    expect(window.location.hash).toBe("#/projects/p1/mockups");
    unmount();
    window.location.hash = "";
    const again = setup(home);
    await again.user.keyboard("5");
    expect(window.location.hash).toBe("");
  });

  it("/ focuses the page's search field without typing the slash", async () => {
    const { user } = setup();
    await user.keyboard("/");
    const field = screen.getByLabelText("Filter logos");
    expect(field).toHaveFocus();
    expect(field).toHaveValue("");
  });

  it("t cycles Light, Dark, Auto and saves the choice", async () => {
    const { user } = setup();
    await user.keyboard("t");
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    await user.keyboard("t");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
    await user.keyboard("t");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(await screen.findByText("Theme: Auto")).toBeInTheDocument();
  });

  it("single-key shortcuts can be turned off from the dialog (WCAG 2.1.4); ? still opens help", async () => {
    const { user } = setup();
    await user.keyboard("?");
    await user.click(await screen.findByRole("checkbox", { name: /single-key shortcuts/i }));
    expect(window.localStorage.getItem(SHORTCUTS_KEY)).toBe("off");
    await user.keyboard("{Escape}");
    await user.keyboard("gc");
    expect(window.location.hash).toBe("");
    await user.keyboard("t");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    await user.keyboard("?");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("ignores shortcuts while another modal dialog is open", () => {
    setup();
    const d = document.createElement("dialog");
    d.setAttribute("open", "");
    document.body.appendChild(d);
    act(() => {
      fireEvent.keyDown(document.body, { key: "g" });
      fireEvent.keyDown(document.body, { key: "c" });
    });
    expect(window.location.hash).toBe("");
    d.remove();
  });
});
