// Just enough of the VS Code API for the copilot's tools to run in a test.
const root = { fsPath: "/tmp/petri-policy", path: "/tmp/petri-policy", toString: () => "file:///tmp/petri-policy" };
export const Uri = { joinPath: (_u: unknown, ...p: string[]) => ({ fsPath: `/tmp/petri-policy/${p.join("/")}`, path: `/tmp/petri-policy/${p.join("/")}` }), file: (p: string) => ({ fsPath: p, path: p }) };
export const workspace = { workspaceFolders: [{ uri: root }], fs: { readFile: async () => new Uint8Array(), writeFile: async () => undefined, delete: async () => undefined }, findFiles: async () => [], asRelativePath: (u: { path: string }) => u.path, getConfiguration: () => ({ get: () => undefined }) };
export const window = { showInputBox: async () => "key_from_user", showWarningMessage: async () => undefined, showInformationMessage: async () => undefined };
export const commands = { executeCommand: async () => undefined };
export class EventEmitter { event = () => ({ dispose() {} }); fire() {} dispose() {} }
export const languages = {};
export default { Uri, workspace, window, commands, EventEmitter, languages };
