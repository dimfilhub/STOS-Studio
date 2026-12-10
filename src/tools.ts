/**
 * Tools from STOS-Toolkit (the separate Python project with graphic tools), started from VS Code:
 * "Select Toolkit folder..." and "Open sprite editor". The commands show up only once a Toolkit
 * folder is set ("stosStudio.toolkitFolder"); STOS Studio works fine without it.
 */
import * as vscode from 'vscode';
import * as os from 'os';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { checkToolkit, bankNameInLine, bankInfoCommand, readBankInfo, firstBankName, spriteArgumentAt, BankInfo, BankSprite, spriteEditorCommand, SPRITE_FILE, WORKBENCH_FILE, workbenchCommand, MANIFEST, toolkitBuildCommand, runToolkitCommand, buildOutcome } from './toolkit';
import { saveUserSetting, startFolder, UNTRUSTED } from './tasks';

const SECTION = 'stosStudio';
/** The context key the menus and the palette test (`when` clauses cannot read settings directly). */
const CONTEXT_KEY = 'stosStudio.toolkitConfigured';

function toolkitSetting(): string {
    return vscode.workspace.getConfiguration(SECTION).get<string>('toolkitFolder') ?? '';
}

/** Tell VS Code whether a usable Toolkit folder is set, so the commands appear or disappear. */
function updateContext(): void {
    let ok = false;
    try { checkToolkit(toolkitSetting()); ok = true; } catch { /* not set, or not a Toolkit */ }
    void vscode.commands.executeCommand('setContext', CONTEXT_KEY, ok);
}

/** "Select Toolkit folder...": pick the STOS-Toolkit folder and save it in "stosStudio.toolkitFolder". */
export async function selectToolkitFolder(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
        title: 'Select the STOS-Toolkit folder (the one with pyproject.toml and .venv)',
        openLabel: 'Use this Toolkit',
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        defaultUri: startFolder(toolkitSetting(), os.homedir()),
    });
    if (!picked || picked.length === 0) { return; }       // cancelled
    try {
        checkToolkit(picked[0].fsPath);                      // say what is wrong before saving
        await saveUserSetting('toolkitFolder', picked[0].fsPath, 'Toolkit folder');
    } catch (e) {
        void vscode.window.showErrorMessage((e as Error).message);
    }
}

/**
 * "Open sprite editor": starts the Toolkit's sprite editor in its own window. The file is the one
 * right-clicked in the Explorer, else the file open in the editor if it is a sprite bank; with
 * neither, the editor starts with a new bank.
 */
export async function openSpriteEditor(uri?: vscode.Uri): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showErrorMessage(UNTRUSTED); return; }
    let file = uri?.fsPath;
    if (!file) {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        const open = input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom ? input.uri.fsPath : undefined;
        if (open && SPRITE_FILE.test(open)) { file = open; }
    }
    let run;
    try {
        run = spriteEditorCommand(toolkitSetting(), file);
    } catch (e) {
        const choice = await vscode.window.showErrorMessage((e as Error).message, 'Select Toolkit folder...');
        if (choice) { await selectToolkitFolder(); }
        return;
    }
    const child = spawn(run.command, run.args, { cwd: run.cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr?.on('data', d => { errors = (errors + String(d)).slice(-600); });
    child.on('error', e => void vscode.window.showErrorMessage(`Cannot start the sprite editor: ${e.message}`));
    // a window that closes normally exits with 0; anything else is shown with the end of its error output
    child.on('exit', code => {
        if (code) { void vscode.window.showErrorMessage(`The sprite editor stopped with an error (${code}): ${errors.trim()}`); }
    });
}

/**
 * "Open sprite bank on this line": the cursor line of a .stos file names a bank (`load "BALLS.MBK",1`);
 * find that file in the project and open it in the sprite editor.
 */
export async function openBankFromLine(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }
    const name = bankNameInLine(editor.document.lineAt(editor.selection.active.line).text);
    if (!name) { void vscode.window.showInformationMessage('No .MBK or .SPR file name in quotes on this line.'); return; }
    const found = await findBankFile(name);
    if (!found) { void vscode.window.showErrorMessage(`${name} is not in this project (build the graphics first?)`); return; }
    await openSpriteEditor(found);
}

/** The project file with this name (case ignored). shortcut: .mbk/.spr in lower or upper case only, the first match. */
async function findBankFile(name: string): Promise<vscode.Uri | undefined> {
    const found = await vscode.workspace.findFiles('**/*.{mbk,spr,MBK,SPR}', '**/{node_modules,hatari,.git}/**');
    return found.find(u => path.basename(u.fsPath).toLowerCase() === name.toLowerCase());
}

// ---- sprite hints: hover and suggestions for the image number of SPRITE n,x,y,p ----

const bankCache = new Map<string, { stamp: number; info: BankInfo }>();

/** The sprites of the bank the program loads, from the Toolkit (cached until the bank file changes). */
async function bankOfProgram(document: vscode.TextDocument): Promise<BankInfo | undefined> {
    if (!vscode.workspace.isTrusted) { return undefined; }
    const name = firstBankName(Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i).text));
    const uri = name ? await findBankFile(name) : undefined;
    if (!uri) { return undefined; }
    const stamp = fs.statSync(uri.fsPath).mtimeMs;
    const cached = bankCache.get(uri.fsPath);
    if (cached && cached.stamp === stamp) { return cached.info; }
    try {
        const folder = path.join(os.tmpdir(), 'stos-studio-sprites', createHash('sha1').update(uri.fsPath).digest('hex').slice(0, 8));
        const info = await readBankInfo(bankInfoCommand(toolkitSetting(), uri.fsPath, folder), spawn);
        if (info) { bankCache.set(uri.fsPath, { stamp, info }); }
        return info;
    } catch { return undefined; }                    // no Toolkit set: no hints
}

/** "Sprite 3: 32x32, hot spot 16,31" and the picture, enlarged (small sprites are hard to see). */
function spriteMarkdown(s: BankSprite): vscode.MarkdownString {
    const md = new vscode.MarkdownString(`**Sprite ${s.number}**: ${s.width}x${s.height}, hot spot ${s.hot_x},${s.hot_y}`);
    if (s.preview && fs.existsSync(s.preview)) {
        const png = fs.readFileSync(s.preview).toString('base64');
        md.supportHtml = true;
        md.appendMarkdown(`\n\n<img src="data:image/png;base64,${png}" width="${Math.min(s.width * 3, 240)}">`);
    }
    return md;
}

function registerSpriteHints(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.languages.registerHoverProvider('stos', {
            async provideHover(document, position) {
                const arg = spriteArgumentAt(document.lineAt(position.line).text, position.character);
                const shown = arg?.value ?? arg?.startsAt;         // a plain number, or the number an expression starts with
                if (!arg || arg.index !== 3 || shown === undefined) { return undefined; }
                const sprite = (await bankOfProgram(document))?.sprites.find(s => s.number === shown);
                if (!sprite) { return undefined; }
                const md = spriteMarkdown(sprite);
                if (arg.value === undefined) {                       // an expression: the value is only known when the program runs
                    md.value = `The image number is worked out when the program runs; it starts at sprite ${shown}.\n\n${md.value}`;
                }
                return new vscode.Hover(md, new vscode.Range(position.line, arg.start, position.line, arg.end));
            },
        }),
        vscode.languages.registerCompletionItemProvider('stos', {
            async provideCompletionItems(document, position) {
                const arg = spriteArgumentAt(document.lineAt(position.line).text, position.character);
                if (!arg || arg.index !== 3) { return undefined; }
                const info = await bankOfProgram(document);
                return info?.sprites.map(s => {
                    const item = new vscode.CompletionItem(String(s.number), vscode.CompletionItemKind.Value);
                    item.detail = `${s.width}x${s.height}, hot spot ${s.hot_x},${s.hot_y}`;
                    item.documentation = spriteMarkdown(s);
                    item.sortText = String(s.number).padStart(5, '0');
                    return item;
                });
            },
        }, ','));
}

/**
 * "Open workbench": starts the Toolkit's workbench window on the open project (it asks there before creating
 * anything) and does not wait for it. A file right-clicked in the Explorer is opened in it.
 */
export async function openWorkbench(uri?: vscode.Uri): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showErrorMessage(UNTRUSTED); return; }
    const folder = vscode.workspace.workspaceFolders?.[0];
    const assets = folder ? vscode.workspace.getConfiguration(SECTION, folder.uri).get<string>('assetsFolder') ?? '' : '';
    const file = uri && WORKBENCH_FILE.test(uri.fsPath) ? uri.fsPath : undefined;
    let run;
    try {
        run = workbenchCommand(toolkitSetting(), folder?.uri.fsPath, assets, file);
    } catch (e) {
        const choice = await vscode.window.showErrorMessage((e as Error).message, 'Select Toolkit folder...');
        if (choice) { await selectToolkitFolder(); }
        return;
    }
    const child = spawn(run.command, run.args, { cwd: run.cwd, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    let errors = '';
    child.stderr?.on('data', d => { errors = (errors + String(d)).slice(-600); });
    child.on('error', e => void vscode.window.showErrorMessage(`Cannot start the workbench: ${e.message}`));
    // a window that closes normally exits with 0; a bad argument or a crash is shown with its message
    child.on('exit', code => {
        if (code) { void vscode.window.showErrorMessage(`The workbench stopped with an error (${code}): ${errors.trim()}`); }
    });
}

let output: vscode.OutputChannel | undefined;

/** Tell VS Code whether the open project has a Toolkit manifest, for the build commands. */
function updateProjectContext(): void {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    void vscode.commands.executeCommand('setContext', 'stosStudio.hasToolkitManifest',
        !!root && fs.existsSync(path.join(root, MANIFEST)));
}

/** "Build graphics (STOS-Toolkit)" or, with status = true, "Show graphics status": output in the "STOS Studio" channel. */
async function buildGraphics(status: boolean): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showErrorMessage(UNTRUSTED); return; }
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root || !fs.existsSync(path.join(root, MANIFEST))) {
        void vscode.window.showErrorMessage(`This project has no ${MANIFEST} (make one with the Toolkit's workbench).`);
        return;
    }
    let cmd;
    try {
        cmd = toolkitBuildCommand(toolkitSetting(), root, status);
    } catch (e) {
        const choice = await vscode.window.showErrorMessage((e as Error).message, 'Select Toolkit folder...');
        if (choice) { await selectToolkitFolder(); }
        return;
    }
    output ??= vscode.window.createOutputChannel('STOS Studio');
    output.show(true);
    output.appendLine(status ? 'Graphics status (STOS-Toolkit):' : 'Building graphics (STOS-Toolkit)...');
    const code = await runToolkitCommand(cmd, l => output!.appendLine(l), spawn);
    const outcome = buildOutcome(code);
    if (outcome === 'ok') {
        output.appendLine('Done.');
    } else {
        output.appendLine(`The Toolkit stopped with ${code} (${outcome === 'failed' ? 'an item failed or was refused' : 'a usage or manifest problem'}).`);
        void vscode.window.showWarningMessage('The STOS-Toolkit build did not finish cleanly; see the "STOS Studio" output.');
    }
}

export function registerTools(context: vscode.ExtensionContext): void {
    registerSpriteHints(context);
    updateContext();
    updateProjectContext();
    const watcher = vscode.workspace.createFileSystemWatcher('**/' + MANIFEST);
    watcher.onDidCreate(updateProjectContext); watcher.onDidDelete(updateProjectContext);
    context.subscriptions.push(watcher,
        vscode.workspace.onDidChangeWorkspaceFolders(updateProjectContext),
        vscode.commands.registerCommand('stosStudio.openWorkbench', openWorkbench),
        vscode.commands.registerCommand('stosStudio.buildGraphics', () => buildGraphics(false)),
        vscode.commands.registerCommand('stosStudio.graphicsStatus', () => buildGraphics(true)),
        vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration(`${SECTION}.toolkitFolder`)) { updateContext(); } }),
        vscode.commands.registerCommand('stosStudio.selectToolkitFolder', selectToolkitFolder),
        vscode.commands.registerCommand('stosStudio.openSpriteEditor', openSpriteEditor),
        vscode.commands.registerCommand('stosStudio.openBankFromLine', openBankFromLine));
}
