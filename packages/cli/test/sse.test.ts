import { describe, expect, it } from "vitest";
import { SseParser } from "../src/lib/sse";

describe("SseParser", () => {
  it("parses a single complete event frame", () => {
    const parser = new SseParser();
    const frames = parser.push('event: run.started\nid: 1\ndata: {"seq":1}\n\n');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({ event: "run.started", id: "1", data: '{"seq":1}' });
  });

  it("parses multi-line data fields joined with newlines", () => {
    const parser = new SseParser();
    const frames = parser.push("event: command.output\nid: 2\ndata: first\ndata: second\n\n");
    expect(frames).toHaveLength(1);
    expect(frames[0]?.data).toBe("first\nsecond");
  });

  it("skips heartbeat comment frames", () => {
    const parser = new SseParser();
    const frames = parser.push(": heartbeat\n\n");
    expect(frames).toHaveLength(0);
  });

  it("buffers partial frames across chunk boundaries", () => {
    const parser = new SseParser();
    expect(parser.push('event: tool.call\nid: 3\ndata: {"tool":"read')).toHaveLength(0);
    const frames = parser.push('_file"}\n\n');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({ event: "tool.call", id: "3", data: '{"tool":"read_file"}' });
  });

  it("parses several frames in one chunk and keeps the remainder", () => {
    const parser = new SseParser();
    const frames = parser.push("event: a\nid: 1\ndata: {}\n\nevent: b\nid: 2\ndata: {}\n\npartial");
    expect(frames).toHaveLength(2);
    expect(frames[0]?.id).toBe("1");
    expect(frames[1]?.id).toBe("2");
    expect(parser.end()).toBeNull();
  });

  it("flushes a final frame terminated by stream end without a blank line", () => {
    const parser = new SseParser();
    expect(parser.push("event: run.finished\nid: 9\ndata: {}")).toHaveLength(0);
    const frame = parser.end();
    expect(frame).toEqual({ event: "run.finished", id: "9", data: "{}" });
    expect(parser.end()).toBeNull();
  });

  it("preserves leading spaces in data after the colon", () => {
    const parser = new SseParser();
    const frames = parser.push("data:  spaced\n\n");
    expect(frames[0]?.data).toBe(" spaced");
  });
});
