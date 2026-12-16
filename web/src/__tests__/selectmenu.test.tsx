import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SelectMenu, type SelectMenuGroup } from "../components/ui";

const GROUPS: SelectMenuGroup[] = [
  { id: "fruit", label: "Fruit", options: [
    { value: "apple", label: "Apple", description: "crisp" },
    { value: "apricot", label: "Apricot", description: "soft" },
    { value: "banana", label: "Banana", description: "a long note that wraps in the list instead of overflowing the panel" },
  ] },
  { id: "veg", label: "Vegetables", options: [
    { value: "beet", label: "Beet", disabled: true },
    { value: "carrot", label: "Carrot" },
  ] },
  { id: "other", divider: true, options: [{ value: "other", label: "Other…" }] },
];

function Harness({ initial = "", disabled = false, onChange = () => {} }: { initial?: string; disabled?: boolean; onChange?: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <div>
      <SelectMenu
        id="fruit"
        label="Fruit choice"
        value={v}
        placeholder="Pick one"
        hint="Some hint"
        describedBy="extra-note"
        disabled={disabled}
        groups={GROUPS}
        onChange={(x) => {
          setV(x);
          onChange(x);
        }}
      />
      <p id="extra-note">Note about {v || "nothing"}</p>
      <button type="button">Elsewhere</button>
      <output data-testid="value">{v}</output>
    </div>
  );
}

const combo = () => screen.getByRole("combobox", { name: "Fruit choice" });
const active = () => {
  const id = combo().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
};

describe("SelectMenu", () => {
  it("roles and ARIA wiring; placeholder; closed by default", () => {
    render(<Harness />);
    const c = combo();
    expect(c.tagName).toBe("BUTTON");
    expect(c).toHaveAttribute("aria-haspopup", "listbox");
    expect(c).toHaveAttribute("aria-expanded", "false");
    expect(c).toHaveAttribute("aria-controls", "fruit-listbox");
    expect(c).toHaveAccessibleDescription("Some hint Note about nothing");
    expect(c).toHaveTextContent("Pick one");
    expect(c).not.toHaveAttribute("aria-activedescendant");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("click opens a labelled listbox with groups and options; clicking an option selects, closes and keeps focus", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(combo());
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    const lb = screen.getByRole("listbox", { name: "Fruit choice" });
    expect(lb.id).toBe("fruit-listbox");
    expect(within(lb).getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Fruit", "Vegetables", null]);
    expect(within(lb).getByRole("option", { name: /Beet/ })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(lb).getByRole("option", { name: /Banana/ }));
    expect(onChange).toHaveBeenCalledWith("banana");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combo()).toHaveFocus();
    expect(combo()).toHaveTextContent("Banana");
    expect(combo()).toHaveAccessibleDescription("Some hint Note about banana");
    // reopen: the selected option is marked and active
    await user.click(combo());
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Banana");
    expect(active()).toHaveTextContent("Banana");
  });

  it("clicking a disabled option does nothing", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(combo());
    await user.click(screen.getByRole("option", { name: /Beet/ }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("click toggles; Escape closes and keeps focus; outside click closes without stealing focus", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(combo());
    await user.click(combo());
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.click(combo());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combo()).toHaveFocus();
    await user.click(combo());
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });

  it("keyboard: ArrowDown opens, arrows skip disabled options, Home/End, Enter selects", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    combo().focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(active()).toHaveTextContent("Apple");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toHaveTextContent("Banana");
    await user.keyboard("{ArrowDown}");
    expect(active()).toHaveTextContent("Carrot"); // Beet is disabled
    await user.keyboard("{ArrowUp}");
    expect(active()).toHaveTextContent("Banana");
    await user.keyboard("{End}");
    expect(active()).toHaveTextContent("Other…");
    await user.keyboard("{ArrowDown}");
    expect(active()).toHaveTextContent("Other…"); // stays at the end
    await user.keyboard("{Home}");
    expect(active()).toHaveTextContent("Apple");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByTestId("value")).toHaveTextContent("apricot");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combo()).toHaveFocus();
  });

  it("Space selects too; Enter on a closed trigger opens it", async () => {
    const user = userEvent.setup();
    render(<Harness initial="carrot" />);
    combo().focus();
    await user.keyboard("{Enter}");
    expect(active()).toHaveTextContent("Carrot");
    await user.keyboard("{ArrowDown} ");
    expect(screen.getByTestId("value")).toHaveTextContent("other");
  });

  it("Tab closes the popup and moves on", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(combo());
    await user.tab();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combo()).not.toHaveFocus();
  });

  it("typeahead by first letters, open or closed", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    combo().focus();
    await user.keyboard("c");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(active()).toHaveTextContent("Carrot");
    await user.keyboard("{Escape}");
    await user.click(combo());
    await user.keyboard("apr");
    expect(active()).toHaveTextContent("Apricot");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("value")).toHaveTextContent("apricot");
  });

  it("the popup is portalled to <body> (never clipped by a card) and long descriptions are separate, wrapping text", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    await user.click(combo());
    const lb = screen.getByRole("listbox");
    expect(container.contains(lb)).toBe(false);
    expect(lb.parentElement).toBe(document.body);
    expect(lb.style.position).toBe("fixed");
    const desc = within(lb).getByText(/a long note that wraps/);
    expect(desc.className).not.toMatch(/truncate|nowrap/);
  });

  it("disabled: the trigger cannot open", async () => {
    const user = userEvent.setup();
    render(<Harness disabled />);
    expect(combo()).toBeDisabled();
    await user.click(combo());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("inside a disabled fieldset (the demo lock) the trigger is disabled", () => {
    render(
      <fieldset disabled>
        <Harness />
      </fieldset>,
    );
    expect(combo()).toBeDisabled();
  });

  it("required: an empty value blocks form submission", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const user = userEvent.setup();
    function Req() {
      const [v, setV] = useState("");
      return (
        <form onSubmit={onSubmit}>
          <SelectMenu id="r" label="Req" required value={v} onChange={setV} groups={GROUPS} />
          <button type="submit">Go</button>
        </form>
      );
    }
    render(<Req />);
    expect(screen.getByRole("combobox", { name: "Req" })).toHaveAttribute("aria-required", "true");
    await user.click(screen.getByRole("button", { name: "Go" }));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "Req" }));
    await user.click(screen.getByRole("option", { name: /Apple/ }));
    await user.click(screen.getByRole("button", { name: "Go" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
