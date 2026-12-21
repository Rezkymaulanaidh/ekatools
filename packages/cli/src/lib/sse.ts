export interface SseFrame {
  event: string | null;
  id: string | null;
  data: string;
}

/**
 * Incremental SSE parser over a text stream. Feed decoded chunks; frames are
 * emitted as soon as a blank line terminates them. Comment-only frames
 * (heartbeats like `: heartbeat`) are skipped and never yielded.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseFrame[] {
    this.buffer += chunk;
    const frames: SseFrame[] = [];
    let separator = this.buffer.indexOf("\n\n");
    while (separator !== -1) {
      const rawFrame = this.buffer.slice(0, separator);
      this.buffer = this.buffer.slice(separator + 2);
      const frame = parseFrame(rawFrame);
      if (frame !== null) frames.push(frame);
      separator = this.buffer.indexOf("\n\n");
    }
    return frames;
  }

  /** Flush a frame that ended at stream close without a trailing blank line. */
  end(): SseFrame | null {
    if (this.buffer.length === 0) return null;
    const frame = parseFrame(this.buffer);
    this.buffer = "";
    return frame;
  }
}

function parseFrame(rawFrame: string): SseFrame | null {
  let event: string | null = null;
  let id: string | null = null;
  const dataLines: string[] = [];
  for (const line of rawFrame.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  if (dataLines.length === 0) return null;
  return { event, id, data: dataLines.join("\n") };
}
