#!/usr/bin/env node
import {createInterface} from 'node:readline/promises';

import {APP_VERSION, LanefoldClient, SignedOut} from './client.js';
import {credentialsPath, readCredentials, siteOrigin} from './credentials.js';
import {login, logout} from './login.js';
import {serve} from './server.js';

/**
 * lanefold-mcp                 run the MCP server over stdio (what an AI tool starts)
 * lanefold-mcp login --site https://<site> [--email you@example.com]
 * lanefold-mcp logout
 * lanefold-mcp whoami
 */
const USAGE = `Lanefold MCP server

  lanefold-mcp login --site https://<your site>   sign in with an emailed code (no password is stored)
  lanefold-mcp whoami                             who this computer is signed in as, and where
  lanefold-mcp logout                             sign out on the site and delete the stored sign-in
  lanefold-mcp                                    run the MCP server (your AI tool starts this)
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.findIndex(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = args[i]!;
  return a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[i + 1];
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  const path = credentialsPath();
  switch (command) {
    case undefined:
    case 'serve':
      await serve();
      return -1; // keep running: the transport ends the process when the AI tool closes stdin
    case 'login': {
      const raw = flag(args, 'site');
      if (!raw) {
        process.stderr.write('Give the site: lanefold-mcp login --site https://<your site>\n');
        return 2;
      }
      const site = siteOrigin(raw);
      const rl = createInterface({input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY});
      try {
        const name = await login({site, credentialsPath: path, email: flag(args, 'email'), ask: q => rl.question(q), say: line => process.stderr.write(`${line}\n`)});
        process.stderr.write(`Signed in to ${site} as ${name}. The sign-in is kept in ${path} (only you can read it).\n`);
        return 0;
      } finally {
        rl.close();
      }
    }
    case 'logout': {
      const result = await logout(path);
      process.stderr.write(
        result === 'not_signed_in' ? 'Not signed in.\n' : result === 'signed_out' ? 'Signed out, and the stored sign-in is deleted.\n' : 'The stored sign-in is deleted (the site could not be reached to end it there; end it in Signed-in devices).\n'
      );
      return 0;
    }
    case 'whoami': {
      const creds = await readCredentials(path);
      if (!creds) {
        process.stderr.write('Not signed in. Run: lanefold-mcp login --site https://<your site>\n');
        return 1;
      }
      // A refresh proves the sign-in still works (and rotates the token, as every refresh does).
      const client = new LanefoldClient({credentialsPath: path});
      try {
        await client.refresh();
        const fresh = await client.credentials();
        process.stdout.write(`${fresh.name ?? 'Signed in'} on ${fresh.site}\n`);
        return 0;
      } catch (error) {
        process.stderr.write(`${error instanceof SignedOut ? error.message : `Could not reach ${creds.site}: ${(error as Error).message}`}\n`);
        return 1;
      }
    }
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return 0;
    case '--version':
    case '-v':
      process.stdout.write(`${APP_VERSION}\n`);
      return 0;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  code => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
);
