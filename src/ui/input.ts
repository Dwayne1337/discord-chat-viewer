import { StringDecoder } from "node:string_decoder";
export type InputEvent =
  | { type: "key"; key: string }
  | { type: "mouse"; x: number; y: number; action: "click" | "up" | "down" }
  | { type: "paste"; text: string };

/** SGR mouse and keyboard decoding, including escape sequences split across reads. */
export class InputParser {
  private buffer = "";
  private decoder = new StringDecoder("utf8");
  constructor(private readonly emit: (event: InputEvent) => void) {}
  feed(chunk: Buffer): void {
    this.buffer += this.decoder.write(chunk);
    while (this.buffer) {
      if (this.buffer.startsWith("\x1b[200~")) {
        const end = this.buffer.indexOf("\x1b[201~", 6);
        if (end < 0) return;
        this.emit({ type: "paste", text: this.buffer.slice(6, end) });
        this.buffer = this.buffer.slice(end + 6);
        continue;
      }
      if (this.buffer.startsWith("\x1b[<")) {
        // oxlint-disable-next-line no-control-regex -- Parse or sanitize terminal control sequences intentionally.
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(this.buffer);
        if (!mouse) {
          // oxlint-disable-next-line no-control-regex -- Parse or sanitize terminal control sequences intentionally.
          if (/^\x1b\[<[\d;]*$/.test(this.buffer)) return;
          this.buffer = this.buffer.slice(3); continue;
        }
        this.buffer = this.buffer.slice(mouse[0].length);
        const button = Number(mouse[1]);
        if (mouse[4] === "M" && !(button & 32)) {
          const action = button & 64 ? button & 1 ? "down" : "up" : (button & 3) === 0 ? "click" : undefined;
          if (action) this.emit({ type: "mouse", x: Number(mouse[2]) - 1, y: Number(mouse[3]) - 1, action });
        }
        continue;
      }
      if (this.buffer[0] === "\x1b") {
        const keys: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", "5~": "pageup", "6~": "pagedown", Z: "backtab" };
        // oxlint-disable-next-line no-control-regex -- Parse or sanitize terminal control sequences intentionally.
        const escape = /^\x1b(?:\[([0-9;]*[A-Za-z~])|O([ABCDHF]))/.exec(this.buffer);
        if (escape) {
          const code = escape[1] ?? escape[2]!;
          const key = keys[code] ?? keys[code.replace(/^\d+;\d+/, "")];
          if (key) this.emit({ type: "key", key });
          this.buffer = this.buffer.slice(escape[0].length); continue;
        }
        // oxlint-disable-next-line no-control-regex -- Parse or sanitize terminal control sequences intentionally.
        if (this.buffer.length === 1 || /^\x1b(?:\[[0-9;]*|O?)$/.test(this.buffer)) return;
        this.buffer = this.buffer.slice(1);
        this.emit({ type: "key", key: "escape" });
        continue;
      }
      const char = String.fromCodePoint(this.buffer.codePointAt(0)!);
      this.buffer = this.buffer.slice(char.length);
      const key = ({ "\r": "enter", "\n": "enter", "\t": "tab", "\x7f": "backspace", "\b": "backspace", "\x03": "ctrl-c", "\x06": "ctrl-f" } as Record<string, string>)[char] ?? char;
      this.emit({ type: "key", key });
    }
  }
  flushEscape(): void {
    if (this.buffer === "\x1b") { this.buffer = ""; this.emit({ type: "key", key: "escape" }); }
  }
}
