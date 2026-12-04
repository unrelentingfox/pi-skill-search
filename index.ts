import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI, Skill, ToolLoadout } from "@earendil-works/pi-coding-agent";
import { buildCorpus, inNamespace, parseRoutes, ROUTES_CHANNEL } from "./src/corpus.ts";
import { DEFAULT_LIMIT, formatSearchReport, parseLimit, toMatches, USAGE } from "./src/report.ts";
import { createSkillSearch } from "./src/search.ts";
import type { RouteEntry, SkillMatch } from "./src/types.ts";

// Mirror pi's tool discovery pair: skill_search is to tool_search what searchSkills is to searchTools().
export const MODEL_TOOL_NAME = "skill_search";
export const SCRIPT_TOOL_NAME = "searchSkills";
const TOOL_SEARCH = "tool_search";
const NO_MATCHES = "No matching skills found.";

const matchSchema = Type.Object({
	name: Type.String(),
	description: Type.String(),
	filePath: Type.String({ description: "SKILL.md path to read" }),
	routes: Type.Array(Type.String(), { description: "pi-skill-router routes that hide this skill; empty for prompt skills" }),
	snippet: Type.Optional(Type.String({ description: "SKILL.md body text around the first body match" })),
});

const queryField = Type.String({ description: "Words to search for" });
const limitField = Type.Optional(Type.Integer({ minimum: 1, description: `Maximum results (default ${DEFAULT_LIMIT})` }));

type Outcome = { text: string; matches: SkillMatch[]; failed?: true };

export default function skillSearchExtension(pi: ExtensionAPI): void {
	let promptSkills: Skill[] = [];
	let routes: RouteEntry[] = [];
	const search = createSkillSearch();

	pi.events?.on(ROUTES_CHANNEL, (data) => { routes = parseRoutes(data); });
	// Copy before later handlers, such as pi-skill-router, replace the list.
	pi.on("before_agent_start", (event) => {
		const skills = event.systemPromptOptions?.skills;
		if (Array.isArray(skills)) promptSkills = [...skills];
		return {};
	});

	const run = (skills: Skill[], query: string, limit: unknown, namespace: unknown): Outcome => {
		try {
			const corpus = buildCorpus(skills, routes);
			const scoped = typeof namespace === "string" && namespace ? corpus.filter((skill) => inNamespace(skill, namespace)) : corpus;
			const result = search(scoped, query, parseLimit(limit));
			return { text: formatSearchReport(query, result), matches: toMatches(result) };
		} catch (error) {
			return { text: `Skill search failed: ${error instanceof Error ? error.message : String(error)}`, matches: [], failed: true };
		}
	};
	const runTool = (params: unknown) => {
		const { query, limit, namespace } = params as { query?: unknown; limit?: unknown; namespace?: unknown };
		const text = typeof query === "string" ? query.trim() : "";
		const outcome: Outcome = text ? run(promptSkills, text, limit, namespace) : { text: NO_MATCHES, matches: [] };
		return { content: [{ type: "text" as const, text: outcome.text }], details: undefined, structuredContent: outcome.matches, ...(outcome.failed ? { isError: true } : {}) };
	};

	pi.registerCommand("skill-search", {
		description: "Search skill names, descriptions, and bodies, including routed skills: <query>",
		handler: async (args, ctx) => {
			const query = args.trim();
			const text = query ? run(ctx.getSystemPromptOptions().skills ?? [], query, undefined, undefined).text : USAGE;
			if (ctx.hasUI) ctx.ui.notify(text, "info");
			else console.log(text);
		},
	});

	// Like tool_search: model-only, and declared only while tool_search is, so it follows pi's deferred-tool mode.
	pi.registerTool({
		name: MODEL_TOOL_NAME,
		label: "Skill Search",
		description: "Read-only. Full-text search over skill names, descriptions, and SKILL.md bodies, including skills hidden behind pi-skill-router routes. Returns matching skills with route, SKILL.md path, and a body snippet; read a match's SKILL.md to load it.",
		parameters: Type.Object({ query: queryField, limit: limitField }),
		exposure: "model-only",
		prepareLoadout: (loadout: ToolLoadout) =>
			(loadout.declared.some((tool) => tool.name === TOOL_SEARCH) ? undefined : { hiddenDeclarations: [MODEL_TOOL_NAME] }),
		async execute(_id, params) {
			const { query, limit } = params as { query?: unknown; limit?: unknown };
			const { content, details, isError } = runTool({ query, limit });
			return { content, details, ...(isError ? { isError } : {}) };
		},
	});

	// Like searchTools(query, { limit?, namespace? }): codemode exposure, so only scripts call it. Tools take one object, so the query moves into it.
	pi.registerTool({
		name: SCRIPT_TOOL_NAME,
		label: "Search Skills",
		description: "Read-only. Rank skills by relevance to a query, like searchTools() for tools. Full-text search over skill names, descriptions, and SKILL.md bodies, including skills hidden behind pi-skill-router routes. Read a match's filePath to load it.",
		parameters: Type.Object({
			query: queryField,
			limit: limitField,
			namespace: Type.Optional(Type.String({ description: "Only skills behind this pi-skill-router route, such as route-aws or aws" })),
		}),
		outputSchema: Type.Array(matchSchema),
		exposure: "codemode",
		async execute(_id, params) {
			return runTool(params);
		},
	});
}
