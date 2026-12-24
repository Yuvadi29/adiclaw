import { beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore } from "./session-store";

let base: string;
const files = () => fs.readdirSync(base, { recursive: true }).map(String).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(base, f));
const user = (content: string) => ({ role: "user", content });

beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), "adiclaw-")); });

test("survives a line cut short by a crash", () => {
    const store = new SessionStore("/p", base);
    store.append("s", [user("one")]);
    fs.appendFileSync(files()[0]!, '{"type":"messages","messa');
    store.append("s", [user("two")]);
    expect(store.load("s")).toEqual([user("one"), user("two")]);
});

test("projects are kept apart, and files are private", () => {
    const a = new SessionStore("/work/app", base);
    const b = new SessionStore("/other/app", base);
    a.append("s1", [user("from a")]);
    expect(b.list()).toEqual([]);
    expect(a.list()[0]).toMatchObject({ id: "s1", title: "from a" });
    expect(fs.statSync(files()[0]!).mode & 0o777).toBe(0o600);
});

test("an ID cannot lead to another folder", () => {
    expect(() => new SessionStore("/p", base).load("../../x")).toThrow("Not a session ID");
});
