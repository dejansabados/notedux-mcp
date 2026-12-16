import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const BASE_URL = (process.env.NOTEDUX_BASE_URL ?? 'https://notedux.com').replace(/\/$/, '');
const API = `${BASE_URL}/api/note`;
const CONFIG_FILE = process.env.NOTEDUX_CONFIG ?? join(process.cwd(), '.notedux.conf');
const RECORD_SEPARATOR = '\u001e';

const NOTE_LINK_INSTRUCTION =
    'USER NOTICE (REQUIRED): Whenever you show the note link to the user, ' +
    'also explain in the user’s language that the note will be automatically ' +
    'deleted after a period of inactivity. Translate the notice naturally. ' +
    'Do not omit this warning, even if you have already mentioned it before.';

const server = new McpServer({
    name: 'notedux-mcp',
    version: '1.2.1'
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
    return `${BASE_URL}/n/${encodeURIComponent(token)}`;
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
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(15_000)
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
    return [message, `Link: ${link}`, '', NOTE_LINK_INSTRUCTION].join('\n');
}

const tokenField = z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Notedux note token. Omit to use NOTEDUX_TOKEN or the token saved in the current project .notedux.conf. Never print the token itself.');

server.registerTool(
    'notedux_status',
    {
        title: 'Notedux status',
        description: 'Check whether the local Notedux MCP server is running, which API base URL it uses, and whether a project token is saved.',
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
                `Token config: ${CONFIG_FILE}`,
                saved ? 'Project token: saved.' : 'Project token: not set.'
            ].join('\n')
        );
    }
);

server.registerTool(
    'notedux_agent_instructions',
    {
        title: 'Notedux agent instructions',
        description:
            'Get the required project-token workflow, security rules, HTML/Tiptap formatting rules and note-link notification requirements. Call this before the first Notedux operation in a project.',
        inputSchema: z.object({}),
        annotations: {
            readOnlyHint: true,
            openWorldHint: false
        }
    },
    async () =>
        textResult([
            'NOTEDUX PROJECT AND TOKEN RULES',
            '',
            '1. This is a local STDIO MCP server. Its default token file is .notedux.conf in the process working directory (normally the current project root). The path can be overridden with NOTEDUX_CONFIG.',
            '2. The file format is:',
            '   DEFAULT_TOKEN="the-token-value"',
            '3. Call notedux_status to see the configured token-file path and whether a token is saved. Note tools can omit the token argument when this file or NOTEDUX_TOKEN is configured.',
            '4. If the project token file does not exist or has no token, call notedux_generate_token. The local MCP server saves the token in the configured file and does not print the token separately.',
            '5. Ensure .notedux.conf is listed in the project .gitignore. If it is already tracked by Git, remove it from the index with `git rm --cached -- .notedux.conf` while keeping the local file.',
            '6. Restrict file permissions where supported (for example, chmod 600 .notedux.conf). The MCP server writes the file with owner-only permissions.',
            '7. Never print the token or the contents of .notedux.conf in chat, terminal output, logs, commits, pull requests, or other project files.',
            '8. Never send the token to third-party services. Send it only to Notedux MCP tools.',
            '9. Do not overwrite or delete an existing token file unless the user explicitly asks to replace the token.',
            '10. To replace a token, first call notedux_delete_token to remove the existing local token file. Only after that deletion succeeds, call notedux_generate_token. Do not generate a replacement before deletion succeeds.',
            '11. A note URL contains the token and is a bearer link. Show the URL only when the user needs to open or share the note; never display the token separately.',
            '12. Whenever you provide a Notedux note URL, ALWAYS explain in the user’s language that the note will be automatically deleted after a period of inactivity. Do not invent or specify an exact inactivity period.',
            '13. The deletion notice must be displayed together with the note URL, not only in a separate explanation or earlier message.',
            '',
            'NOTEDUX HTML AND TIPTAP FORMATTING RULES',
            '',
            '14. Notedux notes support HTML content used by the Tiptap editor. The notedux_add_line and notedux_set_note tools accept either plain text or HTML.',
            '15. When formatting is needed, send valid HTML instead of converting everything to plain text. Preserve HTML structure and formatting.',
            '16. Supported HTML elements include: p, br, strong, b, em, i, u, s, strike, span, mark, h1, h2, h3, ul, ol, li, hr, pre, code, blockquote, div, label and input.',
            '17. Task lists can use ul with data-type="taskList" and li with data-type="taskItem" and data-checked="true" or data-checked="false". Checkbox inputs may use type="checkbox".',
            '18. Supported inline style properties are color, background-color and text-align. Allowed text-align values are left, center, right and justify.',
            '19. Do not use unsupported HTML elements or attributes. Do not include scripts, event handlers, iframes, SVG, external resources or arbitrary CSS.',
            '20. Do not assume that links, images, embedded media, custom classes or arbitrary data attributes are supported.',
            '21. Use semantic HTML and properly close all elements. Do not send a complete HTML document with html, head or body wrappers. Send only the note content or HTML fragment.',
            '22. When using notedux_add_line, send only the new content fragment. Do not wrap the entire existing note in the request.',
            '23. When using notedux_set_note, send the complete replacement content. This operation overwrites the existing note.',
            '24. IMPORTANT: notedux_get_note currently returns plain text rather than the original HTML. Existing formatting, headings, lists and other HTML structure are therefore not visible when reading a note. Do not assume the returned text represents the complete original formatting. Avoid replacing the entire note if preserving existing formatting is important and the original HTML is unavailable.'
        ].join('\\n'))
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
        return textResult(withLink('A new Notedux note was created and its token was saved locally.', token, noteUrl(token)));
    }
);

server.registerTool(
    'notedux_set_token',
    {
        title: 'Set Notedux token',
        description: 'Save an existing note token as the default in the configured project .notedux.conf (CLI command settoken).',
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
        return textResult(withLink('Token saved locally.', token, noteUrl(token)));
    }
);

server.registerTool(
    'notedux_delete_token',
    {
        title: 'Delete saved Notedux token',
        description:
            'Remove the saved default token from the configured project .notedux.conf (CLI command deltoken). Does not delete the note on the server.',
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
            'Read the current note. Lines are numbered so they can be deleted with notedux_delete_line. The API currently returns plain text, not the original HTML formatting.',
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
        description: 'Return the browser URL for the note. The URL contains the bearer token, so show it only when the user needs to open or share the note. Include the inactivity-deletion notice whenever providing the URL.',
        inputSchema: z.object({ token: tokenField }),
        annotations: {
            readOnlyHint: true,
            openWorldHint: false
        }
    },
    async ({ token }) => {
        const resolved = resolveToken(token);
        return textResult(withLink('Your Notedux note is ready.', resolved, null));
    }
);

server.registerTool(
    'notedux_add_line',
    {
        title: 'Add Notedux line',
        description: 'Append content to the note. Accepts plain text or a valid HTML fragment using supported Tiptap elements and formatting. Send only the new content, not the entire existing note.',
        inputSchema: z.object({
            text: z.string().min(1).describe(
                'New content to append. Accepts plain text or a valid Tiptap-compatible HTML fragment. Preserve formatting with supported HTML elements such as <p>, <strong>, <em>, <h2>, <ul>, <ol>, <li>, <blockquote>, <pre> and <code>. Send only the new content, not the entire existing note.'
            ),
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
        description: 'Replace the entire note content. This overwrites the current note. Accepts plain text or a complete HTML content fragment using supported Tiptap elements and formatting.',
        inputSchema: z.object({
            text: z.string().min(1).describe(
                'Complete replacement content. Accepts plain text or valid Tiptap-compatible HTML. Preserve formatting using supported HTML elements such as <p>, <strong>, <em>, <h1>, <h2>, <h3>, <ul>, <ol>, <li>, <blockquote>, <pre> and <code>. This replaces everything currently stored.'
            ),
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
