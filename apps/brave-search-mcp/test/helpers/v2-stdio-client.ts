import type { VersionNegotiationMode } from '@modelcontextprotocol/client';
import type { StdioServerParameters } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export async function connectStdio(
  parameters: StdioServerParameters | StdioClientTransport,
  mode: VersionNegotiationMode = { pin: '2026-07-28' },
): Promise<Client> {
  const client = new Client(
    { name: 'brave-search-integration', version: '1.0.0' },
    { versionNegotiation: { mode } },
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
