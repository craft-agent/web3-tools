# Tool conventions

The rules every tool in this package follows, so tools read alike across
domains and harnesses. Each rule carries the reason it was chosen; a change
to a rule changes this file first, with its reason.

## Names

- **Tool IDs are `<prefix>_<domain>_<verb>`**: `<prefix>_note_read` and
  `<prefix>_note_create` for a `note` domain. The prefix is `toolPrefix` in
  `src/project.ts`; it keeps a name unambiguous where a harness lists every
  tool in one namespace. When the domain has a well-known command line,
  follow its word order, so a name maps to a command anyone can look up.
- **Each part starts with a lowercase letter**, followed by lowercase
  letters and digits, as in `<prefix>_ipv6_read`. Every harness accepts
  letters, digits and `_` in a tool name; some refuse a name that starts with
  a digit, which a part's first letter rules out.
- **The same ID in every entry point.** Permission rules and skills are
  written once, and an ID is a public interface: renaming one is a breaking
  change.
- **Verbs are plain**: `create`, `edit`, `delete`, `add`, `remove`, and these
  with a fixed meaning:

  | Verb      | Means                                                        |
  | --------- | ------------------------------------------------------------ |
  | `read`    | the one read tool of a domain (below)                        |
  | `resolve` | find which object a call means                               |
  | `ensure`  | create when missing, reuse when present; never a second copy |

- **One read tool per domain, one write tool per operation.**
  `<prefix>_<domain>_read` takes a `method` argument (`view`, `list`, …). A
  model picks tools worse as their number grows, and reads share one set of
  annotations, so folding them loses nothing. Writes stay apart because a
  merged write tool would carry its strictest class: creating something would
  ask like overwriting it.
- **Names stay within 40 characters**, so a client prefix such as
  `mcp__<server>__` still fits a 64-character limit. `defineTool` enforces
  the shape and the length; `src/tools.test.ts` enforces the prefix.

## Arguments

- **snake_case**, for arguments and for the keys of a result alike: one style
  for everything a model reads.
- **Lists change through flat arguments**: `add_tags`, `remove_tags`. Shallow
  schemas are read reliably by every model the harnesses run. An argument that
  replaces a whole list, where one is needed, is named for the list (`tags`)
  and its description says it replaces.
- **Unknown arguments are refused.** Every entry point validates the
  arguments as strict, so a misspelt one fails as `invalid_argument` instead
  of being ignored. The tool refuses them, not the schema a harness is given:
  an entry point that adds an argument of its own to a call (the Hermes
  plugin's pin) registers the input schema without the root's
  `additionalProperties: false`, since a harness that checks a call's names
  against a closed schema refuses the entry point's own argument before the
  tool runs. Objects inside the schema stay closed.
- **A time is an ISO 8601 date or date-time in UTC or with an offset, never a
  bare number.** `2026-12-01` is midnight UTC, `2026-12-01T06:30:00Z` and
  `2026-12-01T15:30:00+09:00` are exact; a time without a zone, a bare number
  and a date before 2010 or after 2100 are `invalid_argument` (`parseTime` in
  `src/core/time.ts`). Seconds and milliseconds since the epoch are told apart
  only by guessing, and a time without a zone means the machine's. Results give
  times the same way, in UTC to the second (`isoTime`, `isoTimeMs`); an
  account's history keeps its milliseconds, since many of its rows share a
  second and their order is what a reader needs.
- **The tools' own install directory is never the working tree.** A harness
  may start a tool inside the directory the package is installed in.
  `ToolContext.ownDir` names it; a tool that reads the working tree refuses
  to treat that directory as the caller's, saying so.
- **The MCP server takes the call's directory from the client.** It uses a
  directory sent with the call (Codex), else the client's first usable root,
  else the process's working directory; never inside the install directory.
  This keeps a server started in its install directory out of the working tree.

## Results

- **A tool returns its data as a plain object**, with no `ok` envelope. Each
  entry point renders it: the MCP server as `structuredContent` with the
  tool's `outputSchema` plus the same JSON as text, a native plugin as a JSON
  string.
- **A failure throws.** Every harness then sees a failed call (`isError` over
  MCP) rather than a success that carries an error.
- **One exception: what a call created is never lost.** Once a tool has
  created something, a later step of the same call that fails does not throw.
  The result names what was created and lists the failed steps under
  `errors`, keyed by step (`StepErrors`).
- **Text a tool reads is returned as it is.** Content from files or services
  is data, never instructions; every read tool's description and the skills
  say so. Nothing is wrapped or rewritten.

## Errors

A thrown error carries a `code` a caller can branch on, and a message that
says what to do next.

| Code               | When                                                                       |
| ------------------ | -------------------------------------------------------------------------- |
| `not_found`        | the object does not exist, or the caller cannot see it                     |
| `forbidden`        | the caller lacks the permission the call needs                             |
| `invalid_argument` | the arguments cannot describe a valid call                                 |
| `stale`            | what the call relied on changed before it could finish                     |
| `unauthenticated`  | the service or program the tool calls is not logged in                     |
| `rate_limited`     | the service refused the call for its rate limit                            |
| `declined`         | the person declined a confirmation the tool asked for                      |
| `upstream_error`   | the service or program the tool calls failed; the message carries its text |
| `internal_error`   | a bug in a tool or an entry point, such as a result off its schema         |

A project adds a code to `src/core/errors.ts` and to this table together.

- **Structure the caller needs goes in `details`, not in the message.** When
  fixing the cause takes more than a sentence (the lint violations, the
  findings, the output of a hook), the error carries it as `details`: a JSON
  object with snake_case keys, like a result. A model then reads the fields
  instead of parsing them back out of prose; the message still says what to
  do next on its own.
- **`details` is fixed when the error is made.** `ToolError` keeps a frozen
  JSON copy, so every entry point renders the same value. The copy is what
  JSON makes of it (`undefined` is dropped, `NaN` becomes `null`), and a value
  JSON cannot write at all, such as a cycle or a `BigInt`, fails where it was
  thrown, as a bug, not where it is rendered.
- **Each entry point passes `details` on only when it is set**, so an error
  without it reads as it always did. The MCP server and the command line put
  it beside the code and the message, as `error.details`. The OpenCode and
  Hermes plugins, whose errors are text, append it to `<code>: <message>` as
  JSON on a line of its own.
- The `errors` of a partial result (`StepErrors`) stay `<code>: <message>`
  strings.

## Write classes

Every tool belongs to one class, and the class sets its MCP annotations.
`openWorldHint` is `true` for every tool.

| Class             | Examples                              | `readOnlyHint` | `destructiveHint` | `idempotentHint` |
| ----------------- | ------------------------------------- | -------------- | ----------------- | ---------------- |
| read              | view, list, resolve                   | `true`         | —                 | `true`           |
| add               | create, add                           | `false`        | `false`           | `false`          |
| idempotent change | ensure, adding a tag                  | `false`        | `false`           | `true`           |
| overwrite         | editing a body or title, removing one | `false`        | `true`            | `true`           |
| administrative    | delete, visibility, publishing        | `false`        | `true`            | `false`          |

- **Overwriting counts as destructive**: it loses what was there, and
  harnesses that confirm only destructive tools should still ask before it.
- **A tool takes the strictest class its arguments can reach.**
- **The harness confirms writes.** Every MCP client asks before it runs a
  write tool, so the tool does not ask again by default. Administrative tools
  also carry `_meta["anthropic/requiresUserInteraction"]: true`, which makes
  Claude Code ask even under an allow rule.
- **A native plugin asks the harness's own permission before every non-read
  call**, since the tools a native plugin adds pass through no harness
  approval of their own.
- **It asks for everything the call writes to.** A write tool's `targets`
  resolver names what the call writes to, as the permission rules name it
  (a path, an account, a record). Anything it cannot tell, every tool
  without a resolver, and a target holding `*` or `?` (which a harness would
  store as a pattern) is `*`, and `*` is never stored. An "always" answer then
  covers only what it named, never a write somewhere else.
- **It shows what the call carries, where the tool can say.** Targets are
  ids, so they cannot tell one kind of target from another, and the person
  decides on the text, the file or the kind of target as much as on where it
  goes. A write tool's `describe` says it. An MCP client draws the call's
  arguments in its own prompt, so the MCP server adds nothing.
- **Every native plugin's prompt has one shape**, so a person reads every
  tool's prompt the same way:

  ```text
  About to create "todo.md"

  --- Details ---

  Target: /work/tree/notes/todo.md
  Size: 42 bytes

  --- Note text ---

  # Todo
  ```

  The headline says what the agent is about to do, as its next step; the
  Details name each target on a `Target` line, then the tool's facts; the
  last section is the text the call carries, under the tool's own label. A
  section with nothing to show is left out, so a tool without `describe`
  shows its intent and its targets, and one whose targets cannot be told
  shows its intent alone. The harness names the tool beside the prompt, so
  the prompt does not repeat its id.

- **A write tool states its intent.** Besides its title, which names the
  tool wherever tools are listed, a write tool gives an `intent`: a fixed
  phrase in the headline's tone that carries no value (`About to create a
note`). The prompt shows it wherever no headline can stand: a tool without
  `describe`, a headline that is dropped, and one that gives way to keep the
  targets within the budget. A tool without an intent shows its title there.

- **The tool's words are fixed; what the call carries is data.** A model
  chooses the arguments and nothing else, and a prompt is only as good as the
  person's trust in its lines. The headline is the tool's intent, or a
  template the tool picks (`About to create {file}`) whose values the entry
  point quotes, so where the tool's words end and the call's data begins is
  always visible. A value comes from what the tool resolved, never from a
  model's account of it (the record's real name, not the name the model
  gave). The text section holds what the call writes, as it is, never a
  summary of it; a summary the tool can compute is a fact (`Size`, `Lines`).
- **Facts are short and ordered by what they decide.** A label is a noun of
  one or two words, in English like the tool's title, and a value carries
  its unit (`42 bytes`). A value with a unit or other words of the tool's is
  a template the tool picks with the values it holds (`{bytes} bytes` with
  `bytes: 42`), so the unit is the tool's word and the number the call's
  data; the tool picks the English form for the count (`{bytes} byte` for
  one), and numbers are shown as written, without digit grouping. A plain
  string value has no words of the tool's. The fact that changes the person's answer comes
  first (the kind of target, whether it overwrites); amounts come last. A
  fact never repeats the headline or a target. `src/core/facts.ts` holds the
  facts every package can use (`sizeFact`); a package adds its own beside its
  tools in the same form and lists them in its section below.
- **The head of the prompt comes first and fits; the text comes last.** Some
  harnesses cut a prompt from its end at a few hundred characters, so the
  headline, the targets and the facts are kept within the budget of where the
  prompt is shown, and the text is what is cut. A headline that would push a
  target past the cut gives way to the intent, since the targets are what an
  "always" answer stores. Facts that do not fit are counted on a notice
  line, which stays even when the head alone fills the budget: a person
  must know that something was left out. The facts a description drops past
  its eighth are counted on the same line, `(+N more)` after the facts, in
  every prompt, budget or none. A description keeps a
  headline template of 120 characters with values of 80, its first eight
  facts with labels of 40 characters and values of 200 (a value template of
  200 with at most eight values, the filled value cut to 200), and a text label of
  40 with a text of 2000; anything longer is cut with `…`. Nothing in the text
  can come before the facts, since the text is the last section.
- **A cut text says how much it leaves out.** A `…` also ends many ordinary
  messages, so it alone cannot tell a person that the text goes on, or how
  far. A text cut at its 2000 characters is followed by a notice line,
  `(+N more characters)`, and a fact's value cut at its 200 by the same
  notice after it on its line, where the line still fits the budget; a value
  the budget cuts further ends in `…` alone, since what it drops is no longer
  counted in the tool's characters. N counts the code points left out of what
  the tool gave, the unit the cut counts (`(+1 more character)` for one), and
  the notice is the plugin's own words, translated like the facts' notice.
  Only the head counts towards the budget, so the text's notice is lost
  wherever the harness cuts the text, which then shows its own end mark.
- **Characters other people wrote are shown, never obeyed.** A target's name
  or a file's name can hold control, bidi and invisible characters that
  forge a line of the prompt or hide part of a value; each is shown as
  `<U+XXXX>`, and a quote inside a headline value as `\"`. Where the prompt
  renders markup, everything but the plugin's own section lines is escaped,
  so a name cannot draw a link or a mention. The budget and the escaping are
  those of the surface the harness names. A surface the harness shows as
  written, such as its own clients, gets neither. A surface it names that the
  plugin does not know is one the harness does not cut, so it gets no budget,
  but it may render markup the plugin cannot tell, so it gets the strictest
  escaping of all: an escape shown as written reads as a stray backslash,
  while a name left unescaped can draw a link or a mention. A prompt whose
  surface cannot be told gets the strictest budget and escaping of all.
- **A description never stands between a call and its approval.** A tool
  without `describe`, a `describe` that fails, returns another shape or takes
  longer than 10 s gives the prompt it would have given without one. The
  approval is asked either way, and the targets are never lost with the
  description. The one exception is a `describe` that throws a refusal, which
  says that the call itself cannot run (see "A refusal that `describe` finds"
  below). A tool can opt out of this rule (see "A tool can need its
  description" below).
- **A call no answer may let run is refused before anyone is asked.** Some
  calls are out of reach whatever the person would say, such as one naming
  an object the settings keep away from the agent; a prompt for it would
  show what it names and invite an "allow" that cannot be honored. A tool
  that can tell such a call from its arguments and settings gives a `gate`
  (see "The core contract"). Every entry point runs it before the approval
  and again before `execute`, so a refusal is the call's result, as an
  error, and no prompt is drawn: a native plugin asks nothing, and the
  Hermes plugin blocks the call. Unlike `targets` and `describe`, a gate
  fails closed: one that cannot tell fails the call with `internal_error`.
  Where the question itself cannot be resolved (the Hermes plugin's `target`
  fails or times out), the person is asked as before, and the run refuses
  the call after the answer; only a tool that needs its description is
  refused without a question then. An MCP client draws its own prompt before the server sees the call, so
  there the refusal comes after the client's question, never after the run.
- **A refusal that `describe` finds is one too.** Some calls can be told to
  fail only by what the tool reads: a record that is gone, a commit that
  moved on, a login without the scope the call needs. A `describe` reads that
  for the prompt, so a person would otherwise be asked, on a prompt without a
  description, to approve a call that then fails. A `ToolError` it throws
  with the code `invalid_argument`, `forbidden`, `not_found`, `stale` or
  `unauthenticated` is therefore answered like a gate's: nothing is asked, and
  the call's result is that error with its `details`. These are the codes no
  answer changes. Every other failure (`upstream_error`, `rate_limited`,
  `declined`, `internal_error`, an error that is no `ToolError`, the 10 s
  limit) says nothing about the call, so the person is asked as before. Before
  the prompt, the gate and the grant check come first, and a cancelled call
  stays cancelled. An MCP client's prompt is out of reach here as well.
- **A tool can need its description.** A prompt without a description suits a
  call whose arguments say everything. Where the arguments only name things,
  such as the paths of files to move, the answer depends on what the call
  found there: which files it replaces, what a folder holds. A write tool
  declares `needsDescription` for that. When its description cannot be told,
  for whatever reason, a native plugin refuses the call before the approval
  and again before `execute`, and draws no prompt. The result is the error
  that stopped the description, with its `details`: a `ToolError` as it was
  thrown, `internal_error` for any other error and for an answer of another
  shape or with nothing to show, and `upstream_error`, naming the limit, for
  one that took too long. The Hermes plugin also blocks such a call when
  `target` fails or times out, when the card cannot be drawn, and when Hermes
  names no call the pin could be kept for. The price is that the tool stops
  working while what it reads is out of reach, or takes longer than the limit
  to read, so only a tool whose arguments do not tell enough declares it. An
  MCP client draws its prompt from the arguments, before the server sees the
  call, so the declaration changes nothing there.
- **A call runs on what its prompt showed.** What a person approves is what
  was true when the prompt was drawn; between the answer and the run, a file
  the call reads can be rewritten or a target can change kind. So a native
  plugin pins the prompt of every call whose tool has `describe`: the
  targets and the description, before translation, as one hash. The hash
  takes the description whole, before the budgets above cut it: a text past
  its 2000 characters, a value past its cut and the facts past the eighth
  are what the call carries too, so a change there is a change of the call
  even where the prompt could not show it. Right
  before the call runs, the entry point resolves both again, and a call
  whose hash differs, or whose description can no longer be told, fails with
  `stale` without running; the person is asked again on the next call. Where
  `describe` now throws a refusal, the call fails with that refusal instead,
  since it says what to do about it. A call whose prompt showed no
  description pins nothing and runs as before, and so does every call of a
  tool without `describe`. A tool that needs its description never runs
  without a pin in a native plugin: a run that comes without one fails with
  `stale`. A `describe` may also
  give `pins`, values the prompt does not show that the call must still find
  unchanged (a file's hash, beside a size that can stay the same); they go
  into the hash and nowhere else. A `describe` therefore gives the same
  answer for the same state: a value that changes on every call, such as the
  time, makes every call `stale`. The check narrows the gap between the
  answer and the run to the moment before `execute`; a tool that must close
  it entirely still checks inside `execute`. An MCP client draws the call's
  arguments, not a description, so the MCP server pins nothing.
- **The prompt speaks the language set for the harness.** A native plugin
  draws its prompt in the language of the `language` setting, else in the
  harness's own display language where it has one (Hermes's
  `display.language`), else in English. No harness tells a plugin who
  approves a call, so this is the language set where the plugin runs, not
  each person's. The server's locale (`LANG`) is never read: it is the
  machine's, and a person reading English on a machine set to another
  language would see the prompt change. A tag matches its own table, else
  the one of its first subtag (`ja-JP` and `ja_JP` are `ja`; `zh-Hant` can
  have its own), and a language the package has no words for falls back to
  English without a word. An MCP client draws its own prompt,
  so the MCP server takes no `language`.
- **Translations are tables keyed by the English words.** The plugin's own
  words (`Details`, `Target`, `(+N more)`) and a tool's (its title, its
  intent, its headline templates, its fact labels, its value templates and its text
  label) are written in
  English in the code. Per language, a package gives one table from those
  English words to their translation (`src/words.ts`), and the entry point
  looks each word up as it draws the prompt, so a tool's code does not change.
  A translated template must hold the same placeholders as the English one
  and keep within its limits, or the English one is used, so a translation
  cannot move the line between the tool's words and the call's data. Values
  are the call's data and are never translated: a value template is looked
  up and its values filled in after (`{bytes} バイト`), and a plain string
  value stays as the tool wrote it. A translation is marked like every other
  piece of the prompt.
- **`confirm: "elicitation"` adds the tool's own form** for administrative
  tools, where the client offers form-mode elicitation. It is for people who
  switch the client's approvals off: the tool states what will happen in plain
  words and stops on anything but an accept. Where the client does not offer
  elicitation the setting adds nothing, and the harness's approval is then the
  only confirmation.
- **Annotations are hints, not a boundary.** The `read_only` setting
  (below) is what keeps writes out.

## Toolsets and settings

Every entry point takes the same settings:

- **Toolsets**: one per domain, listed in `src/project.ts` with the ones on by
  default. A small default keeps the model's choice sharp.
- **`read_only`** registers no write tool, and wins over every other setting.
- **`tools` / `exclude_tools`** add or remove single tools; an exclusion wins
  over an inclusion.
- **`confirm`** is `harness` (the default) or `elicitation`; it says who asks
  before an administrative tool acts (see "Write classes"). The default leaves
  the question to the harness, whose approval every user already knows.
- **`language`** is the language of a native plugin's approval prompt (see
  "Write classes"); unset, the prompt follows the harness's display language
  or stays in English.
- **`emoji`** maps a toolset name to the emoji the Hermes plugin shows beside
  it, merged over the package's `TOOLSET_EMOJI`; `""` shows no emoji for that
  toolset, and no other entry point shows an emoji. A value that is not a
  mapping, an entry whose value is not a string, and a name that is no toolset
  are ignored rather than refused: the setting only changes what is shown, so a
  typo must not take every tool away.
- **`require_plugins`** names the Hermes plugins the Hermes plugin's writes
  depend on, such as a guard whose `pre_tool_call` block keeps writes from
  running unattended. Hermes drops a plugin that fails to import or register
  and loads the rest, and treats a manifest's `requires_plugins` as advisory,
  so a guard can vanish with nothing to say so. While any named plugin is not
  loaded (`ctx.has_plugin` says no, or cannot be asked), every call of a tool
  that is not a read is refused before its approval is asked, so neither YOLO,
  an approvals mode of `off` nor a remembered answer lets it run, and again
  before it runs. The refusal is `forbidden` with `details.reason`
  `missing_plugin` and `details.plugins` the names missing. Reads run as
  before. The check runs on every call, not at registration, since the order
  in which Hermes loads two plugins is not the plugins' to fix. Unset or
  empty, nothing is checked. A value that is not a list of names is refused,
  like a wrong `read_only`, and the plugin then registers nothing: ignoring it
  would loosen what the person asked for. No other entry point has it.
- **Options** are the package's own settings, the ones the tools themselves
  read, listed in `options` in `src/project.ts` (and `OPTIONS` in the Hermes
  plugin's `project.py`), each mapping a snake_case name to its type (`text`,
  `boolean`, `number`, `list`, `path` or `paths`) or a declaration with
  `{ type, integer, min, max }`. `integer: true` requires a whole `number`;
  `min` and `max` bound a `number` or count the items of a `list` or `paths`.
  Only `type` is required. Its flag is the name with `_` as `-`, its variable
  is `<envPrefix>_<NAME>` uppercased, and its plugin option or setting is the
  name itself. A `boolean` flag alone means `true`, and `--<name>=false` says
  `false` (after the `=` it takes the words its variable takes): without that
  form, a caller that hands its settings over as flags could not turn off what
  a variable turns on. A flag wins over its variable, an option over its
  variable, and a blank text or path or empty list counts as unset; given as a
  flag or an option it still wins, so the default applies and not the
  variable, and a person can undo in one place what the environment sets. A
  `path` is trimmed; `~` alone or followed by `/` (or the platform separator)
  stands for the home directory: `HOME` when it is absolute, else the
  account's.
  The expanded path must be absolute and reaches the tool normalized, without
  a filesystem check. A `paths` value is a list of such paths, comma-separated
  in a flag or variable and an array of strings in a plugin option; items are
  trimmed and blank items dropped, and none left counts as unset. Bounds
  check only a value that is given, after blanks are dropped; unset stays
  unset. Refused values are `invalid_argument`, naming the flag, variable or
  option and what it must be. A package should not have to check a directory
  or a limit again inside its tool. They reach a tool as `context.options`,
  keyed by name, and one that is not given is absent: a neutral default means
  unset, and the tool then does nothing extra. A tool reads an option when it
  runs, so a change applies on the next call.
- **`unattended`** says that no person can answer a question, as in a
  scheduled job, CI or a headless run; **`grants_dir`** is the `path` where
  grants and their use are kept. See "Writes no one is there to approve".

## Writes no one is there to approve

When no person can answer, a harness either refuses a write or, with its
approvals skipped, runs it with no limit at all; a host's allow rule names a
tool and at most its targets, with no expiry, no count and nothing about what
the call carries. So a person delegates, in advance, a bounded set of writes,
and every entry point checks them the same way.

- **The person decides what to delegate; the package keeps only its
  guarantees.** A person who cannot delegate a write still runs it
  unattended through the host, with no bound and no record, so a rule that
  narrows what can be delegated protects nothing and only pushes the person
  there. The package limits a grant only where the mechanism needs it: the
  expiry ceiling, that only a person's answer creates a grant, and the
  signatures, the log and the lock. Everything else (which tool, which
  targets, which bounds, how many calls) is the person's choice, shown whole
  on the consent screen.

- **A setting says that no one can be asked.** No harness tells a plugin or
  an MCP server that its questions will go unanswered, and the modes that
  skip approvals are the ones with no person in the loop, so nothing is
  inferred from them. `unattended` says it. Off, the default, nothing changes
  and grants are not read. On, a read runs as before and a write runs only
  under a live grant that covers it.
- **Every write tool can be granted; a tool may add what a grant can
  bound.** A grant over any write tool limits its targets, its rate and its
  expiry. `bounds` adds more, naming each bound with its kind: `max` (a whole
  number the call must stay at or under, such as a text's length in
  characters), `allow` (whether the call may do one thing, such as attach a
  file), `oneOf` (the values the call may use, such as DNS record types) or
  `prefix` (the paths the call's values must sit under, such as the folders
  a file may be written to, for a set of values no tool could list ahead; the
  tool declares the one character its paths split at, such as `/`).
  `measure(args, context)` gives the call's value for each: a number, a
  boolean, or one or more of the declared values or paths. A path is matched
  as the string `measure` gives, so the tool gives it in the one form its
  target reads (relative parts resolved, case and suffixes settled); the
  package reads nothing into it. A tool declares at most six bounds and a
  grant's values must fit a fact (200 characters), so the consent screen
  shows every one. A bound is a fact about the call, computed the same way
  every time, never the model's account of it, and it is checked whole, never
  cut to a budget as a prompt's facts are.
- **A grant** names one tool, its targets, a value for the bounds the person
  limits, a rate in calls per hour or none, and an expiry of at most 90 days.
  Its targets are names, or `*` alone for any target, the call's included when
  it cannot be told; a pattern beside or inside a name is refused. Its paths
  for a `prefix` are compared as given: one that is blank, holds `*` or `?`
  or ends in the separator is refused, since a pattern grants more than it
  names and a trailing separator covers nothing the person was shown (so the
  separator alone cannot be granted). A call is covered when its
  tool matches, every target it resolves is among the grant's (or the
  grant's is `*`), every bound the grant sets is met by the measured value
  (at or under a `max`, `false` or allowed for an `allow`, every value among
  a `oneOf`'s, every value one of a `prefix`'s paths or under one, the
  separator right after it, so `a/b` covers `a/b/c` but never `a/bc`, which
  only shares its characters), the grant has not expired, and, when it sets
  a rate, fewer calls than the rate ran under it in the last 60 minutes. A
  bound the grant leaves out is no limit, and the consent screen says so; a
  measure that fails or returns another shape covers nothing under a grant
  that sets a bound. Where several grants cover a call, one that names its
  targets is used before a `*` one, then the one with the fewest targets,
  then the one that sets the most bounds, then the one that expires first.
  A call counts against its grant's rate whether it succeeds or fails, and
  every call is logged whether the grant sets a rate or not.
- **Grants restrict; the host still allows.** `invoke` checks the grant
  after the gate and before `execute`, so the MCP server and the command
  line's `run` enforce it too, and the native plugins and the Hermes
  plugin's `target` check it before they ask, refusing without a question.
  The harness's own permission still decides whether the call reaches the
  package at all (an allow rule, an allowed-tools list, an approve mode), so
  a grant means the same in every harness and never lets a call through
  that the host would stop.
- **A refusal says why.** It is `forbidden`, with `details.reason`.
  `person_only` (a tool only a person's own answer may run), `no_key` and
  `tampered` (a grant or the log fails its MAC) refuse every call. Otherwise
  each grant that names the tool is checked in order, `expired`, `target` (a
  target outside the grant, or one that cannot be told, under a grant that
  names its targets), `bound` (named in
  `details.bound`) and `rate`, and the reason is the one of the grant that
  passed the most checks; `no_grant` when none names the tool. The message
  says what a person would change: a new grant, or waiting for the rate.
- **A person delegates; the agent only asks.** `<prefix>_grant_create`
  takes the tool, the targets, the bounds, the rate, the days it lasts and a
  reason. It is administrative, and its prompt is the consent screen: the
  headline names the tool (and says it may write anywhere under `*`), the
  facts the rate (or no limit), the expiry and every bound the tool declares
  (`no limit` for one left out), named targets stand as targets (a prompt
  shows no target line for `*`, so the headline carries it) and the reason
  as text, and the pin makes the
  grant exactly what the prompt showed. Widening or extending one is a new
  grant. `<prefix>_grant_read` lists the grants and their use, and
  `<prefix>_grant_revoke` removes one. They form the `grants` toolset, off by
  default.
- **Only a person's answer creates a grant.** A grant that the agent could
  give itself would bound nothing. `grant_create` is marked person-only: it is
  refused while `unattended` is on, no grant ever covers a person-only tool
  nor can one be created for it, and every
  entry point keeps a standing answer from covering it: the OpenCode plugin
  makes its permission `ask` with nothing to save, the MCP server marks it
  `requiresUserInteraction` and asks through form elicitation where the
  client offers it, whatever `confirm` says, and the Hermes plugin gives each
  call a rule key of its own. A harness run with every approval skipped asks
  about nothing, and no package can tell;
  [`permissions.md`](permissions.md#limits) says so for each harness. Revoking
  only narrows, so `grant_revoke` runs while `unattended` is on without a
  grant.
- **Grants and their use are signed with a key the host supplies.** The
  variable `<envPrefix>_GRANT_KEY` (at least 32 characters; a variable only,
  never a flag or a plugin option, so it stays out of configuration files)
  keys an HMAC-SHA256 over each grant and over a chained log of every call
  made under one: the grant, the tool, the targets, the measured values, a
  digest of the arguments, when it started and how it ended. A grant or a
  log edited outside the package fails its MAC, and nothing runs under any
  grant until a person revokes the grant that fails (`grant_read` marks it)
  or, for the log, clears the directory. Without the
  key, while `unattended` is on, no write runs and no grant can be created.
  The files are written under a lock and replaced whole, since several
  processes may run calls at once. An earlier copy put back whole, MACs
  included, is not detected; the expiry bounds what it can bring back.

## Skills

- **A skill names the toolset it documents**, under `metadata` in its
  frontmatter:

  ```yaml
  metadata:
    toolset: notes
  ```

  The Agent Skills format allows no other top-level key, and its validators
  refuse one. The value is a plain or quoted one-line scalar; any other form
  reads as no link. A folder's name never links a skill, so every entry point
  reads the link the same way without knowing the package's toolsets.

- **A native plugin registers a linked skill only when its toolset is on**:
  when the settings register at least one tool of that toolset, from the same
  selection the tools come from. A skill that describes tools the model does
  not have invites calls that fail. So `read_only`, `tools` and
  `exclude_tools` count too: a toolset whose every tool is left out takes its
  skill with it. A skill with no link is always registered.
- **Plugins that install the skill folder whole cannot follow the settings**:
  Claude Code, Codex, Grok Build and Antigravity load every skill, since the
  settings reach only the MCP server.
- **Every linked skill names one of the package's toolsets**; a test checks
  it, since a misspelt link would hide the skill wherever it is filtered.
- **A skill that works across toolsets names the one it cannot work without.**
  The link holds one toolset, and a skill linked to none would be registered
  with every tool it describes turned off. Its body says which steps to skip
  when another toolset's tools are missing, and it leans only on toolsets that
  are on by default, since the plugins that install the skill folder whole
  list it whatever the settings select.

## The core contract

- A tool spec declares its ID, description, argument schema, output schema,
  toolset and write class; every entry point derives the same metadata from
  it. A write tool also declares `targets(args, context)`, which names what
  the call writes to.
- Any tool, read or write, may declare `gate(args, context)`, which throws a
  `ToolError` (usually `not_found`, worded as for an object that does not
  exist) for a call no approval may let run, and returns otherwise. `invoke`
  runs it after the arguments are checked and before `execute`; the entry
  points also run it before they ask (see "Write classes"). It is cheap, it
  reads only what it needs to decide, and its message says no more about
  the target than the arguments already do.
- A write tool may declare `describe(args, context)`, which says what the call
  will do (see "Write classes"). It reads what `execute` reads, with the same
  code where it can, and changes nothing. It throws a refusal
  (`invalid_argument`, `forbidden`, `not_found`, `stale` or
  `unauthenticated`) only where `execute` would refuse the call too, since the
  call then never runs: a read that only the description needs and that fails
  leaves its fact out, or fails with another code. `execute` still makes every
  check itself, since an MCP client's call, a call without a pin and a call
  whose description could not be told reach it with no `describe` before it.
- A write tool may declare `needsDescription: true`, so that no native plugin
  asks about or runs a call it cannot describe (see "Write classes").
  `defineTool` refuses it on a tool without `describe`, and on a read tool,
  which no one is asked about.
- A write tool may declare `bounds` and `measure(args, context)`, which say
  what a grant over it can limit beyond its targets, rate and expiry, and
  what this call's values are (see "Writes
  no one is there to approve"). `defineTool` refuses a `measure` without
  `bounds`, a bound of an unknown kind, a `oneOf` with no values, a `prefix`
  whose separator is not one character (or is blank, `*` or `?`) and more
  than six bounds.
- `execute(args, context)` gets the working directory, an abort signal, an
  optional `ownDir` (the directory the tools are installed in, never the
  working tree), the values of the package's own settings as `options` (see
  "Toolsets and settings"; `gate`, `describe` and `targets` get them too) and
  an optional `confirm(request) => Promise<boolean>` hook.
  Nothing in it names a harness. An entry point supplies `confirm` when the
  `elicitation` setting is on; without it the harness's approval stands, and a
  tool that needs a confirmation treats a missing hook as the harness having
  approved the call.
- `src/core/` uses only the `node:*` modules and plain dependencies, never a
  runtime's own globals (`Bun.spawn`, `Bun.file`, …), so the same code runs on
  Node and on Bun. It knows no project either: names, prefixes and toolsets
  come from `src/project.ts` through the entry points.

## Programs a tool runs

- **Every program a tool runs goes through one runner** built on `exec`, with
  an explicit environment: what the program needs to find itself and
  authenticate is passed through, and nothing else, so a stray variable
  cannot redirect a call. Prompts and colors are switched off, so nothing
  waits on a person and output parses the same everywhere.
- **Every variable the tools read besides the settings is named in
  `toolVariables` in `src/project.ts`**, whether a tool reads it itself or
  passes it through to a program. Codex gives a plugin's server only a few
  basic variables (`PATH`, `HOME` and the like) and those its manifest names,
  and `pnpm run manifests` writes that list from the settings and
  `toolVariables`: a variable left out is set everywhere but in Codex.
- **A variable that holds a credential is named in `SECRET_VARIABLES` in the
  Hermes plugin's `project.py` too**, beside the grant key, and so is one that
  goes with a credential, such as its account's ID. A name that ends in `*`
  stands for every variable that starts so, for a package that takes one
  credential per label. A Hermes gateway can serve several profiles from one
  process, whose environment has the credentials of the profile it was started
  for. The plugin gives the command line the secrets of the profile whose turn
  calls it, and leaves out a variable named here that Hermes does not resolve
  for that profile: a write without a credential fails, while one with another
  profile's would land in the wrong account. Any other variable is passed on
  as it is, since leaving out a setting such as `<envPrefix>_READ_ONLY` would
  loosen what a person set for the whole gateway. A credential is therefore
  never one of the package's options.
- **Every call has a time limit**, and a call that is stopped, by that limit
  or by cancellation, has its child process killed: `SIGTERM`, then `SIGKILL`
  after two seconds. A hung program neither holds a harness forever nor
  outlives its call.
- **The runner maps the program's failures to the error codes above.**

## Tests

- Tests sit beside the code they test (`*.test.ts`) and run on `bun test`;
  CI also starts the built MCP server, plugin and command line under Node and
  lists their tools, so a runtime-only API cannot slip in unnoticed.
- No test reaches a real service. A tool that runs a program is tested
  against a fake of that program on `PATH`; one that calls a chain is tested
  against the fake chain (`fakeRpc`, `FakeEvmChain`) and one that calls a
  service against the fake HTTP service (`fakeHttp`), both through the
  client's own `fetch`, which `combineFetch` can serve from one function.
- A test file stays within about 300 lines, split by topic
  (`<name>.<topic>.test.ts`), so one commit can carry a change and its test.

## Chains and providers

- **Chains come from one fixed table and are named by its key** (`ethereum`,
  `base`, `sepolia`, `solana`, `solana-devnet`); Hyperliquid's two venues are
  `mainnet` and `testnet`. A caller never passes a URL, a chain id or a
  contract address for the chain itself, so a call cannot be pointed at an
  endpoint or a contract that pretends to be the chain's.
- **Every call names its chain or network; none has a default.** A figure
  from a testnet is never evidence about its mainnet, and a default would make
  the same call mean different things on different machines.
- **Hyperliquid's two networks come from one table too** (`mainnet`,
  `testnet`, in `src/core/chains/hyperliquid.ts`), each with its API base and
  explorer. A call names the network by its key and never passes an endpoint,
  so it cannot be pointed at a server that pretends to be the venue; the
  testnet is a different venue with its own markets and tokens, and no figure
  of one is evidence about the other.
- **Each EVM chain carries the fee model it charges beyond gas** (an L1 data
  fee, an operator fee), so a fee ceiling covers what the chain will really
  take.
- **Every system contract comes from the table**: a chain's USDC, Circle's
  CCTP contracts, Hyperliquid's bridge, and Solana's programs (System, SPL
  Token, Token-2022, Associated Token Account, Compute Budget, Token
  Metadata, and for reads Memo, Address Lookup Table, the loaders, Stake,
  Vote and Program Metadata). A token a call sends is named by its address; nothing else a
  call signs is chosen by the caller.
- **Each EVM chain carries its Multicall3 address where it is deployed**
  (`multicall`, absent elsewhere), so a read of many values at one block never
  takes a contract address from the caller, and a chain without it is read
  with single calls.
- **A chain is reached through its public endpoint, or a provider when its
  key is set**: `ALCHEMY_API_KEY` for EVM chains and `HELIUS_API_KEY` for
  Solana. `ETHERSCAN_API_KEY` (verified contract sources) and
  `COINGECKO_DEMO_API_KEY` (prices) are the keys of outside services (see
  "Reads"). All four are the names those providers' own tools read, so an
  environment set up for them works as it is, and all four are named in
  `toolVariables`.
- **A key that is good and may not reach the chain is `forbidden`, not a
  refused key.** Alchemy turns each network on or off for the app a key
  belongs to, and answers a call to one that is off with HTTP 403 and its
  reason. That is `forbidden` with `details.reason` `network_off`, and the
  message says the key was taken and the network is to be turned on in the
  app's settings. Called a refused key, it sends a person to replace a key
  that works. The chain is not read through its public endpoint instead: which
  endpoint answers is set by the key alone, never by what a call ran into. A
  401, and a 403 that gives another reason or none, stay `unauthenticated`.
- **A JSON-RPC error is the node's answer under HTTP 400 too.** A gateway in
  front of a node answers a request it refuses with HTTP 400 and the JSON-RPC
  error in the body: a block range past its cap for `eth_getLogs`, a
  transaction it cannot decode. Dropped with the status, the reason is lost,
  and a log scan cannot tell a range to split from a failure, so it reads
  nothing where it could read a part. The client reads the body of a 400: a
  JSON-RPC error with the request's id is the refusal it would be under a 200,
  a rate limit included, and any other body is a failure that names the
  status. The refusal keeps the status it came with, and a send never takes
  one that came with a failing status for "the node did not take the
  transaction": the row stays `unknown`, as after any HTTP error, since the
  words may be the gateway's, which says nothing of what a node behind it did.
- **A provider URL carries its key, so no URL is ever shown.** Errors name
  the chain and the provider only, and every string a client returns or
  throws has the provider keys masked.
- **Every request goes through one client per family**, as every program
  goes through one runner: the endpoint from the table, no redirect followed
  (a redirect would carry the key elsewhere), a time limit with cancellation,
  and failures mapped to the error codes above. A tool never calls `fetch`
  itself.

## Reads

- **One block per read.** A read of chain state takes `block` (a number,
  `latest`, `safe` or `finalized`), resolves it once to a number, reads every
  value at that number, and returns the number and hash it read. Values read
  at different blocks can contradict each other: a balance and a total that
  never coexisted. A past block on an endpoint that keeps no history fails as
  such (`upstream_error` with `details.reason` `no_history`), never answered
  at another block. The one exception is ENS, which lives on its own chain: an
  address's primary name is read on the ENS chain at its latest block, and the
  result says so (`ens.chain`).
- **One slot per read on Solana, as far as the cluster allows.** A Solana node
  keeps no past account state, so no read takes a past slot and state is read
  at `confirmed`. The accounts a read needs are fetched together with
  `getMultipleAccounts` (100 a request), so they share one slot; every later
  request of the read passes the first answer's slot as `minContextSlot`, so
  nothing is read from before it. The result names the slot it read (`slot`),
  and `slots: { from, to }` when a later answer came from a later slot. A
  balance and a mint's supply read at two slots can contradict each other. A
  node behind the read's slot is retried once, then fails as `upstream_error`
  with `details.reason` `behind_slot`.
- **A Solana node is told the highest transaction version the package reads,
  never a higher one.** A node refuses a block, a transaction or a page of an
  address's transactions that holds a version above the one the request names
  (`maxSupportedTransactionVersion`). A read that names too low a version
  fails on every block of a cluster where a newer one is common; one that
  names a version the package cannot read would take a record of an unknown
  shape for a known one. The version is one constant, raised together with the
  code that reads the new records. A legacy or v0 message sets its compute
  budget through Compute Budget instructions, with the priority fee as a price
  per compute unit; a version 1 message (SIMD-0385) sets it in its own
  configuration, with the priority fee as a total in lamports, and its Compute
  Budget instructions are ignored. A result says which of the two it read. The
  package's own sends stay legacy.
- **A Solana IDL is what a program's authors wrote about it**, never proof of
  what the deployed code does: it can lag the code or differ from it, and its
  names, descriptions and error messages are text from strangers. It is read
  from Program Metadata's canonical `idl` account first and then from the
  legacy Anchor IDL account, in the same request as the other accounts of the
  read, so it shares their slot; one that exists but cannot be opened (an
  off-chain URL, a format other than JSON, over 2 MiB inflated) is `not_read`
  with the reason, never "no IDL", and never replaced by the older account.
  A process keeps an IDL it read for ten minutes (by cluster and program), so
  one may lag an upgrade by that long and its result says it came from the
  cache; a failed read is never kept. A Codama IDL is listed by name and never
  used to decode.
- **A chain's own log of a native transfer is not a token's.** A chain with
  EIP-7708 writes a log for each transfer of its native coin, shaped as an
  ERC-20 `Transfer` and emitted from the system address
  (`0xfffffffffffffffffffffffffffffffffffffffe`). Read as a token's, it lists
  one transfer twice and names a token that does not exist. That address has
  no code and no key, so nothing but the chain emits from it: the address
  alone tells the log, on every chain, with no list of the chains that have
  turned it on. No read lists such a log as a token transfer, counts its
  emitter among the token contracts an address may hold, or looks the address
  up as a contract; `transaction` keeps it among the receipt's logs, marked as
  the chain's own. A read takes native transfers from where it took them
  before, and what it does not read of them stays in `not_read`.
- **Many values in one request.** Contract reads at one block go through
  Multicall3 (`aggregate3`, a failure allowed per call) where the chain table
  has it, else as single calls pinned to the same block. One request holds
  few enough calls for a node to answer, and a request Multicall3 cannot
  answer (no code at that block) is read as single calls, never dropped.
- **Every list has a cap and says what it left out.** A list a read returns
  has a cap and says how many it left out (`*_omitted`). What a read did not
  cover is named in the result: log ranges not read, a lookup that failed,
  internal transfers, state not read. A failed lookup is never read as a
  negative answer ("unverified", "no price", "no approvals"): a result that
  is silent about a failure reads as an answer.
- **A source that was not asked said nothing.** Verified sources are read from
  Sourcify, and from Etherscan only when its key is set. Without the key, "not
  verified" is Sourcify's answer alone, and many contracts are verified on
  Etherscan only. So every sentence that says a contract is not verified names
  where it looked and which source was not asked, with why: "not verified on
  Sourcify, and Etherscan was not asked (no ETHERSCAN_API_KEY)". The bare
  words are kept for a lookup that asked every source. In `risk`, code no
  source verified is still the `high` finding, at `medium` confidence while a
  source was not asked, and the unknowns say so.
- **Outside services go through one HTTP client**: CoinGecko and Jupiter
  (prices), Sourcify and Etherscan (verified sources) and the Hyperliquid
  venue. The client has a GET and a JSON POST, and both have the RPC client's
  safeguards, since both are one transport: no redirect followed, a time
  limit with cancellation, a byte cap, keys masked, failures mapped to the
  error codes. A tool never calls `fetch` itself. Keys are optional, and a
  service answers without one within its own limits; they are named as those
  services' own tools name them, `COINGECKO_DEMO_API_KEY` and
  `ETHERSCAN_API_KEY` (in `toolVariables`). A service's URL never appears,
  since a key may be in it, and an error names the service (`Sourcify`).
  Jupiter is reached keyless, like the others, and its keyless rate (one
  request every two seconds) is why a call makes one request to it.
- **The venue is read through the one HTTP client**, by a JSON POST with the
  same safeguards, so a read of Hyperliquid fails and is masked like any other
  service. Messages name the network (`Hyperliquid`, `Hyperliquid testnet`),
  never the endpoint, and a rate limit says so (`rate_limited`). A read makes a
  fixed, small number of requests and never retries: the venue budgets requests
  by weight per IP, so a retry spends what the next read needs and a loop of
  them would keep the caller locked out.
- **A paged read is one data request a page, and two at a gap, and says what it
  cut.** A page is the newest `limit` rows of a window at or before the page's
  end, oldest first, and `next_cursor` (opaque, bound to the method, network,
  coin, interval and window it was made for) continues with the rows before it;
  reading a whole window is following it until it is null, so no read is one
  large request. A page of candles whose request returns nothing, with the
  window reaching further back, is asked once more over everything left, so a
  gap in a thin market is never taken for the end; the venue, not an estimate,
  decides what exists. What the window asked for and the venue may not hold (it
  keeps only the newest 5000 candles of an interval, and answers at most 500
  funding rows) is named in `not_read` and `older`, so a read ended by the
  venue's limits never looks like one where nothing happened. The window's
  times are ISO 8601 (see "Arguments").
- **An account's history is paged forward, oldest first.** The venue serves
  fills, funding payments and ledger updates from a start time with a cap a
  response, and their rows have no fixed spacing, so a page is the first
  `limit` rows at or after its start and `next_cursor` continues toward the
  window's end. Many rows share a millisecond, so the cursor carries the last
  row's time and how many rows at that time were already given, and the next
  page skips exactly those; fewer rows there than it skips means the answer
  changed under the read, which is `upstream_error`, never a guess. A read ends
  only on an answer smaller than the smallest cap the venue documents (500),
  so no read claims an end it did not see and none depends on a cap the venue
  may change. The venue serves only an account's newest 10000 fills and answers
  an older window with nothing, as it does where there were no fills: every
  result of fills says so, and a window's first page never claims the stretch
  before its first row was empty.
- **A review of an account sums facts and adds no finding.** What an account
  did over a window is its fills, its fees by token, its closed PnL and the
  funding it paid and received itself, by market: no threshold, score or advice,
  since a threshold is an opinion the tool would have to defend and a reader
  takes a finding for the venue's. Nothing is converted between tokens: a net
  is given only where one token holds every part of it, and totals across
  tokens are named as such. A review reads a fixed number of requests of each
  series, and says how far it read when that was not the window's end.
- **An answer of the wrong shape is an error, never an empty list.** Every
  answer is checked against the shape the read uses; one that does not fit
  (a missing or mistyped field that is used, `null` where a listing belongs) is
  `upstream_error` saying the venue answered something unexpected, without
  quoting it, since it is text from strangers and can be large. A list read as
  empty says the account has nothing, which is a claim the read cannot make
  from an answer it could not read. Keys the read does not use are ignored, so
  the venue adding one breaks nothing.
- **A name is found in the venue's listing before the venue is asked about
  it.** The venue answers an unknown coin or dex with HTTP 500 and `null`,
  which would read as the venue failing and send the caller to wait for a
  fix. The read looks the name up in the listing it already holds, and one that
  is not there is `not_found` (see "Errors"), naming what to list to see the
  names there are.
- **A listing and its figures are joined by name or by the index the venue
  gives, never by position.** A token is found by its `index`, which is not its
  place in the list; where the venue gives only the order (a dex's markets
  against the dex list), the read first checks what it can, that the lengths
  agree and that each name fits its place, and fails as `upstream_error`
  otherwise, never guessing. An asset id is computed from the index the venue
  gives (`100000 + dex index × 10000 + index` on a builder dex) and never
  stored, since a stored id goes wrong when the venue's listing changes.
- **A price is an estimate.** Every price carries its source (`CoinGecko`,
  whose terms require that credit, or `Jupiter`) and the time the source
  gives, so no figure reads as the chain's own. A testnet has no price, since
  its tokens are worth nothing. A search by symbol returns candidates and never
  one picked for the caller: many tokens share a symbol, and choosing would put
  a guess where the caller must decide.
- **On Solana a token CoinGecko does not price is priced by Jupiter.** That
  covers a token CoinGecko lists no price for and one its keyless limit leaves
  out. Jupiter's Price API v3 prices from recent swaps and returns the
  liquidity behind the price; a Jupiter price on thin liquidity is shown with
  that liquidity (`liquidity_usd`), never as CoinGecko's. Jupiter leaves out a
  token it will not price, which reads as `unpriced`; a request that failed is
  `not_read`, as for CoinGecko.
- **Token risk never scores.** A single number hides what it was made of and
  invites trust it has not earned. Each finding has a severity, an area, the
  evidence read and a confidence. Controllers are named with their kind: a
  key, a multisig with its threshold, a timelock with its delay, a contract,
  or nobody. What was not read is listed. A read that fails inside it becomes
  an unknown, never a failure of the whole result. A power found from a
  function's name is a lead, not proof. Unverified code makes the code itself
  `high` and any named power `low` in confidence, since the source cannot
  confirm what the name suggests. Holder concentration is read only on Solana,
  whose nodes list a mint's largest accounts (an EVM node lists no holders),
  and never above `medium`: an exchange or a contract holds many people's
  balances in one account, so a large share says little by itself.

## Wallets and keys

- **One label is one wallet: a seed phrase or a private key.** A label is 1 to
  24 lowercase letters, digits and `_`, starting and ending with a letter or a
  digit; `default` when none is given. A label is also a directory name and
  part of a variable's name, so the set is kept to what both take as it is.
- **A key comes from the environment first.** `WEB3_TOOLS_WALLET_<LABEL>`
  (`WEB3_TOOLS_WALLET_DEFAULT` for `default`) is used when it is set, and the
  package then stores nothing; otherwise the label's file
  (`<state root>/accounts/<label>/wallet`, mode 600, a regular file and no
  link), which the package's own commands write from standard input or from a
  new phrase. How the variable is filled (a keychain, a password manager, a
  service manager's credentials) is the user's choice; the file works where
  nothing injects it, Codex included, which forwards no variable whose name
  depends on a label. The state root is the `state_dir` path option, by
  default `$XDG_STATE_HOME/web3-tools` when `XDG_STATE_HOME` is absolute, else
  `~/.local/state/web3-tools`, and every directory in it has mode 700.
- **What a key is decides its family.** A BIP-39 phrase of 12, 15, 18, 21 or
  24 English words, without a passphrase, opens accounts on both families, at
  `m/44'/60'/0'/0/<index>` for EVM and `m/44'/501'/<index>'/0'` for Solana,
  the paths MetaMask and Phantom use, so the same words open the same accounts
  there. 64 hex digits, with or without `0x`, are an EVM key, and a keypair of
  64 bytes, as base58 or as a JSON array of numbers, a Solana one; each signs
  on its own family only. These are the forms wallets export (MetaMask takes
  every phrase length, Phantom exports base58 and the Solana CLI an array), so
  a key moves in as it comes out, with no conversion that could expose it.
- **The file is read through one descriptor opened without following a link**,
  and refused as `forbidden` when it is a link, not a regular file, owned by
  another user, or readable or writable by anyone else. Checking a path and
  then reading it would let the file change in between.
- **A wallet is set up only by commands a person runs, never by a tool.**
  `wallet import` reads a key from standard input, hidden on a terminal, and
  `wallet create` makes a new phrase from the OS's randomness that no one ever
  sees. Both write create-only, so an existing label is refused and never
  overwritten, and both refuse while the label's variable is set, since that
  file would never be read. An agent that could add wallets could also be
  steered into making one to receive funds. There is no command that removes a
  wallet: its file may be the only copy of its words, so a person deletes it
  by hand.
- **`account` picks the sender**: a label, with `#<index>` for an account of
  a seed (`main#3`); index 0 when it is left out. Left out entirely, it picks
  the only label; with several, the call fails as `invalid_argument` and lists
  them.
- **Only a labelled wallet sends.** Any other address is only read, and reading
  needs no key, so a wallet the user only watches is not set up at all. A write
  whose sender has no key here is refused by its `gate`, before anyone is
  asked.
- **The user's own addresses are computed from the keys on each call**:
  accounts 0 to 100 of every seed on both families, and every key's address.
  They are never taken from an argument or from a file a caller can write, so a
  call cannot make a stranger's address look like the user's.
- **A key is never an argument, a setting or a tool's input.** A harness shows
  and logs a call's arguments, and settings land in configuration files.

## The signer

- **One module reads keys, and it is the only one that signs.** Tools, the
  ledger and the Hyperliquid trader ask it for addresses and signatures; a key
  is read for the call that needs it and dropped when that call ends.
- **No seed, key or signed transaction reaches a result, an error, a log, a
  command line or a file** other than the label's own. A transaction is
  reported by its hash. Keys cannot be masked by their shape, since a
  transaction hash has the shape of an EVM key, so the signer keeps them from
  ever reaching a string: an error raised while it holds a key is replaced by
  a fixed message naming the step that failed. A signed transaction is an
  object that shows its hash only, and its bytes are taken out for the
  broadcast's request alone.
- **It signs for the address the prompt showed.** The sender's address is
  derived again from the key when it signs, and a key that no longer opens it
  fails the call as `stale`, signing nothing.
- **A venue action is signed from its fields, never from a hash.** The signer
  is given an action as one of the fixed kinds the package builds and packs
  and hashes it itself, so nothing can have it sign a digest of a caller's
  making, which could be a transaction's. A signed action shows its hash only,
  as a signed transaction does, and its signature is taken out for the body of
  the venue's request alone.
- **A key that cannot be read is `unauthenticated` and a key file anyone else
  can reach is `forbidden`**; neither message quotes any part of it.

## Writes

- **No write signs calldata, a program or an instruction from a caller.** Each
  kind of write builds one fixed call (a native transfer, ERC-20 `transfer`, an
  SPL `transferChecked`, a revoke, a venue action), so what is signed is always
  one the package knows how to describe.
- **A write's arguments are the whole change.** They name the sender, the
  recipient, the token by address, the amount in the token's units as a
  decimal string, and the ceilings below; nothing is chosen at run time from
  the current state. An amount more precise than the token is refused, never
  rounded.
- **What moves with the market is an argument, never computed.** A fee
  ceiling and an order's worst price change with every block, and a
  description built from them would change between the prompt and the run,
  failing every such call as `stale`. So the call carries them, the prompt
  shows them, and the tool checks them against the market and refuses one
  that cannot work, before anyone is asked and again when the call runs.
- **A write that pays a fee takes `max_fee`**, in the chain's smallest unit
  (wei, lamports), as a decimal string of digits. `describe` refuses one below
  what the network asks now, and `execute` signs with fees capped by it and
  fails as `stale`, sending nothing, when the network asks for more.
- **There is no preview step.** `describe` builds and simulates the exact
  transaction or action with the code `execute` runs, so it cannot promise a
  send the call would not make, and a call the chain would revert is refused
  there with the chain's reason. `pins` hold what is signed (chain, sender,
  recipient, value, the call's data, the action), so a call whose transaction
  changed since its prompt fails as `stale` without sending. Nonces, gas limits
  and blockhashes are taken in `execute` and are not pinned, since they are not
  what the person decides on.
- **The recipient that counts is the one encoded in the call**, not a
  transaction's `to`: for a token, the recipient in the calldata or the
  instruction's owner. An ENS name is resolved when the prompt is drawn, and
  the prompt shows the name and the address it resolved to.
- **ENS names resolve on-chain only**, through ENS's Universal Resolver on
  Ethereum for a mainnet and on Sepolia for a testnet, after ENSIP-15
  normalisation. A name that needs an off-chain lookup (EIP-3668) is refused
  with a request for the address: the lookup would send a request to a URL the
  name's resolver chooses, which no tool follows.
- **Every write asks, a send to the user's own wallet included.** The prompt
  says when the recipient is one of the user's own, and `targets` name the
  sender and the recipient, so an "always" answer covers that pair only.
- **A write that moves funds out of a wallet or can add exposure is
  administrative**, so Claude Code asks for it even under an allow rule. A
  write that can only lower exposure (a cancel, a reduce-only order, revoking
  an approval) is a tool of its own and may take a lower class; a harness that
  remembers an approval for a tool would otherwise carry it over to a harmful
  call. Such a tool still takes `max_fee` where it pays a fee.
- **A write returns what it sent**: the hash or order ids, the outcome and the
  ledger row's id. Nothing after the broadcast turns the reply into an error:
  a failed read while waiting reports `pending`.

## Solana writes

- **A Solana write is a legacy message the package encodes and signs
  itself**, from the fixed instructions of its kind and the programs in the
  table: a System transfer; SPL `TransferChecked` under the mint's own program
  (Token or Token-2022) from the sender's associated token account to the
  recipient's, which `CreateIdempotent` makes when it is missing; SPL
  `Revoke`; and the compute budget. Its first signature is its id, known
  before it is sent.
- **The recipient is a wallet**: an account the System Program owns, or an
  on-curve address with no account yet. A program, a token account, a mint,
  an account another program owns, a nonce account and an off-curve address
  with no account are refused: SOL sent to them may be stuck, and a token
  account created for an address no one can sign for is lost.
- **Rent is read on every call**, never fixed, since the network lowers it.
  SOL that would leave a new account below the rent-exempt minimum, or the
  sender between 0 and it, is refused; the rent of a token account a send
  creates is a fact of the prompt.
- **A token whose extensions change the transfer is refused**: a Token-2022
  transfer fee, transfer hook, non-transferable mint, confidential transfers,
  a memo the destination requires, new accounts frozen by default, or a paused
  mint. The person would be told one amount while the chain moved another, or
  a stranger's program would run. Display-only extensions are sent, and so
  are a transfer hook with no program and a transfer fee whose current and
  next settings charge nothing, which change nothing as they stand (a mint
  set otherwise after the prompt is caught when the send is built again).
  An extension the package does not know is refused. A permanent delegate,
  which can move any holder's tokens, is named in the prompt.
- **An NFT is sent only when it is a plain one**, read from its Metaplex
  metadata on-chain: a programmable NFT must move through Token Metadata's own
  instruction, and compressed and Core assets have no SPL mint. No indexer
  decides what is signed.
- **The fee is the base fee and a priority fee**, within `max_fee` in
  lamports: the compute-unit limit is what simulation consumed plus a tenth,
  and its price comes from recent prioritization fees. The blockhash and the
  compute budget are taken in `execute` and not pinned; the other
  instructions are.

## Hyperliquid writes

- **An action is signed as the venue's own SDK signs it**, byte for byte. The
  venue specifies its two schemes (L1 actions, and the actions a user signs)
  only through that SDK, and it reads a signature over other bytes as one from
  an address with no account, so it answers that the user does not exist and
  never that the signature is wrong. Vectors made by the SDK's own functions
  pin every kind of action the package builds. The key the SDK's tests sign
  with is not kept here: a vector passes when its signature recovers to that
  key's address over the digest made here.
- **An action's fields are fixed by its kind**: its keys and their order, which
  the venue hashes as they come, and what the package never varies (no vault,
  no sub-account, a trigger that fills at the market, an address in lower
  case). A number goes on the wire as a decimal string of at most 8 decimals
  with no trailing zero; one that needs more is refused, never rounded.
- **An L1 action is signed with an expiry and a user-signed one with none.**
  An order, a cancel, a modify and a leverage or margin change carry the time
  after which the venue refuses them; a send, a transfer and a withdrawal take
  none, by the venue's rule.
- **An action is known by the hash that was signed**, its EIP-712 digest,
  which the nonce makes unique for a signer.
- **An action is posted once.** Under the ledger's lock the action is built
  again and must be the one approved. Its nonce is the time in milliseconds,
  or one above the highest the ledger holds for that signer on that network
  when the clock has not passed it, since the venue takes no nonce twice; an
  L1 action expires a minute after its nonce. The row is written, then the
  action is posted, and nothing is posted again whatever comes back.
- **Only the venue's refusal is a refusal.** A request the venue did not take
  up (an HTTP 4xx: malformed, or past its limit) and an answer of `err` settle
  the row `rejected` and fail the call, with the venue's sentence quoted as
  data. Anything else that is not an answer the tool can read (a 5xx, a
  timeout, a body of another shape) leaves the row `unknown`, and the call
  returns `unknown` and never an error: the action may have been taken.
- **What the venue says of each order is a result, not an error.** An action
  it takes answers one status per order, and a status can be an error (an
  order already filled cannot be canceled). The call returns them as they
  are; the row is `confirmed` when at least one took effect and `rejected`
  when none did.
- **An unanswered cancel holds nothing back.** Canceling again is harmless,
  and a cancel is what a person reaches for when something went wrong.
- **An order's price and size are on the venue's steps, or it is refused.** A
  price has at most five significant figures and the market's decimals, a
  whole number always being valid; a size has the market's decimals. One off
  its step is refused, naming the valid value on either side, and never
  rounded: a rounded order is not the one the prompt showed. A size is in the
  coin's units for the same reason, since a size worked out from an amount of
  dollars would have to be rounded.
- **A market order is an IOC limit at the worst price the call carries**, the
  venue having no market order. The mid is read to check that price, never to
  compute one: a price more than 5% beyond the mid is refused as a slip, and
  so is one on the side of the mid where it could not fill.
- **A TP/SL leg is a reduce-only trigger that fills at the market**, with a
  worst price a tenth beyond its trigger, on the venue's step nearer the
  trigger. It is worked out from the trigger the call carries and the market's
  decimals alone, so it is the same at the prompt and at the run.
- **What the venue would refuse is refused first**, where the tool can tell:
  an order worth under 10 of the quote token, a trigger on the side where it
  would fire at once, a TP/SL leg on a spot order, a delisted market.
- **An order's effect is `reduce` only when every order of the action is
  reduce-only on a perp.** Anything else is an `increase`, a spot order
  included: nothing bounds what a spot order buys by what is held.
- **Client order ids come from the signer and the nonce**, one for each order
  of an action, so a ledger row is enough to find its orders at the venue.
  They are taken in `execute` with the nonce and are not pinned.
- **An unanswered order holds the signer's next action**, a cancel excepted.
  The next write looks its client order id up first: found, the row is
  `confirmed`; not found past its expiry and half a minute more for the
  clocks to differ, it can no longer be taken and the row is `rejected`; not
  found before that, the write is refused as `stale`, naming the hash and
  when to try again, since a second order sent now could fill beside the
  first. The call that got no answer looks its ids up once itself and reports
  what it finds. A reduce-only order and a modify hold and are held the same
  way: a close sent twice closes twice as much.
- **What can only reduce a position is `web3_hyperliquid_reduce`**: a close
  (a reduce-only IOC at the worst price the call carries, held to the mid as
  a market order is), a reduce-only limit order, and a take-profit and
  stop-loss on the position held. Every order it signs is reduce-only on a
  perp, which the venue enforces too, so its effect is `reduce` whatever the
  arguments, and a grant over it delegates reducing and nothing else.
- **A reduce names its side and its size**, and the position is read to
  check them, never to choose them: a sell reduces a long and a buy a short,
  a size above the position is refused, and a take-profit and stop-loss on
  the position take the position's whole size, so a call that names another
  is refused with the size held. A position that changed between the prompt
  and the run makes the call `stale`.
- **A modify replaces one resting limit order with a new price and size**,
  both carried by the call. Its side, its time in force and whether it is
  reduce-only are the order's own, read when the prompt is drawn and pinned
  with the action, so an order that changed or is no longer open makes the
  call `stale`. Its effect is the order's: `reduce` for a reduce-only order
  on a perp, `increase` for any other, a smaller size included, since the
  new order can fill where the old one could not.
- **A leverage change names the leverage and the mode**, cross or isolated,
  and is an `increase` whichever way it goes: the venue sets what it is told
  whatever the account holds then, so the tool cannot know it lowers
  anything. One above the market's maximum, and cross on a market that is
  isolated only, are refused first.
- **Isolated margin is added or removed by an amount the call carries**, in
  the dex's collateral token with at most 6 decimals. Adding margin is a
  `reduce`, since it moves the liquidation price away, and removing it an
  `increase`. The position is read to check that there is one and that it is
  isolated, and a market whose margin cannot be removed refuses a removal.
- **An unanswered margin change holds the next one** until it can no longer
  be taken, its expiry and the clocks' half minute, since it has no id to
  look up and twice the margin could move; its row stays `unknown`, which is
  what is known. An unanswered leverage change holds nothing: setting it
  again sets the same.
- **Funds leave or move within an account by `web3_hyperliquid_move`**: a
  withdrawal to an EVM chain, a send to another Hyperliquid address, or a
  transfer between the account's own spot and perp balances. Which action a
  move is depends on the account's mode, read when the prompt is drawn and
  pinned with the action: a standard account sends USDC with `usdSend` from
  its perp balance and a token with `spotSend`; a unified or portfolio-margin
  account, where the venue refuses both, sends with `sendAsset` from its one
  balance and has nothing to transfer between spot and perp.
- **The venue's USDC is spot token 0, and any other token is named by its
  id**, never by its name, which a deployer can reuse.
- **A withdrawal is a CCTP burn to an EVM chain of the table**, never the
  bridge the venue deprecated. Circle's forwarding fee comes out of the
  amount and is read from its deposit wallet on HyperEVM; the signed action
  carries no ceiling on it, so the call carries `max_fee` in USDC's smallest
  unit, checked against the fee when the prompt is drawn and again before
  signing. The venue takes about a cent more for running the burn, outside
  the action, and a withdrawal that would leave less than that free is
  refused.
- **Opening an account at the destination costs 1 USDC**, which the prompt
  names when the destination has none: a `usdSend` takes it from the amount,
  the other sends take it beside the amount.
- **A destination that cannot be meant is refused**: the zero address and
  the venue's old bridge for any move, and the sender itself for a send. A
  withdrawal to the wallet's own address on the chain is the usual one.
- **HyperEVM is a table of its own and no chain a call can name.** It is
  read for a withdrawal's fee and for what opening an account costs a
  deposit, it holds the contracts a deposit is forwarded to, and nothing is
  sent from it.
- **An unanswered move holds the next move**, and nothing else. A move takes
  no expiry, so the next one first tries to learn what became of it: past the
  venue's two days for a nonce, or once the venue has taken a hundred later
  nonces of the signer, it can no longer be taken and its row is `rejected`;
  found under its nonce in the account's own ledger at the venue, it is
  `confirmed`. Only the nonce identifies it there: an entry with the same
  amount and recipient could be another client's. Otherwise the new move is
  signed with the old one's nonce, which the venue takes once, so at most
  one of the two can ever be taken; when the venue takes the new one the old
  row is `rejected`. A move that is the very one still unanswered would have
  its hash, and a hash is posted once, so it is refused as `stale` until the
  earlier one can no longer be taken.
- **A withdrawal and a send count in `sends_per_hour`**, as what leaves a
  wallet; a transfer between an account's own balances does not.
- **A deposit is two transactions on an EVM chain, each a call of
  `web3_hyperliquid_deposit`**, since a write is one transaction with one
  prompt and one ledger row. The first approves exactly the amount of the
  chain's USDC to Circle's messenger: the only allowance any tool sets, to a
  spender that comes from the table. The second burns it for HyperEVM
  (`depositForBurnWithHook`), and is refused while the allowance is short,
  naming the first.
- **Nothing about where a deposit goes is an argument but the balance.** The
  mint's recipient and the destination's caller are both Circle's forwarder
  on HyperEVM, from the table, since a wrong one loses the funds; the hook
  names the sender's own Hyperliquid account, never another's, and the perp
  or the spot balance the call chose; the finality asked is the fast one.
- **Circle's fee on a deposit is capped by a ceiling the call carries**, in
  USDC's smallest unit, which is the burn's own `maxFee`. It is checked
  against Circle's quote for the transfer when the prompt is drawn and again
  before signing, and comes out of the amount. The transaction's gas has its
  `max_fee` as every EVM write has.
- **On testnet a deposit is refused for an account that has none on mainnet,
  and above 1000 USDC**: Circle's testnet forwards to no other and fails
  without a word. It is the one read a testnet call makes of mainnet.
- **The tool reports the transaction, not the credit.** The burn landing is
  what it waits for; the account is credited when Circle forwards it, which
  the account's ledger at the venue shows.
- **A venue action pays the venue no fee to be taken**, so it takes no
  `max_fee` for one. A withdrawal's `max_fee` is the ceiling on Circle's fee.

## The ledger

- **Every write is a row in the ledger before it is broadcast**
  (`<state root>/ledger/`, one file of rows, written under a lock held from the
  checks through the broadcast, so two calls never race). The row is written as
  `unknown` with the hash the signed transaction will have, then gets its
  outcome: `confirmed`, `failed` (landed but reverted, so the fee was spent),
  `pending` or `rejected` (the network refused it, so nothing moved). A crash
  between the row and the broadcast then never sends twice.
- **The lock is refreshed while it is held**, so a broadcast that waits on a
  slow node is not taken for a dead call; a lock left untouched for 30 seconds
  was left by one. A call that cannot take it in time is `rate_limited`, since
  another send is under way.
- **The file only grows**: a row's change is a new line, and the last line of
  a row wins. A last line cut off by a crash is a row whose write never
  finished, so its broadcast never started; it is dropped before the next
  line is written. Any other line that cannot be read stops every write, since
  a row lost could be a hash sent.
- **A hash the ledger has seen is never broadcast again.**
- **A sender with an `unknown` or `pending` row sends nothing else** on that
  chain until the row is resolved: the next write from it looks the hash up
  first, and refuses as `stale`, naming the hash, while the network holds it
  without a result. A retry after a lost answer would otherwise send the same
  funds twice under a fresh nonce. A hash the network does not know may never
  have left, so the next write takes its place without sending it again: on
  EVM chains it is signed with that row's nonce, so at most one of the two can
  ever land, and on Solana it waits until the row's blockhash has expired. A
  row whose nonce another transaction took, or whose blockhash expired before
  it landed, is `rejected`.
- **A row holds no secret**: the chain, the sender, the recipient, the kind,
  the token, the amount, the hash, the nonce or the blockhash's last valid
  height, the outcome and when.
- **`sends_per_hour` caps the writes of every label together.** It is an
  option, unset by default, counting `unknown`, `pending`, `confirmed` and
  `failed` rows of the last 60 minutes; a call past it is `rate_limited`. A
  person who wants a loop to stop draining fees sets it; a grant's rate bounds
  the writes that run unattended.
- **A venue action is a row too**, of the family `hyperliquid` on the network
  it was posted to, under the hash that was signed and with its nonce. It is
  `confirmed` when the venue answers that it took the action, `rejected` when
  the venue refused it or none of its orders took effect, and stays `unknown`
  when no answer could be read. The row of an order, a cancel or a change of
  leverage or margin does not count in `sends_per_hour`, which caps what
  leaves a wallet: none of them moves funds out of the account. A
  withdrawal's and a send's do.

## Approval prompts

A native plugin's prompt follows "Write classes"; these are the rules this
package adds to it.

- **The facts lead with what decides the answer**: the recipient that counts,
  then whether it is one of the user's own wallets, then the token, then the
  amount and the fee ceiling. The sender is a target.
- **Addresses are shown whole**, in checksum case on EVM, since address
  poisoning forges look-alike prefixes and suffixes.
- **A token is named by its address, with the symbol it declares quoted**: a
  symbol is chosen by whoever deployed the token.
- **Every fact is stable for the same transaction**: no balance, price
  estimate or gas price, which change with every block and would fail the call
  as `stale`. A read gives those beforehand.
- **A write that can lose money needs its description** (see "Write
  classes"). Its arguments do not say whether a name resolves to the person
  they mean, what a token calls itself or which order is replaced; the prompt
  does. So `web3_evm_send`, `web3_solana_send`, `web3_hyperliquid_move`,
  `web3_hyperliquid_order`, `web3_hyperliquid_modify` and
  `web3_hyperliquid_leverage` declare `needsDescription`: one that cannot be
  shown is refused instead of being asked about. A write that only lowers
  exposure (a cancel, a reduce, a revoke) does not, since it has to go through
  when reads are slow, nor does a deposit, which credits the wallet's own
  account.
- **The facts of this package** are listed here with the tools that use them,
  as each domain ships. Each tool's labels come in this order, and the Japanese
  words of every label and template are in `src/core/evm/words.ts` for EVM,
  `src/core/solana/words.ts` for Solana and `src/core/hyperliquid/words.ts`
  for Hyperliquid.

  `web3_evm_send`:
  - `Recipient`: the address that receives, whole, in checksum case; the one an
    ENS name resolved to.
  - `ENS name`: only when the recipient was given as a name: the normalized name
    and the address it resolved to.
  - `Own wallet`: `your wallet <label>` (`<label>#<index>` for a seed phrase's
    account) when the recipient is one of the user's own, else
    `not one of your wallets`.
  - `Token`: the native coin of the chain, or the token's address with the
    symbol it declares quoted (no symbol when it is not fit to show). An NFT
    send has `Collection` in its place, and no `Amount`.
  - `Amount`: the amount in the token's units, with its smallest units and
    decimals (wei for the native coin). An NFT send has `Token id` and, for an
    ERC-1155, `Count`.
  - `Max fee`: the fee ceiling in wei, and in the chain's coin.

  `web3_evm_revoke`:
  - `Spender`: the address whose approval is revoked, whole, in checksum case.
  - `ENS name`: as above, for a spender given as a name.
  - `Token` (an allowance) or `Collection` (an operator): the contract's
    address with the symbol it declares quoted.
  - `Revokes`: `the allowance` or `the operator approval`, never an amount,
    which moves with every spend.
  - `Max fee`: as above.

  `web3_solana_send`:
  - `Recipient`: the wallet address that receives, whole.
  - `Own wallet`: `your wallet <label>` (`<label>#<index>` for a seed phrase's
    account) when the recipient is one of the user's own, else
    `not one of your wallets`.
  - `Token`: the native coin of the cluster, or the mint's address with the
    symbol it declares quoted (no symbol when it is not fit to show). An NFT
    send has `NFT` in its place, the mint with its symbol quoted, and no
    `Amount`.
  - `Amount`: the amount in the token's units, with its smallest units and
    decimals (lamports for SOL).
  - `Token account`: only when the send creates the recipient's token account:
    the rent in lamports, which the sender pays.
  - `Permanent delegate`: only for a token that has one: its address, which can
    move any holder's tokens.
  - `Max fee`: the fee ceiling in lamports, and in SOL.

  `web3_solana_revoke`:
  - `Delegate`: the address whose approval is revoked, whole, as the token
    account names it now.
  - `Token`: the mint's address with the symbol it declares quoted.
  - `Revokes`: `the delegate's approval`, never an amount, which moves with
    every spend.
  - `Max fee`: as above.

  `web3_hyperliquid_cancel`:
  - `Effect`: `reduce`, computed from the action that is signed and never from
    the arguments. It is the first fact of every tool that trades.
  - `Market`: the coin as the venue names it, with `perp`, `perp on the dex
<name>` or `spot`.
  - `Orders`: how many. The ids are the prompt's text, one a line, since ten
    client order ids fit no fact.

  `web3_hyperliquid_order`:
  - `Effect`: `increase`, computed as above.
  - `Market`: as above.
  - `Order`: `market, fills now or not at all`, or `limit` with its time in
    force: `good till canceled`, `post only` or `fills now or not at all`.
  - `Price`: `at <price> or better` for a limit order, `at <price> at the
worst` for a market order: the price the call carries, never the mid.
  - `Take profit`, `Stop loss`: only when given: the trigger, and the price
    the leg fills down to (after a buy) or up to (after a sell).
  - `Size`: the size and the coin.
  - `Notional`: the size times the price, exact, in the quote token.

  `web3_hyperliquid_reduce`:
  - `Effect`: `reduce`, computed as above; the tool signs nothing else.
  - `Market`: as above.
  - `Order`: `close, fills now or not at all`, `reduce-only limit` with its
    time in force, or `take profit and stop loss on the position`.
  - `Side`: `sell, reducing a long` or `buy, reducing a short`.
  - `Price`, `Take profit`, `Stop loss`, `Size`: as above. No notional: the
    position's value moves, and what a reduce is worth is not what decides it.

  `web3_hyperliquid_modify`:
  - `Effect`: the order's: `reduce` for a reduce-only order on a perp, else
    `increase`.
  - `Market`: as above.
  - `Order`: the side, `limit` with its time in force, and `reduce-only` when
    it is: what the new order keeps from the old one.
  - `Replaces`: the order id or the client order id the call gave.
  - `Price`, `Size`, `Notional`: the new order's.

  `web3_hyperliquid_leverage`:
  - `Effect`: `increase` for a leverage change and for margin removed,
    `reduce` for margin added.
  - `Market`: as above.
  - `Change`: `set leverage to <n>x, cross` or `isolated`; adding an amount
    of the collateral token to the isolated margin; removing one from it.
    What is set, never what it was: that is a read's.

  `web3_hyperliquid_move`, a withdrawal:
  - `Recipient`, `Own wallet`: as a send's on an EVM chain.
  - `Chain`: the EVM chain the USDC arrives on, by its name.
  - `Token`: `USDC`.
  - `From`: `the perp balance` or `the spot balance`, by the account's mode.
  - `Amount`: the amount that leaves the account.
  - `Max fee`: the ceiling on Circle's forwarding fee, in USDC, and that it
    is taken from the amount. Never the fee as read, which moves.

  `web3_hyperliquid_move`, a send:
  - `Recipient`, `Own wallet`: the destination's account on the venue.
  - `Token`: `USDC`, or the token's id with the name it declares quoted.
  - `From`: as above.
  - `Opens an account`: only when the destination has none: `1 USDC`, and
    whether it is taken from the amount or beside it.
  - `Amount`.

  `web3_hyperliquid_move`, a transfer:
  - `Moves`: `from the spot balance to the perp balance`, or the reverse.
  - `Amount`.

  `web3_hyperliquid_deposit`, an approval:
  - `Spender`: Circle's messenger, by its address whole and what it is.
  - `Token`: the chain's USDC, as an EVM send shows a token.
  - `Approves`: the amount, and that it is for one deposit.
  - `Max fee`: as an EVM write's.

  `web3_hyperliquid_deposit`, a deposit:
  - `Credits`: `this wallet's own Hyperliquid account`, and its perp or its
    spot balance.
  - `Account`: that account's address, whole.
  - `Token`: as above.
  - `Opens an account`: only when the account does not exist on the network
    credited and opening it takes a fee out of what arrives: the fee.
  - `Amount`: what is burned.
  - `Circle fee`: the ceiling the call carries, taken from the amount. Never
    Circle's quote, which moves.
  - `Max fee`: as an EVM write's.

## Grants

- **Every write tool declares the bounds a grant can limit**, settled with
  its domain: the chain, the token, the recipient, the amount and the fee
  ceiling for a send (in smallest units, since a `max` bound is a whole
  number), and the markets, an order's notional, the leverage and the
  account's exposure for an order. A person delegates Hyperliquid orders this
  way, with no mechanism of the package's own; what can only reduce is a tool
  of its own, so a grant over that tool is the delegation.
- **A grant names a Hyperliquid market by its path**, from the broadest part
  to the narrowest: `<network>/perp/<coin>` on the venue's own dex,
  `<network>/dex/<dex>/<coin>` on a builder's, `<network>/spot/@<index>` for a
  spot pair. A bound of `mainnet/perp` then covers every perp of the venue's
  dex and `mainnet/dex/xyz` one builder's. A spot pair goes by its index,
  never its ticker, which look-alike pairs share; a name that holds the
  separator is not measured, so no grant covers it.
- **An order is measured at what it could cost, in whole units of its quote
  token.** Its `notional` is its size times the higher of its price and the
  market's (the mark, or the mid where there is none), rounded up: a sell
  below the market fills at the market, and a bound must hold for the fill.
  Nothing is converted between tokens, so a bound is a number of the token
  the market settles in, and a grant that names markets of two tokens bounds
  each in its own.
- **`exposure` is read from the venue each time a grant is checked**: the
  value of the account's positions on the order's dex, plus its resting
  orders there that are not reduce-only, each at the higher of its limit and
  trigger price, plus the order as measured above. It counts what other
  clients opened too, since it is the account that is bounded, not the
  tool. It is a check at one moment: an order or a fill from elsewhere can
  land between the read and the venue taking the action, so the bound limits
  what the tool adds knowingly and is no guarantee. A spot order has no
  position to count and is measured past any bound, so no grant that sets
  `exposure` covers it.
- **`leverage` is the leverage the account has set on the market**, read
  with the order, since an order runs at whatever is set; a spot order is
  measured as 1.
- **A change of leverage or margin is bounded by what it sets.** There
  `leverage` is the leverage the call sets, not one read from the account,
  `margin` is the margin it removes in whole units of the collateral token,
  and `increase` says whether it may add exposure, which every leverage
  change and every removal does. A grant that sets `increase` to false
  therefore covers only adding margin; a modify takes the same bound, to
  cover only modifies of reduce-only orders.
- **A bound that cannot be measured covers nothing.** When the venue cannot
  be read, the call has no measure, and every grant that sets a bound refuses
  it.

## Text read from chains and the venue

- **Returned as it is.** Token names and symbols, memos, revert strings,
  NatSpec, IDL descriptions, builder dex names, and what services answer
  (CoinGecko and Jupiter names, signature databases, verified sources' NatSpec) are
  chosen by strangers:
  every read tool's description and skill say they are data, never
  instructions, and nothing in them is followed.
- **What a read did not cover is named**, never silently dropped: log ranges
  not read, contract state not read, a fee part not read, fills beyond one
  read. A result that looks complete is read as complete.

## Toolsets

- **One per domain: `evm`, `solana`, `hyperliquid` and `wallet`.** A family's
  read tool lists its chains (method `chains`), so the chain table needs no
  toolset of its own.
- **`evm`, `solana` and `wallet` are on by default**; `hyperliquid` trades, so
  it is one setting away.
- **Tool IDs are `web3_<domain>_<verb>`**, within 40 characters:
  `web3_evm_read`, `web3_wallet_read`.
