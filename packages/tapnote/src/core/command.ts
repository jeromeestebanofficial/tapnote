/**
 * How the developer runs tapnote, for the commands we suggest: `npx tapnote` when it was started
 * through npx, `tapnote` when it is installed or linked. Suggesting `npx tapnote` to someone using a
 * linked copy sends them to the npm registry, which fails while the package is unpublished.
 */
export const TAPNOTE = process.env.npm_command === 'exec' ? 'npx tapnote' : 'tapnote';

/** The command an agent should run for the MCP server. On Windows, agents start it through cmd. */
export const MCP_COMMAND = `${process.platform === 'win32' ? 'cmd /c ' : ''}${TAPNOTE} mcp`;
