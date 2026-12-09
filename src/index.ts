import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const BASE_URL = (process.env.NOTEDUX_BASE_URL ?? 'https://notedux.com').replace(/\/$/, '');
const API = `${BASE_URL}/api/note`;
const CONFIG_FILE = process.env.NOTEDUX_CONFIG ?? join(homedir(), '.notedux.conf');
const RECORD_SEPARATOR = '\u001e';

const server = new McpServer({
    name: 'notedux-mcp',
    version: '1.1.0'
});

type NoteResponse = {
    ok: boolean;
    status: number;
    text: string;
    link: string | null;
};

type ToolResult = {
    isError?: boolean;
    content: Array<{ type: 'text'; text: string }>;
};

function noteUrl(token: string): string {
    return `${BASE_URL}/n/${token}`;
}

function readSavedToken(): string | undefined {
    if (!existsSync(CONFIG_FILE)) {
        return undefined;
    }

    const source = readFileSync(CONFIG_FILE, 'utf8');
    const match = source.match(/^DEFAULT_TOKEN="([^"]*)"/m);
    const token = match?.[1]?.trim();
    return token || undefined;
}

function resolveToken(token?: string): string {
    const resolved = token?.trim() || process.env.NOTEDUX_TOKEN?.trim() || readSavedToken();
    if (!resolved) {
        throw new Error(
            'No Notedux token. Pass token, set NOTEDUX_TOKEN, or call notedux_generate_token.'
        );
    }
    return resolved;
}

function saveToken(token: string): void {
    writeFileSync(CONFIG_FILE, `DEFAULT_TOKEN="${token}"\n`, { mode: 0o600 });
}

function textResult(text: string, isError = false): ToolResult {
    return {
        isError,
        content: [{ type: 'text', text }]
    };
}

function formatNote(raw: string): string {
    if (!raw) {
        return '(The note is empty.)';
    }

    const records = raw.split(RECORD_SEPARATOR);
    return records
        .map((record, index) => {
            const body = record.replace(/\r/g, '');
            const lines = body.length === 0 ? [''] : body.split('\n');
            return lines
                .map((line, lineIndex) => (lineIndex === 0 ? `#${index + 1}  ${line}` : `     ${line}`))
                .join('\n');
        })
        .join('\n');
}

async function callNote(action: string, fields: Record<string, string> = {}): Promise<NoteResponse> {
    const response = await fetch(`${API}/${action}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams(fields)
    });

    return {
        ok: response.ok,
        status: response.status,
        text: await response.text(),
        link: response.headers.get('x-note-link')
    };
}

function apiError(action: string, result: NoteResponse): ToolResult {
    const body = result.text.trim() || `HTTP ${result.status}`;
    return textResult(`Notedux ${action} failed: ${body}`, true);
}

function withLink(message: string, token: string, headerLink: string | null): string {
    const link = headerLink?.trim() || noteUrl(token);
    return `${message}\nLink: ${link}`;
}

const tokenField = z
    .string()
    .min(1)
    .optional()
    .describe('Note token. Omit to use NOTEDUX_TOKEN or the token saved in ~/.notedux.conf.');

server.registerTool(
    'notedux_status',
    {
        title: 'Notedux status',
        description: 'Check whether the Notedux MCP server is running and which API base URL it uses.',
        inputSchema: z.object({}),
        annotations: {
            readOnlyHint: true,
            openWorldHint: false
        }
    },
    async () => {
        const saved = readSavedToken();
        return textResult(
            [
                'Notedux MCP server is running.',
                `API: ${API}`,
                `Website: ${BASE_URL}/`,
                saved ? 'Default token: saved in config.' : 'Default token: not set.'
            ].join('\n')
        );
    }
);

server.registerTool(
    'notedux_generate_token',
    {
        title: 'Generate Notedux token',
        description:
            'Create a new Notedux note and save its token as the default (same as CLI command generate). Fails if a default token is already saved.',
        inputSchema: z.object({}),
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: true
        }
    },
    async () => {
        if (readSavedToken()) {
            return textResult('Default token is already set. Delete it with notedux_delete_token first.', true);
        }

        const result = await callNote('create');
        if (!result.ok) {
            return apiError('create', result);
        }

        let token = '';
        try {
            const parsed = JSON.parse(result.text) as { token?: string };
            token = parsed.token?.trim() ?? '';
        } catch {
            const match = result.text.match(/"token"\s*:\s*"([^"]*)"/);
            token = match?.[1]?.trim() ?? '';
        }

        if (!token) {
            return textResult(`Cannot generate token. Response: ${result.text}`, true);
        }

        saveToken(token);
        return textResult(`Token generated and saved.\nToken: ${token}\nLink: ${noteUrl(token)}`);
    }
);

server.registerTool(
    'notedux_set_token',
    {
        title: 'Set Notedux token',
        description: 'Save an existing note token as the default in ~/.notedux.conf (CLI command settoken).',
        inputSchema: z.object({
            token: z.string().min(1).describe('Existing Notedux note token to save as the default.')
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            openWorldHint: false
        }
    },
    async ({ token }) => {
        saveToken(token);
        return textResult(`Token saved.\nLink: ${noteUrl(token)}`);
    }
);

server.registerTool(
    'notedux_delete_token',
    {
        title: 'Delete saved Notedux token',
        description:
            'Remove the saved default token from ~/.notedux.conf (CLI command deltoken). Does not delete the note on the server.',
        inputSchema: z.object({}),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false
        }
    },
    async () => {
        if (!existsSync(CONFIG_FILE)) {
            return textResult('No saved token.');
        }
        unlinkSync(CONFIG_FILE);
        return textResult('Token deleted.');
    }
);

server.registerTool(
    'notedux_get_note',
    {
        title: 'Show Notedux note',
        description:
            'Read the current note (CLI command show). Lines are numbered so they can be deleted with notedux_delete_line.',
        inputSchema: z.object({ token: tokenField }),
        annotations: {
            readOnlyHint: true,
            openWorldHint: true
        }
    },
    async ({ token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('get', { token: resolved });
        if (!result.ok) {
            return apiError('get', result);
        }

        return textResult(`${formatNote(result.text)}\n\n${withLink('Note loaded.', resolved, result.link)}`);
    }
);

server.registerTool(
    'notedux_note_link',
    {
        title: 'Notedux note link',
        description: 'Return the browser URL for the note (CLI command open). Does not launch a browser.',
        inputSchema: z.object({ token: tokenField }),
        annotations: {
            readOnlyHint: true,
            openWorldHint: false
        }
    },
    async ({ token }) => {
        const resolved = resolveToken(token);
        return textResult(noteUrl(resolved));
    }
);

server.registerTool(
    'notedux_add_line',
    {
        title: 'Add Notedux line',
        description: 'Append a new line to the note (CLI command add).',
        inputSchema: z.object({
            text: z.string().min(1).describe('Text to append as a new line.'),
            token: tokenField
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: true
        }
    },
    async ({ text, token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('add', { token: resolved, text });
        if (!result.ok) {
            return apiError('add', result);
        }
        const message = result.text.trim() || 'Line added.';
        return textResult(withLink(message, resolved, result.link));
    }
);

server.registerTool(
    'notedux_set_note',
    {
        title: 'Replace Notedux note',
        description: 'Replace the entire note content (CLI command set). This overwrites the current note.',
        inputSchema: z.object({
            text: z.string().min(1).describe('New note content. Replaces everything currently stored.'),
            token: tokenField
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: true
        }
    },
    async ({ text, token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('set', { token: resolved, text });
        if (!result.ok) {
            return apiError('set', result);
        }
        const message = result.text.trim() || 'Note replaced.';
        return textResult(withLink(message, resolved, result.link));
    }
);

server.registerTool(
    'notedux_delete_all',
    {
        title: 'Delete Notedux note content',
        description: 'Delete all content of the note (CLI command delall). The token stays valid.',
        inputSchema: z.object({ token: tokenField }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: true
        }
    },
    async ({ token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('deleteall', { token: resolved });
        if (!result.ok) {
            return apiError('deleteall', result);
        }
        const message = result.text.trim() || 'Note content deleted.';
        return textResult(withLink(message, resolved, result.link));
    }
);

server.registerTool(
    'notedux_delete_last',
    {
        title: 'Delete last Notedux line',
        description: 'Delete the last line of the note (CLI command dellast).',
        inputSchema: z.object({ token: tokenField }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true
        }
    },
    async ({ token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('deletelast', { token: resolved });
        if (!result.ok) {
            return apiError('deletelast', result);
        }
        const message = result.text.trim() || 'Last line deleted.';
        return textResult(withLink(message, resolved, result.link));
    }
);

server.registerTool(
    'notedux_delete_line',
    {
        title: 'Delete Notedux line',
        description: 'Delete one line by its number from notedux_get_note (CLI command del). Line numbers start at 1.',
        inputSchema: z.object({
            line: z.number().int().positive().describe('1-based line number to delete.'),
            token: tokenField
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true
        }
    },
    async ({ line, token }) => {
        const resolved = resolveToken(token);
        const result = await callNote('deleten', { token: resolved, line: String(line) });
        if (!result.ok) {
            return apiError('deleten', result);
        }
        const message = result.text.trim() || `Line ${line} deleted.`;
        return textResult(withLink(message, resolved, result.link));
    }
);

serveStdio(() => server, {
    onerror: (error) => console.error('MCP error:', error)
});
