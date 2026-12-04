import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import skillSearchExtension from "../index.ts";
import { ROUTES_CHANNEL } from "../src/corpus.ts";

type Handler = (event: unknown) => unknown;
type Command = { handler: (args: string, ctx: ExtensionContext) => Promise<void> };
type Result = { content: { text: string }[]; structuredContent?: unknown; isError?: boolean };
type Tool = { exposure?: string; outputSchema?: unknown; execute: (...args: unknown[]) => Promise<Result>;
	prepareLoadout?: (loadout: unknown) => unknown };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pi-skill-search-index.")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const file = (name: string, body: string) => {
	mkdirSync(join(scratch, name), { recursive: true });
	writeFileSync(join(scratch, name, "SKILL.md"), `---\nname: ${name}\n---\n${body}\n`);
	return join(scratch, name, "SKILL.md");
};
const top = { name: "top-skill", description: "Top.", filePath: file("top-skill", "alpha"), disableModelInvocation: false };
const child = { name: "child-skill", description: "Child.", filePath: file("child-skill", "bravo") };

function fakePi(withEvents = true) {
	const handlers = new Map<string, Handler>();
	const listeners = new Map<string, (data: unknown) => void>();
	const commands = new Map<string, Command>();
	const tools = new Map<string, Tool>();
	skillSearchExtension({
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		registerCommand: (name: string, command: Command) => commands.set(name, command),
		registerTool: (tool: Tool & { name: string }) => tools.set(tool.name, tool),
		events: withEvents ? { on: (channel: string, listener: (data: unknown) => void) => listeners.set(channel, listener) } : undefined,
	} as unknown as ExtensionAPI);
	return { handlers, listeners, commands, tools };
}

const context = (notes: string[], hasUI = true) => ({ hasUI, ui: { notify: (text: string) => notes.push(text) },
	getSystemPromptOptions: () => ({ skills: [top] }) }) as unknown as ExtensionContext;

function primed() {
	const pi = fakePi();
	pi.listeners.get(ROUTES_CHANNEL)!({ routes: [{ name: "route-x", children: [child] }] });
	assert.deepEqual(pi.handlers.get("before_agent_start")!({ systemPromptOptions: { skills: [top] } }), {});
	pi.handlers.get("before_agent_start")!({});
	return pi;
}

describe("searchSkills tool", () => {
	it("is a codemode-only tool with structured output", () => {
		const tool = fakePi().tools.get("searchSkills")!;
		assert.equal(tool.exposure, "codemode");
		assert(tool.outputSchema);
	});

	it("searches the last turn's skills plus routed children", async () => {
		const run = (params: unknown) => primed().tools.get("searchSkills")!.execute("id", params);
		const bravo = await run({ query: "bravo" });
		assert(bravo.content[0].text.includes(" - child-skill [route-x] "));
		assert.deepEqual(bravo.structuredContent, [{ name: "child-skill", description: "Child.", filePath: child.filePath, routes: ["route-x"], snippet: "bravo" }]);
		const alpha = await run({ query: "alpha", limit: 5 });
		assert(alpha.content[0].text.includes(" - top-skill [top-level] "));
		assert.deepEqual(alpha.structuredContent, [{ name: "top-skill", description: "Top.", filePath: top.filePath, routes: [], snippet: "alpha" }]);
		for (const params of [{ query: " " }, {}]) {
			assert.deepEqual(await run(params), { content: [{ type: "text", text: "No matching skills found." }], details: undefined, structuredContent: [] });
		}
	});

	it("scopes to a route namespace like searchTools", async () => {
		const tool = primed().tools.get("searchSkills")!;
		const names = async (params: unknown) => ((await tool.execute("id", params)).structuredContent as { name: string }[]).map((match) => match.name);
		assert.deepEqual(await names({ query: "alpha bravo" }), ["top-skill", "child-skill"]);
		for (const namespace of ["route-x", "route_x", "x"]) assert.deepEqual(await names({ query: "alpha bravo", namespace }), ["child-skill"]);
		assert.deepEqual(await names({ query: "alpha", namespace: "route-y" }), []);
		assert.deepEqual(await names({ query: "alpha bravo", namespace: "" }), ["top-skill", "child-skill"]);
	});

	it("reports search failures as errors with empty structured content", async () => {
		const { handlers, tools } = fakePi(false);
		handlers.get("before_agent_start")!({ systemPromptOptions: { skills: [{ ...top, description: undefined }] } });
		const failed = await tools.get("searchSkills")!.execute("id", { query: "top" });
		assert(failed.content[0].text.startsWith("Skill search failed: "));
		assert.equal(failed.isError, true);
		assert.deepEqual(failed.structuredContent, []);
		handlers.get("before_agent_start")!({ systemPromptOptions: { skills: [{ ...top, get name(): string { throw "plain"; } }] } });
		assert.equal((await tools.get("searchSkills")!.execute("id", { query: "top" })).content[0].text, "Skill search failed: plain");
	});
});

describe("skill_search tool", () => {
	it("is model-only and declared only while tool_search is declared", () => {
		const tool = fakePi().tools.get("skill_search")!;
		assert.equal(tool.exposure, "model-only");
		const loadout = (...names: string[]) => ({ declared: names.map((name) => ({ name })) });
		assert.equal(tool.prepareLoadout!(loadout("read", "tool_search", "skill_search")), undefined);
		assert.deepEqual(tool.prepareLoadout!(loadout("read", "skill_search")), { hiddenDeclarations: ["skill_search"] });
	});

	it("returns the text report without structured content", async () => {
		const tool = primed().tools.get("skill_search")!;
		const result = await tool.execute("id", { query: "bravo", namespace: "route-y" });
		assert(result.content[0].text.includes(" - child-skill [route-x] "));
		assert.equal(result.structuredContent, undefined);
		assert.equal(result.isError, undefined);
		assert.equal((await tool.execute("id", {})).content[0].text, "No matching skills found.");
	});

	it("reports search failures as errors", async () => {
		const { handlers, tools } = fakePi(false);
		handlers.get("before_agent_start")!({ systemPromptOptions: { skills: [{ ...top, description: undefined }] } });
		const failed = await tools.get("skill_search")!.execute("id", { query: "top" });
		assert(failed.content[0].text.startsWith("Skill search failed: "));
		assert.equal(failed.isError, true);
	});
});

describe("/skill-search command", () => {
	it("notifies with a UI and prints without one", async (t) => {
		const { commands } = fakePi();
		const notes: string[] = [];
		await commands.get("skill-search")!.handler("alpha", context(notes));
		assert(notes[0].includes(" - top-skill [top-level] "));
		const logged: string[] = [];
		t.mock.method(console, "log", (text: string) => logged.push(text));
		await commands.get("skill-search")!.handler("", context([], false));
		assert(logged[0].startsWith("Usage: /skill-search"));
		const empty = { ...context(notes), getSystemPromptOptions: () => ({}) } as unknown as ExtensionContext;
		await commands.get("skill-search")!.handler("alpha", empty);
		assert(notes[1].endsWith(" - None"));
	});
});
