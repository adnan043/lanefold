import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';

import {APP_VERSION, LanefoldClient} from './client.js';
import {credentialsPath} from './credentials.js';
import {registerTools} from './tools.js';

export type ServerOptions = {env?: NodeJS.ProcessEnv; fetch?: typeof fetch; credentialsPath?: string};

/** The MCP server: Lanefold's tools over one client signed in as this computer's person. */
export function createServer(o: ServerOptions = {}): McpServer {
  const env = o.env ?? process.env;
  const client = new LanefoldClient({credentialsPath: o.credentialsPath ?? credentialsPath(env), fetch: o.fetch});
  const server = new McpServer(
    {name: 'lanefold', version: APP_VERSION},
    {
      instructions:
        'Lanefold boards, lists and cards, as the signed-in person (only what they can see and change). ' +
        'Start with list_workspaces, then list_boards / get_board, or search_cards. Lists, labels, members and boards can be given by name; ' +
        'when a name matches nothing or several, the answer lists the choices. Ask before archive_card.',
    }
  );
  registerTools(server, client, env);
  return server;
}

/** `lanefold-mcp` (serve): MCP over stdin/stdout. Nothing else is ever written to stdout; notes go to stderr. */
export async function serve(o: ServerOptions = {}, transport: Transport = new StdioServerTransport()): Promise<void> {
  const server = createServer(o);
  await server.connect(transport);
}
