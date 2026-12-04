# pi-skill-search

Full-text search over Pi skills: names, descriptions, and `SKILL.md` bodies.
It includes skills that pi-skill-router hides behind route skills.

## Install

```bash
pi install git:github.com/unrelentingfox/pi-skill-search
```

Include the host: Pi does not expand `git:<user>/<repo>` to GitHub. Pi clones
the repository and installs its dependencies. Run `/reload` in open sessions.

For development, add a local checkout to `packages` in Pi settings instead and
run `npm ci` in it. Pi does not install dependencies for local packages.

## Use

The package mirrors Pi's tool discovery: `skill_search` is to `tool_search`
what `searchSkills` is to codemode's `searchTools()`.

| Entry point | Exposure | Who calls it | Arguments | Result |
| --- | --- | --- | --- | --- |
| `/skill-search <query>` | command | user | query text | text report |
| `skill_search` | `model-only` | model, while `tool_search` is declared | `{ query, limit? }` | text report |
| `searchSkills` | `codemode` | codemode scripts | `{ query, limit?, namespace? }` | match array |

`skill_search` follows `tool_search`: the model sees it only while
`tool_search` is declared, so it appears in the same sessions as Pi's
deferred-tool search. To use it, enable `tool_search` (see Pi's
[tool docs](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md#tools)).

`searchSkills` follows `searchTools(query, { limit?, namespace? })`. The model
never sees it declared; codemode lists it for scripts. Tools take one argument
object, so the query moves into it:

```js
const matches = await tools.searchSkills({ query: "invoice retry", limit: 3, namespace: "route-billing" });
// [{ name, description, filePath, routes, snippet? }, ...]
```

- `limit` defaults to 8, as in `tool_search` and `searchTools`.
- `namespace` keeps only skills behind that pi-skill-router route. It accepts
  the route name (`route-billing`), its script identifier (`route_billing`), or
  its key (`billing`).
- An empty query returns no matches. A failed search returns an error; for
  `searchSkills` it also carries an empty array.

The command and `skill_search` show this report:

```text
[pi-skill-search]

Query: "invoice retry" (2 of 5 matches)

 - invoice-retry [route-billing] /home/me/skill-packs/finance/invoice-retry/SKILL.md
   Retry failed invoice payments.
 - writing-guide [top-level] /home/me/.pi/agent/skills/writing-guide/SKILL.md
   Style guide for customer wording.
   body: …explain why an invoice retry failed in plain words…
```

Labels: a route name for routed children, `route` for generated route skills,
and `top-level` for other skills. Disabled skills are excluded.

## Search

Search uses [MiniSearch](https://github.com/lucaong/minisearch). Matches in the
name weigh more than matches in the description, which weigh more than body
matches. Words of three or more letters match as prefixes; words of five or more
letters allow small typos. A skill must match every query word; when no skill
does, any matching word is enough. See
`src/search.ts` for current weights.

Bodies are read when a search runs and cached by file modification time.

## Skill sources

- The command uses Pi's base skill list.
- The tool uses the skill list from the most recent agent turn, because tools
  cannot read Pi's base skill options.
- Both add routed children from the `pi-skill-router:routes` event, so results
  do not depend on extension load order. Without pi-skill-router, search covers
  the prompt skills only.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).
