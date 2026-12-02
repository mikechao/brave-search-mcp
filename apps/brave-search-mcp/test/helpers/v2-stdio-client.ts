import type { StdioServerParameters } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export async function connectStdio(
  parameters: StdioServerParameters | StdioClientTransport,
): Promise<Client> {
  const client = new Client(
    { name: 'brave-search-integration', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport =
    parameters instanceof StdioClientTransport ? parameters : new StdioClientTransport(parameters);
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await transport.close().catch(() => {});
    throw error;
  }
}
