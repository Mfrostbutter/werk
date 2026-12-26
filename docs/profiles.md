# Profiles

A profile is a role a person works under. It decides what their ordinary chats get: instructions, skills, MCP servers, and which parts of the app they see. It is the same person and the same app; only the role changes.

A profile is not a bot. A bot is a separate worker with its own conversation. A profile shapes the person's own chats.

Behind the feature flag `profiles`. Off by default.

## Part 1: the profile itself (built)

**Shape.** `Profile = { id, name, instructions?, skills?, mcpServers?, labels?, project?, mode?, models?, defaultModel?, mcpTools? }`. The last five are Part 2. Stored in settings as `profiles[]` with `activeProfileId`. At most 50.

**What the active profile does to an ordinary chat.**

| Field          | Effect                                            | When absent          |
| -------------- | ------------------------------------------------- | -------------------- |
| `instructions` | Added to the chat's context under "Profile"       | Nothing added        |
| `skills`       | The only skills the chat may list and load        | Every skill          |
| `mcpServers`   | The only MCP servers the chat gets                | Every enabled server |
| `labels`       | Free-form tags mods can read, e.g. `inbox:orders` | No tags              |

**What it does not touch.** A bot's conversation keeps the servers the bot was given. Reviews and headless runs ignore the profile. Two built-in skills the app's own tools depend on are always allowed.

**Switching.** Changing the active profile, or editing it, rebuilds open sessions and tells mods.

**Mods.** `ctx.profile.active()` returns `{ id, name, labels, project? }` or null. `ctx.profile.onChange(fn)` runs on a switch or an edit. Read-only, no permission needed.

**Interface.** A Profiles tab in Settings to create, edit and delete. A switcher in the sidebar.

## Part 2: assigned roles (built)

Part 1 lets a person pick their own role. In a company the role is given to them. These changes close that gap.

### 2.1 Assigned and locked

A profile can be assigned rather than chosen.

- A managed file beside the settings file, `managed-profiles.json`, holds `{ profiles, assigned, switcher }`. It stands in for what a device-management tool or a sign-in group would deliver.

  ```json
  {
    "profiles": [
      {
        "id": "orders",
        "name": "Orders",
        "mode": "operator",
        "mcpServers": ["orders"],
        "project": {"id": "proj-1", "name": "Orders"}
      },
      {"id": "it", "name": "IT operations"}
    ],
    "assigned": "orders",
    "switcher": false
  }
  ```

- When the file is present its profiles are the only profiles. The Profiles tab shows them read-only, with one sentence saying they are assigned. Settings updates that try to change `profiles` or `activeProfileId` are refused with an error, and nothing else in that update is saved.
- `assigned` names the profile the person works under. It cannot be changed from inside the app.
- `switcher: true` shows the sidebar switcher anyway, and lets the person move between the managed profiles. They still cannot pick "no profile", add, edit or delete. This is a demo control, so one machine can show two roles. With it off, the sidebar shows the role's name and nothing to click.
- A managed file turns the feature on by itself. Switching the `profiles` flag off does not lift it.
- A file that is not valid JSON, has no profiles, or names an `assigned` id that no profile has is ignored, with a warning in the log. The app then behaves as if there were no file.
- The file is read at start and again each time the app re-reads its settings from disk, which it does whenever a window asks for settings. A change reaches open chats from their next message.
- The chat agent cannot change any of this. Its settings tool has no action for profiles and its requests carry no profile fields, so there is nothing for it to send; the settings store refuses the fields from any caller. When asked to show settings, the tool says the profile is assigned.

### 2.2 One n8n project per profile

A role maps to one project on the n8n side.

- New field `project?: { id, name }`. Both parts are needed. Set in the Profiles tab.
- Mods see it as `ctx.profile.active().project`. It is left out when the profile has none.
- Convention for message and approval mods: a message carries a project, and a person sees only messages for their profile's project. This replaces hand-written `inbox:<channel>` labels where a project is set. Labels still work for anything finer. The app passes the project along; a mod has to follow the convention.
- The profile's MCP server list should name the server whose credential belongs to that project, so tools and messages line up.

### 2.3 Operator mode

Someone who approves orders does not need a terminal.

- New field `mode?: 'builder' | 'operator'`. Absent means builder, which is today's app.
- It applies to the same chats a profile does: the person's own. Bots, reviews and headless runs are untouched.

**Enforced in the tools.** This is the part that counts; a hidden button with a live tool behind it is not a limit.

| An operator chat keeps               | An operator chat loses                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| MCP tools from the profile's servers | Shell: running, reading and stopping commands                                     |
| Tools that mods add                  | File tools: read, list, search, write, edit                                       |
| Asking the person a question         | Script mode                                                                       |
| Loading a skill the profile allows   | Subagents                                                                         |
| The profile's instructions           | Writing skills, memory, scratchpad                                                |
|                                      | Pages, code guides, the browser, comments                                         |
|                                      | The app's own tools: settings, MCP setup, threads, worktrees, bots, mod authoring |

Reading files went with writing them: an operator chat has no built-in file tools at all.

- Permission mode is fixed to "ask" for the chat, whatever the app or the thread is set to. Picking another mode changes what is stored and not how the chat runs.
- The model is told nothing about the computer. An operator chat's context holds today's date, the profile's instructions, what mods and skills add, and the tool list. It leaves out the working folder and its listing, git and branch state, the platform and sandbox lines, instruction files found in the folder, background jobs, and notes about files changing in the folder. Mods are told no branch and no folders for such a chat. This is done where the context is put together, not in the window. A chat started before the switch keeps what earlier turns already said.

**Where an operator's files come from.** An operator chat has no folder of its own to read. Shared drives and other network resources reach an operator through the MCP servers the profile assigns, and through nothing else.

**One place for chats.** Every thread still belongs to a workspace, because that is how the app stores them. An operator is not asked to pick one.

- A new chat starts in the app's existing Personal workspace, a plain folder the app makes on first use. No new storage was added.
- The window names no workspace, folder, branch or worktree for an operator, and has no workspace overview or board.
- If the open workspace does not run on this computer, a new chat starts in that workspace instead.

**The rail.** What each item on the left rail does in operator mode:

| Rail item                            | Operator mode                                  |
| ------------------------------------ | ---------------------------------------------- |
| Recent threads                       | Kept, renamed "Chats". The one home for chats. |
| Pages that mods add, e.g. an inbox   | Kept                                           |
| Settings                             | Kept, with fewer tabs (below)                  |
| Account                              | Kept                                           |
| Workspace tiles, whatever their icon | Hidden                                         |
| New workspace (+)                    | Hidden                                         |
| Bots                                 | Hidden                                         |
| Tasks                                | Hidden                                         |
| Memory                               | Hidden                                         |
| Scratchpad                           | Hidden                                         |
| Keep awake                           | Hidden                                         |

A hidden page that was open when the profile switched closes. The Chats list holds the person's recent chats from every workspace, without saying which.

**Hidden in the window.** These are hidden, not locked. The host does not refuse them.

- The terminal. The window gets no shell for the place in view, which is what the terminal tab, its palette command and its buttons check.
- The right panel's built-in tabs: files, changes, pull requests, agents, ports, scripts and schedules. Panels that mods add stay. The panel's button in the title bar shows only while a panel is open.
- The sidebar's workspace header with its Overview button and menu, the worktree and place menus, and the list of hidden places.
- The breadcrumb's workspace name: the title bar shows the chat's title alone.
- The folder and branch line under the composer, and the workspace and place pickers on the new-chat page.
- The "+" beside a chat's tab, split panes, and the new-tab page's terminal, browser and file choices.
- A file link clicked in a chat does nothing: there is no editor tab to open.
- Opening a file by name, and the palette's workspace, worktree, file, changes, terminal, import, bot, task, memory, scratchpad and MCP commands. The keyboard shortcuts for a new worktree, a new tab, a split and the workspace picker do nothing.
- Voice control, which acts on files, terminals and workspaces.
- The change and conflict counts in the title bar, and the Feedback button.
- Cost: the figure on each reply, the footer total and the sidebar's Usage row.
- The steps behind a finished reply: "Worked for 6s" is a plain line that does not open. The fork button under a reply is gone.
- The buttons that create a bot, in the sidebar, on the Bots page and in the mobile layout.
- The permission-mode and network pickers in the composer. The model picker follows the profile's model list (2.5): without a list it is hidden and chats run on the app's model.
- The Settings tabs for the agent, the terminal, MCP servers, mods, models, skills and feature flags.

Not hidden yet:

- The mobile layout still lists workspaces.
- The sidebar still lists bots that already exist. Only making one is hidden.
- Tool steps show while a reply is still being written. They fold into the plain line when it ends.
- A tab a mod opens, including one that shows a file, still opens.
- Skills are not checked for folder paths in their own text.
- After switching back to a builder profile, the Personal workspace an operator's chats made stays in the rail.

**Switching back.** Everything above reads the active profile each time it draws, and the host rebuilds open sessions on a switch. A builder profile gets the whole app back without a restart.

- What stays: chat, the inbox and any mod pages, appearance and notification settings, and the Profiles tab.
- Operator mode on a profile the person can switch away from is a convenience, not a limit. It becomes one when the profile is assigned (2.1).

### 2.4 Known limit: every call still runs as one identity

This is the main finding, and it is a server-side gap, not something a desktop app can close.

- A profile narrows what the person is offered. It does not change who the server thinks is calling. Every MCP call goes out under the one credential stored for that server.
- So two roles on two machines sharing a credential have the same real access. The profile is a front door, not a lock.
- For the role to be real, three things have to hold on the server: the call runs as the calling person, the person's sign-in groups map to roles, and roles map to projects.
- Until then, the honest setup is one credential per role, scoped to that role's project, named in the profile's server list. 2.2 is built around that.
- The app shows this plainly. The Profiles tab says: "A profile limits what you are offered in the app. What you can actually reach is enforced by the credential each MCP server uses."

### 2.5 Models per profile

A role can be held to the models picked for it, at the cost picked for it.

- New field `models?: { modelId, effort?, contextLimit?, fast? }[]`, the same shape as a favorite model. At most 50.
- New field `defaultModel?`: the `modelId` a new chat starts on. It must be one of `models`, or the profile is refused.
- It applies to the same chats a profile does. Bots, reviews and headless runs are untouched.
- A `modelId` is the id the composer's picker uses, `<credential>/<model>`. Any model a connected credential offers counts, not only those saved in Settings.

| Field          | Effect                                                           | When absent                        |
| -------------- | ---------------------------------------------------------------- | ---------------------------------- |
| `models`       | The only models the chat may run on                              | Any model                          |
| `effort`       | The reasoning effort every turn on that model uses               | The model's own setting in the app |
| `contextLimit` | The context limit every turn on that model uses                  | The model's own setting in the app |
| `fast`         | Whether turns on that model use fast mode                        | The model's own setting in the app |
| `defaultModel` | The listed model a chat falls to when its own is not on the list | The first listed model             |

**Enforced in the host.** The model for a turn is worked out by the host each time, not taken from the window.

- A chat whose stored model is on the list runs on it, with that entry's effort, context limit and speed. The chat's own effort and context limit are ignored while the profile holds it.
- A chat whose stored model is not on the list runs on `defaultModel`, else the first entry. What is stored is left alone, so the chat is back on its own model if the profile stops applying.
- A new chat's first message runs on the model new chats start on in the app if the profile lists it. Otherwise it runs on `defaultModel`, else the first entry.
- Subagents and the chat's side tasks run on the chat's held model. The per-chat subagent model is ignored and the model-choosing tool for subagents is refused.
- Asking to change a chat's model, or the model new chats start on, to one off the list is refused with "This profile does not allow that model. Pick one of the models it lists." Nothing is changed.
- An entry whose model the app does not offer is skipped. If none of the entries is offered, the chat runs on the app's default model and the host logs one warning naming the profile. Nothing is refused in that case, so the person is not locked out by a list that fits another machine.

**In the window.**

- The composer's model picker lists only the profile's models, by name. Effort, context limit and speed are not shown. With one model, or none offered, there is no picker.
- The command palette's "Change model" lists the same models. Its effort and subagent commands are gone.
- In operator mode the Models tab of Settings stays hidden.
- The Profiles tab lists an assigned profile's models read-only. For a profile the person owns, the form has a list: pick a model the app offers, set its effort and context limit, mark one as the default.

Known limits:

- An entry without `effort` or `contextLimit` follows the model's own setting in the app, which a builder can still change in Settings. Set both in the entry to fix them.
- The form has no control for `fast`. A managed file can set it.
- A profile lists models by the id of the credential on that machine. A managed file written for one machine does not match another machine's credentials unless the ids match.

### 2.6 Tools per server

A server list is all or nothing: a role either gets a server or does not. Many servers offer dozens of tools, including ones that write and delete, when a role needs two or three of them.

- New field `mcpTools?: { [server]: string[] }`. The key is an MCP server's name, the value the only tools of that server the profile's chats may see and call.
- A server with no key keeps every tool. An empty list allows none.
- At most 200 servers, and 500 tool names per server.
- It applies to the same chats a profile does. Bots, reviews and headless runs are untouched.
- It narrows a server the chat already gets. It does not add one: `mcpServers` still decides which servers those are.

```json
{
  "id": "sales",
  "name": "Sales",
  "mcpServers": ["crm"],
  "mcpTools": {"crm": ["search_records", "find_records"]}
}
```

**Enforced in the host**, in one place: the host hands a chat each server's tools already narrowed, so everything that reads them sees the same short list.

- Listing: a left-out tool is not named in the chat's tool catalog, is not found by a tool lookup by name, keyword or pattern, and is not handed to subagents or script mode.
- Calling: a call to a left-out tool does not reach the server. It is refused with "This profile does not allow that tool." Looking one up by its exact name gets the same answer.
- Names are matched exactly, as the server lists them.
- A tool the server adds later is left out until the list names it.

**In the window.** The Profiles tab has no control for it. Set it in the settings file or a managed file. Editing a profile in the tab keeps its tool lists as they were.

Known limits:

- Some servers have one generic tool that runs any of their other tools by name. A tool reached through it cannot be filtered, because the app sees only the generic tool being called. Leave such tools out of the list when strict scoping matters.
- A server's own instructions and tool descriptions are passed on as written, so they can still mention a tool the profile leaves out.
- Like the rest of a profile, this limits what the person is offered. The server's credential decides what can actually be reached (2.4).

## Tests

Each part ships with tests beside the code it changes: schema, settings store, tool composition, mod API, and the form helpers. Part 2 adds: managed file wins over settings, a malformed file ignored, refused updates, the settings tool having no way to send the same fields, operator mode's tool list and fixed policy, the operator context leaving the computer out, project passed to mods, a default model that must be listed, a chat held to the profile's models with their fixed effort and context limit, bots left alone, a refused change of model, a tool list that hides and refuses a server's other tools, and the pure helpers behind what the window hides and what the model picker lists. The window itself is not covered by tests.

## Out of scope

Sign-in, group sync, per-user credentials, and audit of who switched role. Those belong to the server.
