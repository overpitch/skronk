/**
 * Test mode's tuning panel (`?test`): sliders and switches for the game's numbers,
 * shown beside the pause menu. Changes take effect at once (the sim reads its
 * numbers every tick), are kept in this browser between visits, and "Copy values"
 * puts them on the clipboard to pass on when a setting feels right.
 *
 * Generic: each group is a title and its controls, so weapons can join later.
 */
const STORAGE_KEY = "skronk.tuning";

export interface Slider {
  kind: "slider";
  /** Stable key for saving (group/key). */
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  get(): number;
  set(v: number): void;
  /** The value as shown, e.g. with units and what it means. */
  show?(v: number): string;
}

export interface Toggle {
  kind: "toggle";
  label: string;
  get(): boolean;
  set(v: boolean): void;
}

interface Group {
  title: string;
  note?: string;
  items: (Slider | Toggle)[];
}

export class TuningPanel {
  readonly root = document.createElement("div");
  private groups: Group[] = [];
  private defaults = new Map<string, number>();
  private refreshers: (() => void)[] = [];
  private saved: Record<string, number> = {};

  constructor() {
    this.root.id = "tuning";
    this.root.className = "hidden";
    try {
      this.saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    } catch {
      this.saved = {};
    }
    const head = document.createElement("div");
    head.className = "tuning-head";
    const title = document.createElement("h2");
    title.textContent = "Test mode";
    const copy = button("Copy values", () => void navigator.clipboard?.writeText(this.describe()));
    const reset = button("Reset all", () => this.reset());
    head.append(title, copy, reset);
    this.root.append(head);
    document.body.append(this.root);
  }

  /** Adds a button beside Copy values and Reset all. */
  headButton(text: string, onClick: () => void) {
    this.root.querySelector(".tuning-head")!.append(button(text, onClick));
  }

  /** Adds a group of controls; saved values from an earlier visit are applied straight away. */
  group(title: string, items: (Slider | Toggle)[], note?: string) {
    const g: Group = { title, note, items };
    this.groups.push(g);
    const box = document.createElement("section");
    const h = document.createElement("h3");
    h.textContent = title;
    box.append(h);
    if (note) {
      const p = document.createElement("p");
      p.className = "tuning-note";
      p.textContent = note;
      box.append(p);
    }
    for (const item of items) {
      const row = document.createElement("label");
      row.className = "tuning-row";
      const name = document.createElement("span");
      name.textContent = item.label;
      if (item.kind === "toggle") {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.addEventListener("change", () => item.set(box.checked));
        this.refreshers.push(() => (box.checked = item.get()));
        row.append(box, name);
      } else {
        const key = `${title}/${item.key}`;
        this.defaults.set(key, item.get());
        if (typeof this.saved[key] === "number") item.set(clamp(this.saved[key], item.min, item.max));
        const input = document.createElement("input");
        input.type = "range";
        input.min = String(item.min);
        input.max = String(item.max);
        input.step = String(item.step);
        const value = document.createElement("span");
        value.className = "tuning-value";
        const show = () => {
          const v = item.get();
          input.value = String(v);
          value.textContent = item.show ? item.show(v) : String(v);
        };
        input.addEventListener("input", () => {
          item.set(Number(input.value));
          this.saved[key] = Number(input.value);
          this.save();
          show();
        });
        this.refreshers.push(show);
        row.append(name, input, value);
      }
      box.append(row);
    }
    this.root.append(box);
    this.refresh();
  }

  /** Brings every control up to date (after a change made elsewhere, like P pausing the bots). */
  refresh() {
    for (const r of this.refreshers) r();
  }

  setVisible(on: boolean) {
    this.root.classList.toggle("hidden", !on);
    if (on) this.refresh();
  }

  /** Every slider's value, by group, for pasting into a message. */
  describe(): string {
    const lines: string[] = [];
    for (const g of this.groups) {
      const sliders = g.items.filter((i): i is Slider => i.kind === "slider");
      if (sliders.length === 0) continue;
      lines.push(`${g.title}:`);
      for (const s of sliders) {
        const v = s.get();
        const changed = v !== this.defaults.get(`${g.title}/${s.key}`) ? " (changed)" : "";
        lines.push(`  ${s.label} (${s.key}): ${v}${changed}`);
      }
    }
    return lines.join("\n");
  }

  private reset() {
    for (const g of this.groups) {
      for (const s of g.items) {
        if (s.kind !== "slider") continue;
        const d = this.defaults.get(`${g.title}/${s.key}`);
        if (d !== undefined) s.set(d);
      }
    }
    this.saved = {};
    this.save();
    this.refresh();
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.saved));
    } catch {
      // Storage blocked: the values still apply this visit.
    }
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function button(text: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}
