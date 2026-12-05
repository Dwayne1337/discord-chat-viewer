import { stripVTControlCharacters } from "node:util";

export function clean(value: string): string {
  // oxlint-disable-next-line no-control-regex -- Parse or sanitize terminal control sequences intentionally.
  return stripVTControlCharacters(value).replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
function graphemes(value: string): string[] { return /^[\x20-\x7e]*$/.test(value) ? value.split("") : [...segmenter.segment(value)].map(item => item.segment); }

export function cellWidth(char: string): number {
  if (char.includes("\u200d") || char.includes("\ufe0f") || /\p{Regional_Indicator}/u.test(char)) return 2;
  const n = char.codePointAt(0)!;
  if (/\p{Mark}/u.test(char) || n === 0x200d || n === 0xfe0f) return 0;
  return n >= 0x1100 && (n <= 0x115f || n >= 0x2e80 && n <= 0xa4cf ||
    n >= 0xac00 && n <= 0xd7a3 || n >= 0xf900 && n <= 0xfaff ||
    n >= 0xfe10 && n <= 0xfe6f || n >= 0xff00 && n <= 0xff60 ||
    n >= 0x1f300 && n <= 0x1faff || n >= 0x20000) ? 2 : 1;
}
export function textWidth(value: string): number {
  const text = clean(value);
  return /^[\x20-\x7e]*$/.test(text) ? text.length : graphemes(text).reduce((n, c) => n + cellWidth(c), 0);
}
export function fit(value: string, width: number): string {
  const chars = graphemes(clean(value));
  if (textWidth(value) <= width) return chars.join("");
  let result = "", used = 0;
  for (const char of chars) {
    if (used + cellWidth(char) > width - 1) break;
    result += char;
    used += cellWidth(char);
  }
  return width > 0 ? `${result}…` : "";
}
export function pad(value: string, width: number): string {
  const clipped = fit(value, width);
  return clipped + " ".repeat(Math.max(0, width - textWidth(clipped)));
}
export function wrap(value: string, width: number): string[] {
  if (width < 1) return [];
  const lines: string[] = [];
  let current = "";
  for (const token of clean(value).split(/(\s+)/).filter(Boolean)) {
    if (textWidth(current + token) <= width) { current += token; continue; }
    if (current.trim()) { lines.push(current.trimEnd()); current = ""; }
    if (/^\s+$/.test(token)) continue;
    for (const char of graphemes(token)) {
      if (textWidth(current) + cellWidth(char) > width && current) { lines.push(current); current = ""; }
      current += char;
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines;
}

export type Style = { fg: number | string; bg: number | string | null; bold?: boolean };
export type Theme = {
  base: Style; panel: Style; muted: Style; border: Style; accent: Style;
  selected: Style; button: Style; good: Style; bad: Style;
};
// Neutral surfaces and restrained accents, inspired by Grok Build's GrokNight palette.
export const THEMES: Record<"light" | "dark", Theme> = {
  dark: {
    base: {fg:'#e1e1e1',bg:'#141414'}, panel: {fg:'#e1e1e1',bg:'#141414'},
    muted: {fg:'#787878',bg:'#141414'}, border: {fg:'#323237',bg:'#141414'},
    accent: {fg:'#7aa2f7',bg:'#141414',bold:true}, selected: {fg:'#e1e1e1',bg:'#242424'},
    button: {fg:'#7aa2f7',bg:'#242424',bold:true}, good: {fg:'#9ece6a',bg:'#141414'}, bad: {fg:'#f7768e',bg:'#141414'},
  },
  light: {
    base: {fg:'#242424',bg:'#fafafa'}, panel: {fg:'#242424',bg:'#fafafa'},
    muted: {fg:'#777777',bg:'#fafafa'}, border: {fg:'#dddddd',bg:'#fafafa'},
    accent: {fg:'#345eaa',bg:'#fafafa',bold:true}, selected: {fg:'#242424',bg:'#eeeeee'},
    button: {fg:'#345eaa',bg:'#eeeeee',bold:true}, good: {fg:'#397a37',bg:'#fafafa'}, bad: {fg:'#b84050',bg:'#fafafa'},
  },
};
function colorCode(value: number | string, background: boolean): string {
  const prefix = background ? 48 : 38;
  if (typeof value === 'number') return `${prefix};5;${value}`;
  const n = Number.parseInt(value.slice(1),16);
  return `${prefix};2;${n >> 16};${n >> 8 & 255};${n & 255}`;
}
type Cell = { char: string; style: Style };
export class Canvas {
  private grid: Cell[][];
  constructor(readonly width: number, readonly height: number, base: Style) {
    this.grid = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ char: " ", style: base })));
  }
  fill(x: number, y: number, width: number, height: number, style: Style): void {
    for (let row = Math.max(0, y); row < Math.min(this.height, y + height); row++) {
      for (let col = Math.max(0, x); col < Math.min(this.width, x + width); col++) this.grid[row]![col] = { char: " ", style };
    }
  }
  text(x: number, y: number, value: string, style: Style, width = this.width - x): void {
    if (y < 0 || y >= this.height) return;
    const end = Math.min(this.width, x + width);
    let col = x;
    for (const char of graphemes(fit(value, Math.max(0, end - x)))) {
      const size = cellWidth(char);
      if (!size) {
        if (col > x && col <= end) {
          let previous = col - 1;
          if (this.grid[y]![previous]?.char === "") previous--;
          if (previous >= 0) this.grid[y]![previous]!.char += char;
        }
        continue;
      }
      if (col >= 0 && col + size <= end) {
        this.grid[y]![col] = { char, style };
        if (size === 2) this.grid[y]![col + 1] = { char: "", style };
      }
      col += size;
    }
  }
  box(x: number, y: number, width: number, height: number, title: string, theme: Theme): void {
    if (width < 3 || height < 3) return;
    this.fill(x, y, width, height, theme.panel);
    this.text(x, y, "╭" + "─".repeat(width - 2) + "╮", theme.border, width);
    this.text(x, y + height - 1, "╰" + "─".repeat(width - 2) + "╯", theme.border, width);
    for (let row = y + 1; row < y + height - 1; row++) {
      this.text(x, row, "│", theme.border, 1);
      this.text(x + width - 1, row, "│", theme.border, 1);
    }
    this.text(x + 2, y, ` ${title} `, theme.accent, width - 4);
  }
  progress(x: number, y: number, width: number, fraction: number, theme: Theme, color: boolean): void {
    width = Math.max(0, width);
    const count = Math.round(Math.max(0, Math.min(1, fraction)) * width);
    if (color) {
      this.fill(x, y, width, 1, { ...theme.border, bg: theme.border.fg });
      this.fill(x, y, count, 1, { ...theme.accent, bg: theme.accent.fg });
    } else {
      this.text(x, y, "=".repeat(count) + "-".repeat(width - count), theme.panel, width);
    }
  }
  dim(style: Style): void {
    for (const row of this.grid) for (const cell of row) cell.style = style;
  }
  render(color: boolean): string {
    return this.grid.map(row => {
      let output = "", current = "";
      for (const cell of row) {
        if (color) {
          const background = cell.style.bg === null ? "49" : colorCode(cell.style.bg, true);
          const key = `${cell.style.bold ? 1 : 22};${colorCode(cell.style.fg, false)};${background}`;
          if (key !== current) { output += `\x1b[${key}m`; current = key; }
        }
        output += cell.char;
      }
      return output;
    }).join("\n") + (color ? "\x1b[0m" : "");
  }
}
