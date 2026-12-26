import type {ToolNamespace, ToolProvider} from '@n8n-werk/core';
import type {Profile} from '@n8n-werk/protocol';

/** What a call to a tool the profile leaves out says. */
export const TOOL_NOT_ALLOWED_ERROR = 'This profile does not allow that tool.';

type ToolScope = Pick<Profile, 'mcpTools'> | null | undefined;

/** The tools a profile allows of a server; undefined when it lists none for it, so every tool is allowed. */
function allowedTools(
  profile: ToolScope,
  server: string,
): string[] | undefined {
  const lists = profile?.mcpTools;

  return lists && Object.hasOwn(lists, server) ? lists[server] : undefined;
}

/** Whether a profile's chats may see and call a tool of an MCP server. */
export function profileAllowsTool(
  profile: ToolScope,
  server: string,
  tool: string,
): boolean {
  return allowedTools(profile, server)?.includes(tool) ?? true;
}

/** A tool's name without the `mcp__<server>__` prefix transcripts write it with. */
const bareName = (tool: string) => /^mcp__.+?__(.+)$/.exec(tool)?.[1] ?? tool;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A server's namespace with only the tools the profile allows; the namespace itself when it lists none for it. */
function scopedNamespace(ns: ToolNamespace, profile: ToolScope): ToolNamespace {
  if (!allowedTools(profile, ns.name)) return ns;

  let source: ToolNamespace['tools'] | undefined;
  let kept: ToolNamespace['tools'] = {};

  // Read on each use: a server's tools change as it connects or re-lists.
  const tools = () => {
    if (source !== ns.tools) {
      source = ns.tools;
      kept = Object.fromEntries(
        Object.entries(source).filter(([name]) =>
          profileAllowsTool(profile, ns.name, name),
        ),
      );
    }

    return kept;
  };

  return {
    name: ns.name,
    get summary() {
      return ns.summary;
    },
    get instructions() {
      return ns.instructions;
    },
    get tools() {
      return tools();
    },
    ...(ns.exactNames !== undefined && {exactNames: ns.exactNames}),
    ...(ns.aliases && {aliases: ns.aliases}),
    ...(ns.toolAliases && {toolAliases: ns.toolAliases}),
    ...(ns.displayName && {displayName: ns.displayName}),
    ...(ns.ready && {ready: ns.ready}),
    ...(ns.refresh && {refresh: ns.refresh}),
    refusal(wanted) {
      const name = squash(bareName(ns.toolAliases?.[wanted] ?? wanted));
      const left = Object.keys(ns.tools).some(
        n => squash(n) === name && !profileAllowsTool(profile, ns.name, n),
      );

      return left ? TOOL_NOT_ALLOWED_ERROR : ns.refusal?.(wanted);
    },
  };
}

/**
 * A thread's MCP tools as the profile allows them: left-out tools are neither listed nor callable, and a call to one
 * is refused. The provider itself when the profile lists no tools.
 */
export function profileScopedTools(
  provider: ToolProvider,
  profile: ToolScope,
): ToolProvider {
  if (!profile?.mcpTools) return provider;

  const scoped = new WeakMap<ToolNamespace, ToolNamespace>();

  const scope = (ns: ToolNamespace): ToolNamespace => {
    let out = scoped.get(ns);

    if (!out) {
      out = scopedNamespace(ns, profile);
      scoped.set(ns, out);
    }

    return out;
  };

  const {deferred, liveDeferred} = provider;

  return {
    ...provider,
    ...(deferred && {deferred: deferred.map(scope)}),
    ...(liveDeferred && {liveDeferred: () => liveDeferred().map(scope)}),
  };
}
