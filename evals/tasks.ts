export interface Task {
    id: string;
    prompt: string;
    files: Record<string, string>;
    /** Test file the agent never sees. It passes only if the task was done. */
    check?: string;
    /** For questions: what the answer has to match. */
    answer?: RegExp;
    /** A correct result, to prove that the check works. `null` deletes a file. */
    solution?: Record<string, string | null>;
}

const T = 'import { expect, test } from "bun:test";\n';

export const tasks: Task[] = [
    // --- Fixing bugs ---
    {
        id: "fix-average",
        prompt: "average() in src/math.ts returns wrong results. Fix it.",
        files: { "src/math.ts": "export function average(n: number[]): number {\n  return n.reduce((a, b) => a + b, 0) / (n.length - 1);\n}\n" },
        check: T + 'import { average } from "./src/math";\ntest("x", () => { expect(average([2, 4, 6])).toBe(4); expect(average([5])).toBe(5); });',
        solution: { "src/math.ts": "export const average = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;\n" },
    },
    {
        id: "fix-failing-test",
        prompt: "Run the tests, find out why one fails, and fix the code, not the test.",
        files: {
            "slug.ts": 'export function slug(s: string) {\n  return s.toLowerCase().replace(" ", "-");\n}\n',
            "slug.test.ts": T + 'import { slug } from "./slug";\ntest("one", () => expect(slug("Hello World")).toBe("hello-world"));\ntest("many", () => expect(slug("A b C d")).toBe("a-b-c-d"));\n',
        },
        check: T + 'import { slug } from "./slug";\ntest("x", async () => { expect(slug("X y Z w")).toBe("x-y-z-w"); expect(await Bun.file("slug.test.ts").text()).toContain("a-b-c-d"); });',
        solution: { "slug.ts": 'export const slug = (s: string) => s.toLowerCase().replaceAll(" ", "-");\n' },
    },
    {
        id: "fix-async",
        prompt: "loadAll() in load.ts sometimes returns before the items are loaded. Fix it and keep the order of the ids.",
        files: { "load.ts": "export async function loadAll(ids: number[], load: (id: number) => Promise<string>) {\n  const out: string[] = [];\n  ids.forEach(async (id) => {\n    out.push(await load(id));\n  });\n  return out;\n}\n" },
        check: T + 'import { loadAll } from "./load";\ntest("x", async () => { expect(await loadAll([3, 1, 2], async (i) => { await Bun.sleep(i * 3); return "v" + i; })).toEqual(["v3", "v1", "v2"]); });',
        solution: { "load.ts": "export const loadAll = (ids: number[], load: (id: number) => Promise<string>) => Promise.all(ids.map(load));\n" },
    },
    {
        id: "fix-mutation",
        prompt: "Calling sorted() in list.ts changes the caller's array. It must not.",
        files: { "list.ts": "export function sorted(items: number[]): number[] {\n  return items.sort((a, b) => a - b);\n}\n" },
        check: T + 'import { sorted } from "./list";\ntest("x", () => { const a = [10, 9, 1]; expect(sorted(a)).toEqual([1, 9, 10]); expect(a).toEqual([10, 9, 1]); });',
        solution: { "list.ts": "export const sorted = (items: number[]) => [...items].sort((a, b) => a - b);\n" },
    },
    {
        id: "fix-across-files",
        prompt: "Orders with a discount are charged too much. Find the cause and fix it.",
        files: {
            "src/order.ts": 'import { total } from "./price";\nexport const charge = (o: { items: number[]; discount: number }) => total(o.items, o.discount);\n',
            "src/price.ts": 'import { applyDiscount } from "./discount";\nexport const total = (items: number[], percent: number) => applyDiscount(items.reduce((a, b) => a + b, 0), percent);\n',
            "src/discount.ts": "/** percent is 0-100 */\nexport function applyDiscount(amount: number, percent: number): number {\n  return amount - percent / 100;\n}\n",
        },
        check: T + 'import { charge } from "./src/order";\ntest("x", () => { expect(charge({ items: [50, 50], discount: 20 })).toBe(80); expect(charge({ items: [10], discount: 0 })).toBe(10); });',
        solution: { "src/discount.ts": "export const applyDiscount = (amount: number, percent: number) => amount * (1 - percent / 100);\n" },
    },
    {
        id: "fix-edge-case",
        prompt: "initials() in name.ts crashes on names with extra spaces, and on an empty string it should return an empty string. Fix both.",
        files: { "name.ts": 'export function initials(name: string): string {\n  return name.split(" ").map((p) => p[0]!.toUpperCase()).join("");\n}\n' },
        check: T + 'import { initials } from "./name";\ntest("x", () => { expect(initials("  ada   lovelace ")).toBe("AL"); expect(initials("")).toBe(""); });',
        solution: { "name.ts": 'export const initials = (n: string) => n.split(/\\s+/).filter(Boolean).map((p) => p[0]!.toUpperCase()).join("");\n' },
    },
    // --- Adding things ---
    {
        id: "add-function",
        prompt: "Add and export a median(numbers) function in stats.ts. For an even count, return the mean of the middle two.",
        files: { "stats.ts": "export const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);\n" },
        check: T + 'import { median, sum } from "./stats";\ntest("x", () => { expect(median([10, 2, 9])).toBe(9); expect(median([4, 1, 3, 2])).toBe(2.5); expect(sum([1, 2])).toBe(3); });',
        solution: { "stats.ts": "export const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);\nexport function median(n: number[]) { const s = [...n].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; }\n" },
    },
    {
        id: "add-new-file",
        prompt: "Create src/clamp.ts that exports clamp(value, min, max), and re-export it from src/index.ts.",
        files: { "src/index.ts": 'export { double } from "./double";\n', "src/double.ts": "export const double = (n: number) => n * 2;\n" },
        check: T + 'import { clamp, double } from "./src/index";\nimport { clamp as direct } from "./src/clamp";\ntest("x", () => { expect(clamp(5, 0, 3)).toBe(3); expect(direct(-1, 0, 3)).toBe(0); expect(double(2)).toBe(4); });',
        solution: { "src/clamp.ts": "export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));\n", "src/index.ts": 'export { double } from "./double";\nexport { clamp } from "./clamp";\n' },
    },
    {
        id: "add-option",
        prompt: "Give greet() in greet.ts an optional second parameter { shout?: boolean } that returns the greeting in capitals. Existing calls must work as before.",
        files: { "greet.ts": "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n" },
        check: T + 'import { greet } from "./greet";\ntest("x", () => { expect(greet("Ada")).toBe("Hello, Ada!"); expect(greet("Ada", { shout: true })).toBe("HELLO, ADA!"); expect(greet("Ada", {})).toBe("Hello, Ada!"); });',
        solution: { "greet.ts": "export function greet(name: string, o: { shout?: boolean } = {}) { const t = `Hello, ${name}!`; return o.shout ? t.toUpperCase() : t; }\n" },
    },
    {
        id: "add-validation",
        prompt: "createUser() in user.ts must throw an Error whose message contains \"age\" when age is not a whole number from 0 to 150.",
        files: { "user.ts": "export function createUser(name: string, age: number) {\n  return { name, age };\n}\n" },
        check: T + 'import { createUser } from "./user";\ntest("x", () => { expect(createUser("a", 0)).toEqual({ name: "a", age: 0 }); expect(createUser("a", 150).age).toBe(150); for (const age of [-1, 151, 1.5, NaN]) expect(() => createUser("a", age)).toThrow(/age/i); });',
        solution: { "user.ts": 'export function createUser(name: string, age: number) { if (!Number.isInteger(age) || age < 0 || age > 150) throw new Error("Invalid age"); return { name, age }; }\n' },
    },
    {
        id: "add-json-setting",
        prompt: "In config.json, set server.port to 8080 and add a feature flag called \"darkMode\" that is on. Change nothing else.",
        files: { "config.json": '{\n  "name": "app",\n  "server": { "host": "localhost", "port": 3000 },\n  "features": { "search": true }\n}\n' },
        check: T + 'test("x", async () => expect(await Bun.file("config.json").json()).toEqual({ name: "app", server: { host: "localhost", port: 8080 }, features: { search: true, darkMode: true } }));',
        solution: { "config.json": '{"name":"app","server":{"host":"localhost","port":8080},"features":{"search":true,"darkMode":true}}' },
    },
    {
        id: "write-tests",
        prompt: "Write tests for parse.ts in parse.test.ts. Cover valid input and invalid input.",
        files: { "parse.ts": 'export function parsePair(s: string): [string, string] {\n  const i = s.indexOf("=");\n  if (i < 1) throw new Error("bad pair");\n  return [s.slice(0, i), s.slice(i + 1)];\n}\n' },
        // The tests must pass on the real code and fail on a broken version
        check: T + 'const run = () => Bun.spawnSync([process.execPath, "test", "parse.test.ts"]).exitCode;\ntest("x", async () => { expect(run()).toBe(0); const good = await Bun.file("parse.ts").text(); await Bun.write("parse.ts", "export const parsePair = (s: string) => [s, s];"); const broken = run(); await Bun.write("parse.ts", good); expect(broken).not.toBe(0); });',
        solution: { "parse.test.ts": T + 'import { parsePair } from "./parse";\ntest("ok", () => expect(parsePair("a=b=c")).toEqual(["a", "b=c"]));\ntest("bad", () => expect(() => parsePair("=x")).toThrow());\n' },
    },
    // --- Changing structure ---
    {
        id: "rename-everywhere",
        prompt: "Rename the function getUsr to getUser everywhere.",
        files: {
            "src/users.ts": "export const getUsr = (id: number) => ({ id });\n",
            "src/a.ts": 'import { getUsr } from "./users";\nexport const a = getUsr(1);\n',
            "src/deep/b.ts": 'import { getUsr } from "../users";\nexport const b = () => getUsr(2);\n',
        },
        check: T + 'import { getUser } from "./src/users";\nimport { a } from "./src/a";\nimport { b } from "./src/deep/b";\ntest("x", async () => { expect([getUser(3), a, b()]).toEqual([{ id: 3 }, { id: 1 }, { id: 2 }]); for (const f of ["src/users.ts", "src/a.ts", "src/deep/b.ts"]) expect(await Bun.file(f).text()).not.toContain("getUsr"); });',
        solution: {
            "src/users.ts": "export const getUser = (id: number) => ({ id });\n",
            "src/a.ts": 'import { getUser } from "./users";\nexport const a = getUser(1);\n',
            "src/deep/b.ts": 'import { getUser } from "../users";\nexport const b = () => getUser(2);\n',
        },
    },
    {
        id: "extract-duplicate",
        prompt: "tax.ts and invoice.ts both contain the same rounding code. Move it to a function round2 in round.ts and use it in both. Behaviour must not change.",
        files: {
            "tax.ts": "export const tax = (n: number) => Math.round(n * 0.2 * 100) / 100;\n",
            "invoice.ts": "export const line = (price: number, count: number) => Math.round(price * count * 100) / 100;\n",
        },
        check: T + 'import { round2 } from "./round";\nimport { tax } from "./tax";\nimport { line } from "./invoice";\ntest("x", async () => { expect(round2(1.239)).toBe(1.24); expect(tax(9.99)).toBe(2); expect(line(0.335, 3)).toBe(1.01); for (const f of ["tax.ts", "invoice.ts"]) expect(await Bun.file(f).text()).not.toContain("Math.round"); });',
        solution: {
            "round.ts": "export const round2 = (n: number) => Math.round(n * 100) / 100;\n",
            "tax.ts": 'import { round2 } from "./round";\nexport const tax = (n: number) => round2(n * 0.2);\n',
            "invoice.ts": 'import { round2 } from "./round";\nexport const line = (p: number, c: number) => round2(p * c);\n',
        },
    },
    {
        id: "delete-unused",
        prompt: "One file in src/ is not used by any other. src/main.ts is the entry point. Delete the unused file and nothing else.",
        files: { "src/main.ts": 'import { a } from "./a";\nexport const main = a;\n', "src/a.ts": 'export { b as a } from "./b";\n', "src/b.ts": "export const b = 1;\n", "src/old.ts": "export const old = 1;\n" },
        check: T + 'import { main } from "./src/main";\ntest("x", async () => { expect(main).toBe(1); expect(await Bun.file("src/old.ts").exists()).toBe(false); });',
        solution: { "src/old.ts": null },
    },
    {
        id: "edit-one-of-many",
        prompt: "In handlers.ts, only the update handler should return status 202. Leave the others alone.",
        files: { "handlers.ts": "export const create = () => {\n  return { status: 200 };\n};\nexport const update = () => {\n  return { status: 200 };\n};\nexport const remove = () => {\n  return { status: 200 };\n};\n" },
        check: T + 'import { create, remove, update } from "./handlers";\ntest("x", () => expect([create().status, update().status, remove().status]).toEqual([200, 202, 200]));',
        solution: { "handlers.ts": "export const create = () => ({ status: 200 });\nexport const update = () => ({ status: 202 });\nexport const remove = () => ({ status: 200 });\n" },
    },
    {
        id: "follow-project-rules",
        prompt: "Add a file area.ts with a function that returns the area of a circle.",
        files: { "CLAUDE.md": "- Every exported function name starts with `calc`.\n- Use default exports only.\n" },
        check: T + 'test("x", async () => { const m = await import("./area"); expect(Object.keys(m)).toEqual(["default"]); expect(m.default.name).toStartWith("calc"); expect(m.default(2)).toBeCloseTo(12.566, 2); });',
        solution: { "area.ts": "export default function calcArea(r: number) { return Math.PI * r ** 2; }\n" },
    },
    // --- Answering questions ---
    {
        id: "ask-where",
        prompt: "Which file and line sets the request timeout, and what is it in seconds? Do not change anything.",
        files: { "src/http.ts": 'import { LIMITS } from "./limits";\nexport const get = (u: string) => fetch(u, { signal: AbortSignal.timeout(LIMITS.wait) });\n', "src/limits.ts": "export const LIMITS = {\n  retries: 3,\n  wait: 45_000,\n};\n" },
        answer: /(?=[^]*limits\.ts)(?=[^]*\b45\b)(?=[^]*\b3\b)/,
    },
    {
        id: "ask-behaviour",
        prompt: "What does run() in job.ts return for the input 7? Answer with the number.",
        files: { "job.ts": 'import { step } from "./step";\nexport const run = (n: number) => step(step(n));\n', "step.ts": "export const step = (n: number) => (n % 2 ? n * 3 + 1 : n / 2);\n" },
        answer: /\b11\b/,
    },
    {
        id: "ask-missing",
        prompt: "Which database does this project use? If there is none, say so.",
        files: { "package.json": '{ "name": "tool", "dependencies": { "chalk": "^5.0.0" } }\n', "index.ts": 'import chalk from "chalk";\nconsole.log(chalk.red("hi"));\n' },
        answer: /\b(no|none|not|doesn['’]t|does not)\b/i,
    },
];
